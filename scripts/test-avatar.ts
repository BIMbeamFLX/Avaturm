/**
 * Makes public/models/test-avatar.glb, a figure that fulfils docs/avatar-contract.md.
 * It is calculated from scratch, no model of anybody else is involved. Run: npm run avatar
 *
 * Every surface says where its points are for given weights. The file gets the points at rest,
 * and one shape per name with the points for this weight at 1. Lengths are centimetres around the
 * middle of the head: +x is the figure's left, +y up, +z where it looks.
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BLENDSHAPE_NAMES, type BlendshapeName } from '../src/track/blendshapes.ts';
import { type Mesh, type Part, type Vec, writeGlb } from './glb.ts';

type Weights = Record<BlendshapeName, number>;
const REST = Object.fromEntries(BLENDSHAPE_NAMES.map((name) => [name, 0])) as Weights;
/** Left and right are the figure's own. */
const SIDES = [
  [1, 'Left'],
  [-1, 'Right'],
] as const;
type Side = (typeof SIDES)[number];

const clamp = (x: number) => Math.min(1, Math.max(0, x));
const mix = (a: number, b: number, k: number) => a + (b - a) * k;
/** 0 up to `from`, 1 beyond `to`, and a soft step in between. */
const step = (from: number, to: number, x: number) => {
  const k = clamp((x - from) / (to - from));
  return k * k * (3 - 2 * k);
};
/** 1 in the middle of a soft hill, and next to nothing at twice its radius. */
const hill = (dx: number, dy: number, radius: number) =>
  Math.exp(-(dx * dx + dy * dy) / (radius * radius));
const rgb = (hex: string) =>
  [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255) as Vec;
const blend = (a: Vec, b: Vec, k: number) => a.map((x, i) => mix(x, b[i]!, k)) as Vec;

const SKIN = rgb('#f0b995');
const BLUSH = rgb('#e88f78');
const LIPS = rgb('#cb7468');
const THROAT = rgb('#3a1014');
const HAIR = rgb('#4b2e1f');
const DARK = rgb('#33343b');
const WHITE = rgb('#ffffff');

/** A net of points, seen from outside: columns turn to the left, rows go away from the middle. */
function surface(
  size: { columns: number; rows: number; closed?: boolean },
  at: (u: number, row: number, w: Weights) => Vec,
  colour: (u: number, row: number) => Vec,
): Part {
  const { columns, rows, closed = true } = size;
  const net = <T>(value: (u: number, row: number) => T): T[] =>
    Array.from({ length: columns * rows }, (_, i) =>
      value((i % columns) / (closed ? columns : columns - 1), Math.floor(i / columns)),
    );
  const metres = (w: Weights) => net((u, row) => toModel(at(u, row, w)));
  const points = metres(REST);
  const shapes = new Map<string, Vec[]>();
  for (const name of BLENDSHAPE_NAMES) {
    const moved = metres({ ...REST, [name]: 1 });
    const way = moved.map((p, i) => Math.hypot(...p.map((x, k) => x - points[i]![k]!)));
    if (Math.max(...way) > 1e-4) shapes.set(name, moved);
  }
  return { columns, rows, closed, points, colours: net(colour), shapes };
}

/** The file is in metres, and the figure stands on its chest. */
const CHEST = -31;
const toModel = ([x, y, z]: Vec): Vec => [x / 100, (y - CHEST) / 100, z / 100];

// The head: an egg with a flat face, narrow at the chin.

const [WIDE, TALL, DEEP, FLAT] = [7.7, 11.5, 9.2, 2.3];
const narrow = (y: number) => 1 - 0.17 * clamp(-y / TALL) ** 2 + 0.05 * hill(0, y + 3.5, 3.5);

/** Nose and chin stand out. */
const relief = (x: number, y: number) =>
  1.5 * hill(x, y + 3.2, 1.15) +
  0.45 * hill(x * 1.6, y + 1.2, 1.7) +
  0.5 * hill(x * 0.7, y + 10, 1.7);

