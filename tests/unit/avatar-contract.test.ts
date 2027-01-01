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
      const found = problems((gltf) => rename(gltf, name, 'x'));
      expect(found).toEqual([`The shape ${name} is missing.`]);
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
        gltf.extensionsUsed = ['KHR_draco_mesh_compression', 'KHR_materials_unlit'];
      }),
    ).toEqual([
      'It is compressed with Draco. Export it without.',
      'Parts of it are in other files. Export it as one .glb file.',
    ]);
  });
});

test('a face that does not turn with the head is noticed', () => {
  const problem = ['No mesh with shapes follows the bone Head.'];
  // The meshes lie beside the bones, as they do without an armature modifier.
  const aside = (gltf: Gltf) => {
    const head = gltf.nodes!.find(({ name }) => name === 'Head')!;
    gltf.nodes![0]!.children!.push(...head.children!);
    head.children = [];
  };
  expect(problems(aside)).toEqual(problem);
  const skinned = (joints: string[]) => (gltf: Gltf) => {
    aside(gltf);
    const node = (name: string) => gltf.nodes!.findIndex((n) => n.name === name);
    gltf.skins!.push({ joints: joints.map(node) });
    gltf.nodes!.find(({ name }) => name === 'Face')!.skin = 1;
  };
  expect(problems(skinned(['Body']))).toEqual(problem);
  expect(problems(skinned(['Body', 'Head']))).toEqual([]);
});

describe('the head is the bone that turns the face', () => {
  const scenes = [{ nodes: [0] }];
  const meshes = [
    { primitives: [{ targets: [{ POSITION: 0 }] }], extras: { targetNames: ['jawOpen'] } },
  ];

  test('and not an object with the same name', () => {
    const armature = (bone: string): Gltf => ({
      scenes,
      nodes: [{ name: 'Head', children: [1, 2] }, { name: bone }, { mesh: 0, skin: 0 }],
      skins: [{ joints: [1] }],
      meshes,
    });
    expect(findHead(armature('Head'))).toBe(1);
    expect(findHead(armature('head'))).toBe(-1);
    expect(checkAvatar(armature('head'))[0]).toBe('The bone Head (the file has head) is missing.');
  });

  test('and not the face itself, in a file without a skin', () => {
    // Blender numbers children before their parents.
    const nodes = [
      { name: 'Head', children: [2] },
      { name: 'Head', mesh: 0 },
      { name: 'Head', children: [1, 3] },
      { name: 'Hair', mesh: 1 },
    ];
    expect(findHead({ scenes, nodes, meshes })).toBe(2);
    // Without any bone, an object that carries the face will do.
    expect(findHead({ scenes, nodes: [{ name: 'Head', mesh: 0 }], meshes })).toBe(0);
  });

  test('and not the one of a second figure, or of another scene', () => {
    const nodes = [
      { name: 'Mannequin', children: [1] },
      { name: 'Head' },
      { name: 'Anna', children: [3, 4] },
      { name: 'Head' },
      { mesh: 0, skin: 1 },
    ];
    const skins = [{ joints: [1] }, { joints: [3] }];
    expect(findHead({ scenes: [{ nodes: [0, 2] }], nodes, skins, meshes })).toBe(3);
    const two = { scenes: [{ nodes: [2] }, { nodes: [0] }], nodes, skins, meshes };
    expect(findHead(two)).toBe(3);
    expect(findHead({ ...two, scene: 1 })).toBe(1);
    expect(checkAvatar({ ...two, scene: 1 })).toEqual([
      'It has no shape with a name of the contract.',
    ]);
  });
});

test.each([
  ['nothing', new Uint8Array(), 'It is not a GLB file.'],
  ['a web page', new TextEncoder().encode('<!doctype html><p>Hello</p>'), 'It is not a GLB file.'],
  ['half a file', file.slice(0, 5000), 'The end of the file is missing.'],
  ['a file with a hole', file.slice().fill(0, 2000, 3000), 'The file is damaged.'],
])('%s is refused', (_, bytes, message) => {
  expect(() => readGlb(bytes.slice().buffer as ArrayBuffer)).toThrow(message);
});

test('the document names the same shapes', () => {
  const text = readFileSync('docs/avatar-contract.md', 'utf8');
  const shape = /\b(?:brow|cheek|eye|jaw|mouth|nose)[A-Z]\w*/g;
  const shapes = (part: string) => [...part.matchAll(shape)];
  const table = text.split('\n').filter((line) => line.replace('| `', '').search(shape) === 0);
  const script = /```python\n([^]*?)```/.exec(text)![1]!;
  for (const part of [table.map((line) => line.split('|')[1]).join(), script]) {
    expect(shapes(part).map(String).sort()).toEqual([...BLENDSHAPE_NAMES].sort());
  }
});
