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

/** The same GLB file with a blue picture on a material: one point as PNG, inside the file. */
export function paintBlue(file: Uint8Array, name: string): Uint8Array<ArrayBuffer> {
  const blue = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC',
    'base64',
  );
  return editGlb(
    file,
    (gltf, at) => {
      const { bufferViews: views, materials } = gltf as {
        bufferViews: object[];
        materials: { name: string; pbrMetallicRoughness: object }[];
      };
      Object.assign(gltf, {
        images: [{ bufferView: views.length, mimeType: 'image/png' }],
        textures: [{ source: 0 }],
      });
      views.push({ buffer: 0, byteOffset: at, byteLength: blue.length });
      const { pbrMetallicRoughness: look } = materials.find((m) => m.name === name)!;
      Object.assign(look, { baseColorTexture: { index: 0 } });
      gltf.buffers = [{ byteLength: at + blue.length } as object];
    },
    blue,
  );
}