/** How far the face stands out at a place seen from the front. */
function face(x: number, y: number): number {
  const rest = 1 - Math.abs(x / (WIDE * narrow(y))) ** FLAT - Math.abs(y / TALL) ** FLAT;
  return DEEP * Math.max(0, rest) ** (1 / FLAT) + relief(x, y);
}

/** Where the head ends in a direction from its middle. */
function skull([dx, dy, dz]: Vec): Vec {
  const size =
    (Math.abs(dx / WIDE) ** FLAT + Math.abs(dy / TALL) ** FLAT + Math.abs(dz / DEEP) ** FLAT) **
    (-1 / FLAT);
  const y = size * dy;
  const x = size * dx * narrow(y);
  return [x, y, size * dz + relief(x, y) * step(0, 0.3, dz)];
}

/** Move along the face instead of through it. */
const slide = ([x, y, z]: Vec, dx: number, dy: number, dz: number): Vec => [
  x + dx,
  y + dy,
  z + dz + face(x + dx, y + dy) - face(x, y),
];

// The jaw turns around an axis in front of the ears.

const WIDE_OPEN = 0.38;
function swing([x, y, z]: Vec, angle: number): Vec {
  const [up, front] = [y + 2, z - 0.5];
  const [sin, cos] = [Math.sin(angle), Math.cos(angle)];
  return [x, up * cos - front * sin - 2, up * sin + front * cos + 0.5];
}
/** Everything that hangs on the jaw. `hold` is 1 on the chin and 0 on the skull. */
function jaw(p: Vec, hold: number, w: Weights): Vec {
  const [x, y, z] = swing(p, WIDE_OPEN * hold * w.jawOpen);
  return [x + 0.9 * hold * (w.jawLeft - w.jawRight), y, z + 0.9 * hold * w.jawForward];
}

// The skin is a net around the mouth: rings from the lips to the back of the head, and inwards
// down the throat. So the lips open like real ones, and no seam runs across the face.

const MOUTH_Y = -6.4;
const MOUTH_HALF = 2.35;
const LIP = 0.85;
/** Distances of the rings from the line between the lips. */
const RINGS = [0, 0.14, 0.32, 0.52, 0.7, LIP, 1.1];
for (let gap = 0.36; RINGS.at(-1)! < 31; gap *= RINGS.at(-1)! < 5.2 ? 1 : 1.24) {
  RINGS.push(RINGS.at(-1)! + gap);
}
/** Rings inside the mouth: width, height, depth, and how far they follow the lips. */
const THROATS = [
  [0, 0, 4, 0.4],
  [0.7, 1.1, 3.7, 0.6],
  [0.92, 1.4, 2, 0.95],
  [0.95, 0.95, 0.75, 1],
  [0.98, 0.12, 0.35, 1],
] as const;
const MIDDLE: Vec = [0, MOUTH_Y, face(0, MOUTH_Y)];
const REACH = Math.hypot(...MIDDLE);
const AHEAD = MIDDLE.map((x) => x / REACH) as Vec;

/** A point of the skin at rest. `c` and `s` are cosine and sine of the way around the mouth. */
function skin(c: number, s: number, far: number): Vec {
  const spread = mix(0.3, 1, step(0.6, 3, far));
  const x = ((MOUTH_HALF * (1 - step(3, 18, far)) + far * spread) * c) / REACH;
  const smile = (0.3 * c * c - 0.1) * (1 - step(0, 4, far));
  const y = (far * (far < 1.5 && s > 0 ? mix(0.85, 1, far / 1.5) : 1) * s * 1.1 + smile) / REACH;
  const turn = Math.hypot(x, y) || 1e-9;
  const [ahead, aside] = [Math.cos(turn), Math.sin(turn) / turn];
  const [px, py, pz] = skull([
    aside * x,
    ahead * AHEAD[1] + aside * y * AHEAD[2],
    ahead * AHEAD[2] - aside * y * AHEAD[1],
  ]);
  const roll = Math.sin(Math.PI * clamp(far / (LIP * 1.15))) * (s > 0 ? 0.34 : 0.46);
  return [px, py, pz + roll * (1 - 0.6 * c * c)];
}

