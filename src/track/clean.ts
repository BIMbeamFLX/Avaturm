import { BLENDSHAPE_NAMES } from './blendshapes';
import type { TrackedFrame } from './format';
import type { LiveTrack, Seen } from './live';
import { anglesPose } from './pose';

/** Pictures per second of everything that is made from a track. */
export const FPS = 30;

/** The start of the picture that is seen at a moment of the episode. */
export const pictureAt = (time: number) => Math.floor(time * FPS + 1e-6) / FPS;

/** Gaps up to this are bridged, in seconds. Most of them are lost pictures or missed faces. */
const BRIDGE = 0.5;
/** A longer gap lets the face go to rest, and it is back when the next one is seen. */
const REST = 0.3;
/** How far around a picture the filter looks. What lies further away would count for about 1 %. */
const REACH = 0.8;

/**
 * The One Euro filter: calm below this frequency, and quicker the faster something moves. Measured
 * on the demo videos in both directions: trembling is halved, and a blink keeps 96 % of its height.
 */
const CALM_HZ = 1;
const QUICK = 10;
const SPEED_HZ = 1;
/** Degrees that count as much as a whole weight. */
const TURN = 40;

/**
 * What the tracker says about an open eye and about a shut one. It never comes near 1: the blinks
 * in the demo videos reach 0.27 to 0.77.
 */
const LID = { open: 0.2, shut: 0.5 };
const LIDS = [BLENDSHAPE_NAMES.indexOf('eyeBlinkLeft'), BLENDSHAPE_NAMES.indexOf('eyeBlinkRight')];

const SHAPES = BLENDSHAPE_NAMES.length;
/** All weights, and then yaw, pitch and roll. */
const SIZE = SHAPES + 3;
function valueOf({ weights, angles }: Seen, i: number): number {
  if (i >= SHAPES) return angles[i - SHAPES]! / TURN;
  const weight = weights[i]! / 255;
  if (!LIDS.includes(i)) return weight;
  return Math.min(1, Math.max(0, (weight - LID.open) / (LID.shut - LID.open)));
}

/** How much of the way to a new value a filter goes in some seconds. */
const share = (hz: number, seconds: number) => 1 / (1 + 1 / (2 * Math.PI * hz * seconds));

/** Where the filter is at the last one of these faces. */
function filter(faces: readonly Seen[]): Float64Array {
  const value = Float64Array.from({ length: SIZE }, (_, i) => valueOf(faces[0]!, i));
  const speed = new Float64Array(SIZE);
  for (let n = 1; n < faces.length; n++) {
    const [last, now] = [faces[n - 1]!, faces[n]!];
    const seconds = Math.abs(now.t - last.t);
    const turn = share(SPEED_HZ, seconds);
    for (let i = 0; i < SIZE; i++) {
      const x = valueOf(now, i);
      speed[i]! += turn * ((x - valueOf(last, i)) / seconds - speed[i]!);
      value[i]! += share(CALM_HZ + QUICK * Math.abs(speed[i]!), seconds) * (x - value[i]!);
    }
  }
  return value;
}

/** A face without its trembling. What one direction delays, the other one brings forward. */
function smooth(faces: readonly Seen[], i: number): Float64Array {
  const apart = (a: number, b: number) => Math.abs(faces[a]!.t - faces[b]!.t);
  const near = (from: number, to: number) => apart(from, to) <= BRIDGE && apart(i, to) <= REACH;
  let [first, last] = [i, i];
  while (first > 0 && near(first, first - 1)) first--;
  while (last + 1 < faces.length && near(last, last + 1)) last++;
  const back = filter(faces.slice(i, last + 1).reverse());
  return filter(faces.slice(first, i + 1)).map((x, k) => (x + back[k]!) / 2);
}

/** From 0 to 1, with a soft start and a soft end. */
const ease = (x: number) => x * x * (3 - 2 * x);

/**
 * The face at a moment of a recording, as an avatar shows it: without trembling, without short
 * gaps, with lids that shut, and at rest where nobody is seen. It needs what comes before and
 * after, so it is not for live pictures. The same track and moment always give the same face, in
 * the studio and in an export.
 */
export function cleanFace(track: LiveTrack, time: number): Pick<TrackedFrame, 'w' | 'q'> {
  const reach = BRIDGE + REACH;
  const faces = track.faces({ from: time - reach, to: time + reach });
  const found = faces.findIndex((face) => face.t >= time);
  const next = found < 0 ? faces.length : found;
  const [before, after] = [faces[next - 1], faces[next]];

  /** How much of the last and of the next face is seen. What is left to 1 is rest. */
  let shares = [before ? time - before.t : REST, after ? after.t - time : REST].map((gone) =>
    ease(Math.max(0, 1 - gone / REST)),
  );
  if (before && after && after.t - before.t <= BRIDGE) {
    const way = (time - before.t) / (after.t - before.t);
    shares = [1 - way, way];
  }
  const sum = new Float64Array(SIZE);
  shares.forEach((part, k) => {
    if (part > 0) smooth(faces, next - 1 + k).forEach((x, i) => (sum[i]! += part * x));
  });
  const [yaw, pitch, roll] = [...sum.subarray(SHAPES)].map((x) => x * TURN);
  return { w: [...sum.subarray(0, SHAPES)], q: anglesPose(yaw!, pitch!, roll!) };
}
