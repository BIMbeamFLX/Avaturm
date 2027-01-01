import { describe, expect, it } from 'vitest';
import { keep, looks, looksIn, TEST_LOOK } from '../../src/avatar/looks';

describe('avatars to choose from', () => {
  it('are called like their files', () => {
    const files = { '/avatars/Max.glb': '/a.glb', '/avatars/Old robot.v2.GLB': '/b.glb' };
    expect(looksIn(files)).toEqual([
      { name: 'Max', source: '/a.glb' },
      { name: 'Old robot.v2', source: '/b.glb' },
    ]);
  });

  it('end with the test avatar, behind those of the folder', () => {
    expect(looks.at(-1)).toBe(TEST_LOOK);
  });

  it('are kept once under each name, the newest version of them', () => {
    const before = [...looks];
    const [old, other, anew] = ['robot', 'queen', 'robot'].map((name) => ({
      name,
      source: new Blob(),
    }));
    for (const look of [old!, other!, anew!]) keep(look);
    expect(looks).toHaveLength(before.length + 2);
    expect(looks.slice(0, -2)).toEqual(before);
    expect(looks.at(-2)).toBe(anew);
    expect(looks.at(-1)).toBe(other);
  });
});