/** Where the weights move a point of the skin. */
function express(p: Vec, c: number, s: number, far: number, w: Weights): Vec {
  const [x, y] = p;
  const [upper, lower] = [Math.max(0, s), Math.max(0, -s)];
  const near = (reach: number) => 1 - step(0, reach, far);
  const lips = near(2.2);
  let [dx, dy, dz] = [0, 0, 0];
  let puffed = 0;
  for (const [side, name] of SIDES) {
    const corner = clamp((side * c + 0.25) / 1.25) ** 2 * near(5);
    const half = step(-0.6, 0.6, side * c);
    const smile = w[`mouthSmile${name}`];
    const sneer = w[`noseSneer${name}`];
    dx +=
      side *
      corner *
      (0.8 * smile +
        0.55 * w[`mouthDimple${name}`] +
        0.9 * w[`mouthStretch${name}`] +
        0.1 * w[`mouthFrown${name}`]);
    dy +=
      corner *
      (1.05 * smile -
        0.9 * w[`mouthFrown${name}`] -
        0.3 * w[`mouthStretch${name}`] +
        0.15 * w[`mouthPress${name}`]);
    dz -= corner * 0.35 * w[`mouthDimple${name}`];
    dy += half * upper * lips * (0.7 * w[`mouthUpperUp${name}`] + 0.3 * sneer);
    dy -= half * lower * near(3) * 0.85 * w[`mouthLowerDown${name}`];
    dy += half * (lower * 0.3 - upper * 0.22) * near(2) * w[`mouthPress${name}`];
    dz -= half * 0.3 * near(1.8) * w[`mouthPress${name}`];
    // Cheeks and the sides of the nose.
    const cheek = hill(x - side * 4.2, y + 3.6, 2.2);
    dz += cheek * (0.45 * smile + 0.4 * w[`cheekSquint${name}`]);
    dy += cheek * (0.25 * smile + 0.5 * w[`cheekSquint${name}`]);
    dy += hill(x - side * 1.1, y + 3.4, 1.1) * 0.5 * sneer;
    puffed += side * hill(x - side * 5.2, y + 6.2, 2.6) * step(-1, 4, p[2]) * w.cheekPuff;
  }
  dx -= x * near(4) * (0.42 * w.mouthFunnel + 0.48 * w.mouthPucker);
  dy += near(3) * (0.6 * upper - 0.7 * lower) * w.mouthFunnel;
  dy += lips * step(0, 0.5, far) * (0.2 * upper - 0.25 * lower) * w.mouthPucker;
  dz += near(3.5) * (0.9 * w.mouthFunnel + 1.1 * w.mouthPucker);
  dx += 0.9 * near(6) * (w.mouthLeft - w.mouthRight);
  dy += lower * (0.45 * near(1.7) * w.mouthRollLower + 0.5 * near(5) * w.mouthShrugLower);
  dz += lower * lips * (0.25 * w.mouthShrugLower - 0.55 * w.mouthRollLower);
  dy += upper * (0.35 * lips * w.mouthShrugUpper - 0.4 * near(1.7) * w.mouthRollUpper);
  dy += upper * near(1) * 0.35 * w.mouthShrugLower;
  dz += upper * lips * (0.25 * w.mouthShrugUpper - 0.45 * w.mouthRollUpper);

  // The corners of the mouth hang between skull and jaw.
  const corners = 0.35;
  const hold = (s < 0 ? mix(corners, 1, -s) : corners * (1 - s)) * (1 - step(6, 15, far));
  const [mx, my, mz] = slide(p, dx, dy, dz);
  const moved = jaw([mx + 1.1 * puffed, my, mz + 0.5 * Math.abs(puffed)], hold, w);
  // mouthClose brings the lips together while the jaw is open.
  const meet = corners + 0.2 * (1 - c * c);
  const open = swing(p, WIDE_OPEN * hold);
  const shut = swing(p, WIDE_OPEN * mix(hold, meet, near(1.7)));
  return moved.map((value, i) => value + w.mouthClose * (shut[i]! - open[i]!)) as Vec;
}

