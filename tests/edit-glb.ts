import type { Gltf } from '../src/avatar/contract';

/**
 * The same GLB file with another description. `more` is added behind its binary part, and `edit`
 * hears where.
 */
export function editGlb(
  file: Uint8Array,
  edit: (gltf: Gltf, at: number) => void,
  more = new Uint8Array(),
): Uint8Array<ArrayBuffer> {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const end = 20 + view.getUint32(12, true);
  const gltf = JSON.parse(new TextDecoder().decode(file.subarray(20, end))) as Gltf;
  const binary = view.getUint32(end, true);
  edit(gltf, binary);
  const text = new TextEncoder().encode(JSON.stringify(gltf));
  const fit = (size: number) => Math.ceil(size / 4) * 4;
  const start = 20 + fit(text.length);
  const edited = new Uint8Array(start + file.length - end + fit(more.length)).fill(0x20, 0, start);
  edited.set(file.subarray(0, 20));
  edited.set(text, 20);
  edited.set(file.subarray(end), start);
  edited.set(more, start + 8 + binary);
  const head = new DataView(edited.buffer);
  head.setUint32(8, edited.length, true);
  head.setUint32(12, start - 20, true);
  head.setUint32(start, binary + fit(more.length), true);
  return edited;
}
