/** Writes meshes with shapes into a GLB file. It knows only what the test avatar needs. */

export type Vec = [number, number, number];

/** A net of points: rows of columns. Every shape is the same net with its points moved. */
export interface Part {
  columns: number;
  rows: number;
  /** The last column joins the first one. */
  closed: boolean;
  points: Vec[];
  /** Red, green and blue of every point, 0..1 as on the screen. */
  colours: Vec[];
  shapes: Map<string, Vec[]>;
}

export interface Mesh {
  name: string;
  material: string;
  /** Name of the bone that carries it. Without one, `bend` says how the points follow. */
  bone?: string;
  /** How much a point follows the second bone, 0..1. The rest follows the first one. */
  bend?: (point: Vec) => number;
  parts: Part[];
}

export interface Bone {
  name: string;
  parent?: string;
  /** In the axes of the file, in metres. */
  origin: Vec;
}

export interface Material {
  name: string;
  colour: Vec;
  roughness: number;
}

const FLOAT = 5126;
const SHORT = 5123;
const BYTE = 5121;
/** Smaller movements are not written. In metres. */
const STILL = 2e-5;

const minus = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const plus = (a: Vec, b: Vec): Vec => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (a: Vec): Vec => {
  const size = Math.hypot(...a) || 1;
  return [a[0] / size, a[1] / size, a[2] / size];
};
/** The same file on every computer: the last digits of sines and powers may differ. */
const round = (a: Vec, step: number): Vec =>
  a.map((x) => Math.round(x / step) * step + 0) as Vec;
/** Colours in the file are linear. */
const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/** Two triangles between four neighbours, turned so that they are seen from outside. */
function triangles({ columns, rows, closed }: Part): number[] {
  const all: number[] = [];
  for (let row = 0; row + 1 < rows; row++) {
    for (let column = 0; column < (closed ? columns : columns - 1); column++) {
      const a = row * columns + column;
      const b = row * columns + ((column + 1) % columns);
      all.push(a, a + columns, b, b, a + columns, b + columns);
    }
  }
  return all;
}

/** Smooth normals. A row that has shrunk to one point gets one normal. */
function normals(part: Part, points: Vec[], faces: number[]): Vec[] {
  const sums = points.map((): Vec => [0, 0, 0]);
  for (let i = 0; i < faces.length; i += 3) {
    const [a, b, c] = [faces[i]!, faces[i + 1]!, faces[i + 2]!];
    const face = cross(minus(points[b]!, points[a]!), minus(points[c]!, points[a]!));
    for (const corner of [a, b, c]) sums[corner] = plus(sums[corner]!, face);
  }
  for (let row = 0; row < part.rows; row++) {
    const from = row * part.columns;
    const ring = points.slice(from, from + part.columns);
    if (ring.some((p) => Math.hypot(...minus(p, ring[0]!)) > 1e-6)) continue;
    sums.fill(sums.slice(from, from + part.columns).reduce(plus), from, from + part.columns);
  }
  return sums.map(unit);
}

/** Binary parts of the file, and the lists that describe them. */
class Binary {
  readonly views: object[] = [];
  readonly accessors: object[] = [];
  private readonly chunks: Uint8Array[] = [];
  size = 0;

  view(data: Float32Array | Uint16Array | Uint8Array, target?: number): number {
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const padded = new Uint8Array(Math.ceil(bytes.length / 4) * 4);
    padded.set(bytes);
    this.views.push({ buffer: 0, byteOffset: this.size, byteLength: bytes.length, target });
    this.chunks.push(padded);
    this.size += padded.length;
    return this.views.length - 1;
  }

  accessor(what: object): number {
    this.accessors.push(what);
    return this.accessors.length - 1;
  }

  vectors(all: Vec[], limits: boolean): number {
    return this.accessor({
      bufferView: this.view(new Float32Array(all.flat()), 34962),
      componentType: FLOAT,
      count: all.length,
      type: 'VEC3',
      ...(limits ? range(all) : {}),
    });
  }

  /** Only the points that move are in the file. */
  moved(lists: { POSITION: Vec[]; NORMAL: Vec[] }): Record<string, number> {
    const count = lists.POSITION.length;
    const moving = lists.POSITION.flatMap((p, i) =>
      Math.hypot(...p) > STILL || Math.hypot(...lists.NORMAL[i]!) > 0.01 ? [i] : [],
    );
    const indices = { bufferView: this.view(new Uint16Array(moving)), componentType: SHORT };
    const write = (all: Vec[]) => {
      const values = moving.map((i) => all[i]!);
      return this.accessor({
        componentType: FLOAT,
        count,
        type: 'VEC3',
        ...range([...values, ...(moving.length < count ? [[0, 0, 0] as Vec] : [])]),
        sparse: {
          count: moving.length,
          indices,
          values: { bufferView: this.view(new Float32Array(values.flat())) },
        },
      });
    };
    return { POSITION: write(lists.POSITION), NORMAL: write(lists.NORMAL) };
  }

  bytes(): Uint8Array {
    const all = new Uint8Array(this.size);
    let at = 0;
    for (const chunk of this.chunks) {
      all.set(chunk, at);
      at += chunk.length;
    }
    return all;
  }
}

function range(all: Vec[]): { min: number[]; max: number[] } {
  const axis = (pick: (...x: number[]) => number) =>
    [0, 1, 2].map((i) => Math.fround(all.reduce((m, p) => pick(m, p[i]!), all[0]![i]!)));
  return { min: axis(Math.min), max: axis(Math.max) };
}