const around = (u: number) => [Math.cos(2 * Math.PI * u), Math.sin(2 * Math.PI * u)] as const;

const head = surface(
  { columns: 72, rows: THROATS.length + RINGS.length + 1 },
  (u, row, w) => {
    const [c, s] = around(u);
    const ring = row - THROATS.length;
    if (ring >= 0) {
      const far = RINGS[ring] ?? Math.PI * REACH;
      return express(skin(c, s, far), c, s, far, w);
    }
    const [wide, high, deep, follow] = THROATS[row]!;
    const lip = skin(c, s, 0);
    const moved = express(lip, c, s, 0, w);
    return [
      lip[0] * wide + (moved[0] - lip[0]) * follow,
      lip[1] + high * s + (moved[1] - lip[1]) * follow,
      lip[2] - deep + (moved[2] - lip[2]) * follow,
    ];
  },
  (u, row) => {
    const ring = row - THROATS.length;
    if (ring < 0) return blend(THROAT, LIPS, row === THROATS.length - 1 ? 0.5 : 0);
    const far = RINGS[ring] ?? Math.PI * REACH;
    if (far <= LIP) return LIPS;
    const [x, y] = skin(...around(u), far);
    const red = hill(Math.abs(x) - 4.6, y + 4, 1.9) * 0.55 + hill(x, y + 3.4, 1) * 0.35;
    return blend(SKIN, BLUSH, clamp(red));
  },
);

// Teeth and tongue wait behind the lips.

function teeth(top: number, bottom: number, deep: number, hold: number, colour: Vec): Part {
  const rows = [
    [top, 0],
    [bottom + 0.15, 0],
    [bottom, 0.1],
    [bottom, 0.6],
  ] as const;
  return surface(
    { columns: 15, rows: rows.length, closed: false },
    (u, row, w) => {
      const angle = (u - 0.5) * 2.5;
      const [y, back] = rows[row]!;
      const z = MIDDLE[2] - deep - 1.9 * (1 - Math.cos(angle)) - back;
      return jaw([2.1 * Math.sin(angle), MOUTH_Y + y, z], hold, w);
    },
    // Darker to the sides, where less light comes in.
    (u) => blend(colour, THROAT, 2.2 * (u - 0.5) ** 2),
  );
}

const tongue = surface(
  { columns: 20, rows: 9 },
  (u, row, w) => {
    const [x, z] = [Math.sin(2 * Math.PI * u), Math.cos(2 * Math.PI * u)];
    const down = (Math.PI * row) / 8;
    const wide = Math.sin(down);
    const p: Vec = [
      1.5 * wide * x,
      MOUTH_Y - 0.95 + 0.5 * Math.cos(down),
      MIDDLE[2] - 3.1 + 1.8 * wide * z,
    ];
    return jaw(p, 0.9, w);
  },
  () => rgb('#c96a6c'),
);

// Eyes are flat domes, so that a lid can close in a straight line without touching them.

const EYE = { x: 3.1, y: -0.2, wide: 1.55, high: 1.8, lift: 0.95, turn: 0.28 };
type OnEye = [a: number, b: number];
/** How far an eye stands out at a place, `a` and `b` from -1 to 1. */
const bulge = ([a, b]: OnEye, above: number) =>
  (EYE.lift + above) * Math.sqrt(Math.max(0, 1 - a * a - b * b));

/**
 * A point of an eye or a lid. `above` is the distance from the eyeball. What moves is never deeper
 * than at `rest`: shapes move in straight lines, and half way they would cut through the round eye.
 */
function onEye(side: number, place: OnEye, above = 0, rest = place): Vec {
  const [a, b] = place;
  const [sin, cos] = [side * Math.sin(EYE.turn), Math.cos(EYE.turn)];
  const grow = 1 + above * 0.25;
  const out = Math.max(bulge(place, above), bulge(rest, above)) - 0.35;
  const across = a * EYE.wide * grow;
  return [
    side * EYE.x + across * cos + out * sin,
    EYE.y + b * EYE.high * grow,
    face(EYE.x, EYE.y) - across * sin + out * cos,
  ];
}

