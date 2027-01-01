import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { testAvatar } from '../../scripts/test-avatar';
import { checkAvatar, findHead, type Gltf, readGlb } from '../../src/avatar/contract';
import { BLENDSHAPE_NAMES } from '../../src/track/blendshapes';
import { editGlb } from '../edit-glb';

const file = new Uint8Array(readFileSync('public/models/test-avatar.glb'));

/** What the check says about the test avatar after a change. */
const problems = (edit: (gltf: Gltf) => void) => checkAvatar(readGlb(editGlb(file, edit).buffer));

/** Give a shape another name on every mesh. */
const rename = (gltf: Gltf, from: string, to: string) => {
  for (const { extras } of gltf.meshes ?? []) {
    const names = (extras?.targetNames ?? []) as string[];
    if (names.includes(from)) names[names.indexOf(from)] = to;
  }
};

describe('the test avatar', () => {
  test('fulfils the contract', () => {
    expect(problems(() => {})).toEqual([]);
  });

  test('is what its script makes', () => {
    expect(Buffer.from(testAvatar()).equals(file), 'run npm run avatar').toBe(true);
  });
});

describe('checkAvatar', () => {
  test('names everything that is missing at once', () => {
    expect(
      problems((gltf) => {
        rename(gltf, 'jawOpen', 'jawDrop');
        rename(gltf, 'eyeBlinkLeft', 'eyeBlink_L');
        rename(gltf, 'mouthSmileRight', 'MouthSmileRight');
        gltf.nodes!.find(({ name }) => name === 'Head')!.name = 'head';
      }),
    ).toEqual([
      'The bone Head (the file has head) is missing.',
      '3 shapes are missing: eyeBlinkLeft (the file has eyeBlink_L), jawOpen, ' +
        'mouthSmileRight (the file has MouthSmileRight).',
    ]);
  });

  test('needs every single shape', () => {
    for (const name of BLENDSHAPE_NAMES) {
      expect(problems((gltf) => rename(gltf, name, 'x'))).toEqual([`The shape ${name} is missing.`]);
    }
  });

  test('does not mind shapes that the track does not have', () => {
    expect(
      problems((gltf) => {
        const face = gltf.meshes![0]!;
        (face.extras!.targetNames as string[]).push('tongueOut');
        face.primitives[0]!.targets!.push(face.primitives[0]!.targets![0]!);
      }),
    ).toEqual([]);
  });

  test('says so when the shapes have no names', () => {
    expect(
      problems((gltf) => {
        for (const mesh of gltf.meshes!) delete mesh.extras;
      }),
    ).toEqual(['It has no shape with a name of the contract.']);
  });

  test('refuses files in parts and compressed ones', () => {
    expect(
      problems((gltf) => {
        gltf.images = [{ uri: 'skin.png' }];
        gltf.extensionsRequired = ['KHR_draco_mesh_compression', 'KHR_materials_unlit'];
      }),
    ).toEqual([
      'It is compressed with Draco. Export it without.',
      'Parts of it are in other files. Export it as one .glb file.',
    ]);
  });
});

test('the head is the bone, not an object with the same name', () => {
  const nodes = [{ name: 'Head', mesh: 0 }, { name: 'Body' }, { name: 'Head' }];
  expect(findHead({ nodes, skins: [{ joints: [1, 2] }] })).toBe(2);
  expect(findHead({ nodes })).toBe(0);
  expect(findHead({ nodes: [{ name: 'head' }] })).toBe(-1);
});

test.each([
  ['nothing', new Uint8Array()],
  ['a web page', new TextEncoder().encode('<!doctype html><title>Not found</title>')],
  ['half a file', file.slice(0, 5000)],
])('%s is not a GLB file', (_, bytes) => {
  expect(() => readGlb(bytes.slice().buffer as ArrayBuffer)).toThrow('It is not a GLB file.');
});
