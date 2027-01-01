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

/** The parts of a glTF file that the check reads. */
export interface Gltf {
  nodes?: { name?: string; mesh?: number }[];
  skins?: { joints: number[] }[];
  meshes?: {
    name?: string;
    primitives: { targets?: Record<string, number>[] }[];
    extras?: { targetNames?: unknown };
  }[];
  buffers?: { uri?: string }[];
  images?: { uri?: string }[];
  extensionsRequired?: string[];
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
  const similar = present.find((other) => loose(other) === loose(name));
  return similar === undefined ? name : `${name} (the file has ${similar})`;
}

/** The names of the shapes of a mesh. Without valid names, the loader ignores them all. */
export function shapeNames(mesh: NonNullable<Gltf['meshes']>[number]): string[] {
  const names = mesh.extras?.targetNames;
  const count = mesh.primitives[0]?.targets?.length ?? 0;
  return Array.isArray(names) && names.length === count ? names.map(String) : [];
}

/** The node that turns the head: a bone if there is one, as objects may have the same name. */
export function findHead({ nodes = [], skins = [] }: Gltf): number {
  const bones = new Set(skins.flatMap((skin) => skin.joints));
  const named = nodes.flatMap((node, i) => (node.name === HEAD_BONE ? [i] : []));
  return named.find((i) => bones.has(i)) ?? named[0] ?? -1;
}

/** Everything that keeps a file from being an avatar, in words for whoever built it. */
export function checkAvatar(file: Gltf): string[] {
  const problems: string[] = [];
  const packed = (file.extensionsRequired ?? []).flatMap((name) => COMPRESSION[name] ?? []);
  if (packed.length) {
    problems.push(`It is compressed with ${[...new Set(packed)].join(' and ')}. Export it without.`);
  }
  if ([...(file.buffers ?? []), ...(file.images ?? [])].some(({ uri }) => uri !== undefined)) {
    problems.push('Parts of it are in other files. Export it as one .glb file.');
  }

  const nodes = (file.nodes ?? []).flatMap(({ name }) => name ?? []);
  if (findHead(file) < 0) problems.push(`The bone ${missing(HEAD_BONE, nodes)} is missing.`);

  const meshes = file.meshes ?? [];
  const names = [...new Set(meshes.flatMap(shapeNames))];
  const gaps = BLENDSHAPE_NAMES.filter((name) => !names.includes(name));
  if (gaps.length === BLENDSHAPE_NAMES.length) {
    problems.push('It has no shape with a name of the contract.');
  } else if (gaps.length) {
    const list = gaps.map((name) => missing(name, names)).join(', ');
    problems.push(
      gaps.length === 1 ? `The shape ${list} is missing.` : `${gaps.length} shapes are missing: ${list}.`,
    );
  }
  return problems;
}

/** The description inside a GLB file. Throws AvatarError when it is something else. */
export function readGlb(data: ArrayBuffer): Gltf {
  const view = new DataView(data);
  const isGlb =
    view.byteLength > 20 &&
    view.getUint32(0, true) === 0x46546c67 &&
    view.getUint32(4, true) === 2 &&
    view.getUint32(16, true) === 0x4e4f534a;
  const end = isGlb ? 20 + view.getUint32(12, true) : 0;
  if (!isGlb || end > data.byteLength) throw new AvatarError(['It is not a GLB file.']);
  try {
    return JSON.parse(new TextDecoder().decode(new Uint8Array(data, 20, end - 20))) as Gltf;
  } catch {
    throw new AvatarError(['The GLB file is damaged.']);
  }
}