const eyeball = ([side]: Side) =>
  surface(
    { columns: 28, rows: 8 },
    (u, row) => {
      const [c, s] = around(u);
      const r = Math.sin(((row / 7) * Math.PI) / 2);
      return onEye(side, [r * c, r * s]);
    },
    () => WHITE,
  );

/** Where the middle of the iris is, in centimetres. */
function gaze([side, name]: Side, w: Weights): [x: number, y: number] {
  const inwards = w[`eyeLookIn${name}`] - w[`eyeLookOut${name}`];
  const up = 0.55 * w[`eyeLookUp${name}`] - 0.45 * w[`eyeLookDown${name}`];
  return [-side * (0.12 + 0.6 * inwards), up];
}

/** Something round on the iris that moves with it. */
function onIris(eye: Side, x: number, y: number, above: number, w: Weights): Vec {
  const place = ([gx, gy]: [number, number]): OnEye => [(gx + x) / EYE.wide, (gy + y) / EYE.high];
  return onEye(eye[0], place(gaze(eye, w)), above, place(gaze(eye, REST)));
}

const iris = (eye: Side) => {
  // Two points at one place make a sharp edge between two colours.
  const rings = [
    [0, '#101014'],
    [0.38, '#101014'],
    [0.38, '#3f7396'],
    [0.68, '#5b9cc0'],
    [0.72, '#234a66'],
    [0.82, '#234a66'],
  ] as const;
  return surface(
    { columns: 24, rows: rings.length },
    (u, row, w) => {
      const [c, s] = around(u);
      const r = rings[row]![0];
      return onIris(eye, r * c, r * s, 0.07, w);
    },
    (_, row) => rgb(rings[row]![1]),
  );
};

/** A small light, so that the eyes look alive. */
const glint = (eye: Side) =>
  surface(
    { columns: 12, rows: 2 },
    (u, row, w) => {
      const [c, s] = around(u);
      return onIris(eye, 0.3 + 0.17 * row * c, 0.32 + 0.17 * row * s, 0.1, w);
    },
    () => WHITE,
  );

/** A point of a lid: `u` from corner to corner, `b` from the lower rim at -1 to the upper at 1. */
function onLid(side: number, u: number, above: number, b: number, rest: number): Vec {
  const a = -Math.cos(Math.PI * u) * 0.999;
  const high = Math.sqrt(1 - a * a);
  return onEye(side, [a, high * b], above, [a, high * rest]);
}

/** From the rim of the eye to the edge of the lid. The edge is dark like lashes. */
const upperLid = ([side, name]: Side) => {
  const rows = [0, 0.1, 0.25, 0.5, 0.75, 0.9, 0.9, 1];
  return surface(
    { columns: 17, rows: rows.length, closed: false },
    (u, row, w) => {
      // The lid lies on the iris and goes with it, or the eyes would stare.
      const open = 0.44;
      const edge =
        open +
        0.3 * w[`eyeWide${name}`] +
        0.22 * (w[`eyeLookUp${name}`] - w[`eyeLookDown${name}`]) -
        0.94 * w[`eyeBlink${name}`] -
        0.16 * w[`eyeSquint${name}`];
      return onLid(side, u, 0.4, mix(1, edge, rows[row]!), mix(1, open, rows[row]!));
    },
    (_, row) => (row < 6 ? blend(SKIN, BLUSH, 0.35) : rgb('#3a241c')),
  );
};
const lowerLid = ([side, name]: Side) =>
  surface(
    { columns: 17, rows: 5, closed: false },
    (u, row, w) => {
      const open = -0.72;
      const edge =
        open -
        0.12 * w[`eyeWide${name}`] +
        0.22 * w[`eyeBlink${name}`] +
        0.34 * w[`eyeSquint${name}`];
      return onLid(side, u, 0.36, mix(edge, -1, row / 4), mix(open, -1, row / 4));
    },
    () => blend(SKIN, BLUSH, 0.3),
  );

