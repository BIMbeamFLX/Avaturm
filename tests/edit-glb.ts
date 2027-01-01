import type { Gltf } from '../src/avatar/contract';

/** The same GLB file with another description. Its binary part stays as it is. */
export function editGlb(file: Uint8Array, edit: (gltf: Gltf) => void): Uint8Array<ArrayBuffer> {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const end = 20 + view.getUint32(12, true);
  const gltf = JSON.parse(new TextDecoder().decode(file.subarray(20, end))) as Gltf;
  edit(gltf);
  const text = new TextEncoder().encode(JSON.stringify(gltf));
  const size = Math.ceil(text.length / 4) * 4;
  const edited = new Uint8Array(20 + size + file.length - end).fill(0x20);
  edited.set(file.subarray(0, 20));
  edited.set(text, 20);
  edited.set(file.subarray(end), 20 + size);
  const head = new DataView(edited.buffer);
  head.setUint32(8, edited.length, true);
  head.setUint32(12, size, true);
  return edited;
}