/** Points, normals and shapes of several parts as one glTF mesh. */
function writeMesh(mesh: Mesh, origin: Vec, material: number, bin: Binary): object {
  const points: Vec[] = [];
  const directions: Vec[] = [];
  const colours: number[] = [];
  const faces: number[] = [];
  const names = [...new Set(mesh.parts.flatMap((part) => [...part.shapes.keys()]))];
  const shapes = names.map(() => ({ POSITION: [] as Vec[], NORMAL: [] as Vec[] }));
  for (const part of mesh.parts) {
    const own = triangles(part);
    const base = part.points.map((p) => round(p, 1e-5));
    const straight = normals(part, part.points, own).map((n) => round(n, 1e-3));
    names.forEach((name, i) => {
      const moved = part.shapes.get(name);
      const turned = moved && normals(part, moved, own);
      base.forEach((p, k) => {
        shapes[i]!.POSITION.push(moved ? round(minus(moved[k]!, p), 1e-5) : [0, 0, 0]);
        shapes[i]!.NORMAL.push(turned ? round(minus(turned[k]!, straight[k]!), 1e-3) : [0, 0, 0]);
      });
    });
    faces.push(...own.map((i) => i + points.length));
    points.push(...base);
    directions.push(...straight.map(unit));
    const byte = (x: number) => Math.round(linear(x) * 255);
    colours.push(...part.colours.flatMap((c) => [...c.map(byte), 255]));
  }

  const attributes: Record<string, number> = {
    POSITION: bin.vectors(
      points.map((p) => minus(p, origin)),
      true,
    ),
    NORMAL: bin.vectors(directions, false),
    COLOR_0: bin.accessor({
      bufferView: bin.view(new Uint8Array(colours), 34962),
      componentType: BYTE,
      normalized: true,
      count: points.length,
      type: 'VEC4',
    }),
  };
  if (mesh.bend) {
    const second = points.map(mesh.bend);
    attributes.JOINTS_0 = bin.accessor({
      bufferView: bin.view(new Uint8Array(points.flatMap(() => [0, 1, 0, 0])), 34962),
      componentType: BYTE,
      count: points.length,
      type: 'VEC4',
    });
    attributes.WEIGHTS_0 = bin.accessor({
      bufferView: bin.view(new Float32Array(second.flatMap((k) => [1 - k, k, 0, 0])), 34962),
      componentType: FLOAT,
      count: points.length,
      type: 'VEC4',
    });
  }
  const indices = bin.accessor({
    bufferView: bin.view(new Uint16Array(faces), 34963),
    componentType: SHORT,
    count: faces.length,
    type: 'SCALAR',
  });
  return {
    name: mesh.name,
    primitives: [
      {
        attributes,
        indices,
        material,
        ...(names.length ? { targets: shapes.map((shape) => bin.moved(shape)) } : {}),
      },
    ],
    ...(names.length ? { weights: names.map(() => 0), extras: { targetNames: names } } : {}),
  };
}

/** The whole file. The bones come first, each behind its parent. */
export function writeGlb(name: string, bones: Bone[], materials: Material[], meshes: Mesh[]) {
  const bin = new Binary();
  const origin = (bone?: string): Vec => bones.find((b) => b.name === bone)?.origin ?? [0, 0, 0];
  // Nodes: the figure, its bones, its meshes.
  const boneNode = (i: number) => 1 + i;
  const meshNode = (i: number) => 1 + bones.length + i;
  const on = (bone?: string) => [
    ...bones.flatMap((b, i) => (b.parent === bone ? [boneNode(i)] : [])),
    ...meshes.flatMap((m, i) => (m.bone === bone ? [meshNode(i)] : [])),
  ];
  const children = (bone?: string) => (on(bone).length ? { children: on(bone) } : {});
  const json = {
    asset: { version: '2.0', generator: 'Avaturm scripts/test-avatar.ts' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [
      { name, ...children() },
      ...bones.map((bone) => ({
        name: bone.name,
        translation: round(minus(bone.origin, origin(bone.parent)), 1e-5),
        ...children(bone.name),
      })),
      ...meshes.map((mesh, i) => ({ name: mesh.name, mesh: i, ...(mesh.bend ? { skin: 0 } : {}) })),
    ],
    meshes: meshes.map((mesh) =>
      writeMesh(
        mesh,
        origin(mesh.bone),
        materials.findIndex((m) => m.name === mesh.material),
        bin,
      ),
    ),
    materials: materials.map((m) => ({
      name: m.name,
      pbrMetallicRoughness: {
        baseColorFactor: [...m.colour.map((c) => Number(linear(c).toFixed(4))), 1],
        metallicFactor: 0,
        roughnessFactor: m.roughness,
      },
    })),
    skins: [
      {
        joints: bones.map((_, i) => boneNode(i)),
        inverseBindMatrices: bin.accessor({
          bufferView: bin.view(
            new Float32Array(
              bones.flatMap((b) => {
                const [x, y, z] = round(minus([0, 0, 0], b.origin), 1e-5);
                return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
              }),
            ),
          ),
          componentType: FLOAT,
          count: bones.length,
          type: 'MAT4',
        }),
      },
    ],
    accessors: bin.accessors,
    bufferViews: bin.views,
    buffers: [{ byteLength: bin.size }],
  };

  const text = new TextEncoder().encode(JSON.stringify(json));
  const jsonSize = Math.ceil(text.length / 4) * 4;
  const file = new Uint8Array(12 + 8 + jsonSize + 8 + bin.size);
  const head = new DataView(file.buffer);
  const words = [0x46546c67, 2, file.length, jsonSize, 0x4e4f534a];
  words.forEach((word, i) => head.setUint32(4 * i, word, true));
  file.fill(0x20, 20, 20 + jsonSize);
  file.set(text, 20);
  head.setUint32(20 + jsonSize, bin.size, true);
  head.setUint32(24 + jsonSize, 0x004e4942, true);
  file.set(bin.bytes(), 28 + jsonSize);
  return file;
}