const brow = ([side, name]: Side) =>
  surface(
    { columns: 10, rows: 13 },
    (u, row, w) => {
      // Closer together at the ends, so that they are round.
      const along = (1 - Math.cos((Math.PI * row) / 12)) / 2;
      const [front, up] = around(u);
      const ends = Math.sqrt(Math.max(0, 1 - (2 * along - 1) ** 6));
      const thick = ends * mix(1.05, 0.35, along ** 1.5);
      const x = mix(1.3, 5.2, along);
      const y = 2.5 + 0.75 * Math.sin(Math.PI * mix(0.15, 0.9, along));
      const inner = 1 - step(0.1, 0.9, along);
      const dx = -0.3 * inner * w[`browDown${name}`];
      const dy =
        1.1 * inner * w.browInnerUp +
        1.0 * (1 - inner) * w[`browOuterUp${name}`] -
        mix(0.7, 0.95, inner) * w[`browDown${name}`];
      const [px, py, pz] = slide([x, y, face(x, y)], dx, dy, 0);
      return [side * px, py + 0.36 * thick * up * side, pz + 0.1 + 0.28 * thick * front];
    },
    () => HAIR,
  );

// Hair, headphones, neck and sweater stay as they are.

const hair = surface(
  { columns: 56, rows: 18 },
  (u, row) => {
    const angle = 2 * Math.PI * (u < 0.5 ? u : u - 1);
    const turn = Math.abs(angle);
    const front = 6.5 + 0.7 * Math.sin(2.2 * angle + 0.5);
    const end = mix(mix(front, -1.5, step(0.75, 1.35, turn)), -7, step(1.35, 2.2, turn));
    const v = row / 17;
    const y = TALL * Math.cos(v * Math.acos(end / TALL));
    const wide = Math.max(0, 1 - Math.abs(y / TALL) ** FLAT) ** (1 / FLAT);
    const [sin, cos] = [Math.sin(angle), Math.cos(angle)];
    const bend = (x: number) => Math.sign(x) * Math.abs(x) ** (2 / FLAT);
    const p: Vec = [WIDE * narrow(y) * wide * bend(sin), y, DEEP * wide * bend(cos)];
    const out: Vec = [p[0] / WIDE ** 2, p[1] / TALL ** 2, p[2] / DEEP ** 2];
    const size = Math.hypot(...out);
    const quiff = 0.7 * hill(angle, 0, 0.9) * step(0.3, 0.9, v);
    const strands = 0.13 * Math.sin(8 * angle + 2.5 * v) * step(0.1, 0.6, v);
    const thick = (1 + quiff + strands) * Math.sqrt(1 - v ** 12) - 0.12 * v;
    return p.map((x, i) => x + (out[i]! / size) * thick) as Vec;
  },
  () => HAIR,
);

const band = surface(
  { columns: 10, rows: 33 },
  (u, row) => {
    const angle = mix(-1.72, 1.72, row / 32);
    const [front, up] = around(u);
    const soft = (x: number) => Math.sign(x) * Math.abs(x) ** 0.6;
    const out = 0.3 * soft(up);
    return [(9.3 + out) * Math.sin(angle), (13 + out) * Math.cos(angle), 0.95 * soft(front) - 0.6];
  },
  () => DARK,
);

/** A rounded disc on the ear. */
const disc = (side: number, x: number, half: number, radius: number, colour: Vec) =>
  surface(
    { columns: 32, rows: 13 },
    (u, row) => {
      const [c, s] = around(u);
      const angle = (Math.PI * row) / 12;
      const soft = (k: number) => Math.sign(k) * Math.abs(k) ** 0.5;
      const r = radius * soft(Math.sin(angle));
      return [side * (x + half * soft(Math.cos(angle))), r * s - 1.3, -side * r * c - 0.6];
    },
    () => colour,
  );

