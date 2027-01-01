import { BLENDSHAPE_NAMES } from '../track/blendshapes';

/** What an avatar has to contain. The rules for whoever builds one: docs/avatar-contract.md */
export const HEAD_BONE = 'Head';
/** A material with this name takes the colour of the speaker. An avatar does not need one. */
export const SPEAKER_MATERIAL = 'Speaker';

/** Raised when a file cannot be used as an avatar. Names everything that is wrong at once. */
export class AvatarError extends Error {
  override name = 'AvatarError';
  constructor(readonly problems: readonly string[]) {
    super(problems.join(' '));
  }
}

/** What the check says when the face stays while the head turns. */
export const LOOSE_FACE = `No mesh with shapes follows the bone ${HEAD_BONE}.`;

/** The parts of a glTF file that the check reads. */
export interface Gltf {
  scene?: number;
  scenes?: { nodes?: number[] }[];
  nodes?: { name?: string; mesh?: number; skin?: number; children?: number[] }[];
  skins?: { joints: number[] }[];
  meshes?: {
    name?: string;
    primitives: { targets?: Record<string, number>[] }[];
    extras?: { targetNames?: unknown };
  }[];
  buffers?: { uri?: string }[];
  images?: { uri?: string }[];
  extensionsUsed?: string[];
}

/** Compressed files need a decoder that the app does not have. */
const COMPRESSION: Record<string, string> = {
  KHR_draco_mesh_compression: 'Draco',
  EXT_meshopt_compression: 'Meshopt',
  KHR_meshopt_compression: 'Meshopt',
  KHR_texture_basisu: 'KTX2',
};

/** Names that mean the same: EyeBlink_L, eyeblinkleft and eyeBlinkLeft. */
const loose = (name: string) =>
  name
    .replace(/[_. -]l$/i, 'left')
    .replace(/[_. -]r$/i, 'right')
    .replace(/[^a-z0-9]/gi, '')
    .toLowerCase();

/** A missing name, and the one in the file that was probably meant. */
function missing(name: string, present: readonly string[]): string {
  const similar = present.find((other) => other !== name && loose(other) === loose(name));
  return similar === undefined ? name : `${name} (the file has ${similar})`;
}

/** The names of the shapes of a mesh. Without valid names, the loader ignores them all. */
export function shapeNames(mesh: NonNullable<Gltf['meshes']>[number]): string[] {
  const names = mesh.extras?.targetNames;
  const count = mesh.primitives[0]?.targets?.length ?? 0;
  return Array.isArray(names) && names.length === count ? names.map(String) : [];
}

const bonesOf = ({ skins = [] }: Gltf) => skins.flatMap(({ joints }) => joints);

/** A node and everything that hangs on it, from the outside to the inside. */
const branch = (file: Gltf, i: number): number[] => [
  i,
  ...(file.nodes?.[i]?.children ?? []).flatMap((child) => branch(file, child)),
];

/** The nodes of the scene that is shown. Blender writes all scenes of a file. */
const shownNodes = (file: Gltf) =>
  (file.scenes?.[file.scene ?? 0]?.nodes ?? []).flatMap((i) => branch(file, i));

/** Whether a mesh with shapes turns with the head: it hangs on it, or a skin knows the bone. */
function faceFollows(file: Gltf, head: number): boolean {
  const { nodes = [], skins = [], meshes = [] } = file;
  const carried = new Set(branch(file, head));
  return nodes.some(
    ({ mesh, skin }, i) =>
      mesh !== undefined &&
      shapeNames(meshes[mesh]!).length > 0 &&
      (skin === undefined ? carried.has(i) : skins[skin]!.joints.includes(head)),
  );
}

/**
 * The node that turns the head. Armatures and meshes are often called like the bone, and a file may
 * hold a second figure. So the bone that the face follows comes first. Without a skin, nothing says
 * what is a bone: it is the innermost node that carries the face and is no mesh itself.
 */
export function findHead(file: Gltf): number {
  const named = shownNodes(file).filter((i) => file.nodes![i]!.name === HEAD_BONE);
  const bones = named.filter((i) => bonesOf(file).includes(i));
  const carriers = named.filter((i) => faceFollows(file, i));
  return (
    bones.find((i) => carriers.includes(i)) ??
    bones[0] ??
    carriers.findLast((i) => file.nodes![i]!.mesh === undefined) ??
    carriers[0] ??
    -1
  );
}

/** Everything that keeps a file from being an avatar, in words for whoever built it. */
export function checkAvatar(file: Gltf): string[] {
  const problems: string[] = [];
  const packed = (file.extensionsUsed ?? []).flatMap((name) => COMPRESSION[name] ?? []);
  if (packed.length) {
    const how = [...new Set(packed)].join(' and ');
    problems.push(`It is compressed with ${how}. Export it without.`);
  }
  if ([...(file.buffers ?? []), ...(file.images ?? [])].some(({ uri }) => uri !== undefined)) {
    problems.push('Parts of it are in other files. Export it as one .glb file.');
  }

  const head = findHead(file);
  if (head < 0) {
    const nodes = file.nodes ?? [];
    const all = [...bonesOf(file).map((i) => nodes[i]!), ...nodes].map(({ name = '' }) => name);
    problems.push(`The bone ${missing(HEAD_BONE, all)} is missing.`);
  }

  const meshes = shownNodes(file).flatMap((i) => file.meshes?.[file.nodes![i]!.mesh ?? -1] ?? []);
  const names = [...new Set(meshes.flatMap(shapeNames))];
  const gaps = BLENDSHAPE_NAMES.filter((name) => !names.includes(name));
  if (gaps.length === BLENDSHAPE_NAMES.length) {
    problems.push('It has no shape with a name of the contract.');
  } else if (gaps.length) {
    const list = gaps.map((name) => missing(name, names)).join(', ');
    problems.push(
      gaps.length === 1
        ? `The shape ${list} is missing.`
        : `${gaps.length} shapes are missing: ${list}.`,
    );
  }
  if (head >= 0 && names.length && !faceFollows(file, head)) problems.push(LOOSE_FACE);
  return problems;
}

/** The description inside a GLB file. Throws AvatarError when it is something else. */
export function readGlb(data: ArrayBuffer): Gltf {
  const view = new DataView(data);
  const word = (i: number) => view.getUint32(4 * i, true);
  const isGlb = view.byteLength > 20 && word(0) === 0x46546c67 && word(1) === 2;
  if (!isGlb) throw new AvatarError(['It is not a GLB file.']);
  if (word(2) > view.byteLength) throw new AvatarError(['The end of the file is missing.']);
  try {
    return JSON.parse(new TextDecoder().decode(new Uint8Array(data, 20, word(3)))) as Gltf;
  } catch {
    throw new AvatarError(['The file is damaged.']);
  }
}