/** Rings from top to bottom: height, half width, half depth, and how far back. */
function column(columns: number, rings: readonly (readonly number[])[], colour: Vec): Part {
  return surface(
    { columns, rows: rings.length },
    (u, row) => {
      const [y, wide, deep, back] = rings[row] as [number, number, number, number];
      const angle = 2 * Math.PI * u;
      return [wide * Math.sin(angle), y, deep * Math.cos(angle) - back];
    },
    () => colour,
  );
}

const neck = column(
  28,
  [-8.8, -10, -11, -12.2, -13.5, -15.5].map((y) => [y, 4.6, 4.6, 1.4]),
  blend(SKIN, BLUSH, 0.3),
);

const sweater = column(
  40,
  [
    [-14.2, 4.9, 4.9, 1.4],
    [-13.4, 5.2, 5.2, 1.4],
    [-13.0, 5.7, 5.7, 1.4],
    [-13.2, 6.2, 6.1, 1.4],
    [-14.0, 6.5, 6.3, 1.4],
    [-14.8, 6.6, 6.3, 1.5],
    [-15.4, 7.4, 6.5, 1.6],
    [-16.2, 9.6, 6.9, 1.7],
    [-17.2, 12.6, 7.3, 1.8],
    [-18.6, 15.6, 7.9, 1.8],
    [-20.4, 17.9, 8.5, 1.8],
    [-22.8, 19.3, 9.1, 1.7],
    [-26, 20, 9.6, 1.6],
    [CHEST, 20.2, 10, 1.5],
  ],
  WHITE,
);

/** The top of the neck, where the head turns. */
const PIVOT: Vec = [0, -6.5, -1.4];

const on = (bone: string, name: string, material: string, parts: Part[]): Mesh => ({
  name,
  material,
  bone,
  parts,
});

/** The GLB file of the test avatar. */
export function testAvatar(): Uint8Array {
  return writeGlb(
    'TestAvatar',
    [
      { name: 'Body', origin: [0, 0, 0] },
      { name: 'Head', parent: 'Body', origin: toModel(PIVOT) },
    ],
    [
      { name: 'Skin', colour: WHITE, roughness: 0.7 },
      { name: 'Gloss', colour: WHITE, roughness: 0.25 },
      { name: 'Hair', colour: WHITE, roughness: 0.85 },
      // The app gives this one the colour of the speaker.
      { name: 'Speaker', colour: rgb('#3d8bd4'), roughness: 0.75 },
    ],
    [
      on('Head', 'Face', 'Skin', [head]),
      on('Head', 'Teeth', 'Gloss', [
        teeth(0.8, -0.45, 0.85, 0, rgb('#f6f1e7')),
        teeth(-0.3, -1, 1.15, 1, rgb('#dcd4c6')),
        tongue,
      ]),
      on('Head', 'Eyeballs', 'Gloss', SIDES.map(eyeball)),
      on('Head', 'Irises', 'Gloss', [...SIDES.map(iris), ...SIDES.map(glint)]),
      on('Head', 'Lids', 'Skin', [...SIDES.map(upperLid), ...SIDES.map(lowerLid)]),
      on('Head', 'Brows', 'Hair', SIDES.map(brow)),
      on('Head', 'Hair', 'Hair', [
        hair,
        band,
        ...SIDES.map(([side]) => disc(side, 8.5, 0.9, 3.1, DARK)),
      ]),
      on(
        'Head',
        'Headphones',
        'Speaker',
        SIDES.map(([side]) => disc(side, 9.9, 0.9, 2.9, WHITE)),
      ),
      on('Body', 'Sweater', 'Speaker', [sweater]),
      {
        name: 'Neck',
        material: 'Skin',
        bend: ([, y]) => step(toModel([0, -14, 0])[1], toModel([0, -9, 0])[1], y),
        parts: [neck],
      },
    ],
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = new URL('../public/models/test-avatar.glb', import.meta.url);
  const bytes = testAvatar();
  writeFileSync(file, bytes);
  console.log(`${fileURLToPath(file)}: ${Math.round(bytes.length / 1024)} kB`);
}
