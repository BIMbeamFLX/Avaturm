import { describe, expect, test } from 'vitest';
import { anglesPose, matrixToPose, poseAngles, type Quat } from '../../src/track/pose';

const RAD = Math.PI / 180;

/** Column-major matrix for a rotation around one axis, with uniform scale and translation. */
function matrix(axis: 'x' | 'y' | 'z', deg: number, scale = 1, p = [0, 0, 0]): number[] {
  const c = Math.cos(deg * RAD) * scale;
  const s = Math.sin(deg * RAD) * scale;
  const o = scale;
  const columns = {
    x: [o, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0],
    y: [c, 0, -s, 0, 0, o, 0, 0, s, 0, c, 0],
    z: [c, s, 0, 0, -s, c, 0, 0, 0, 0, o, 0],
  };
  return [...columns[axis], ...p, 1];
}

const rotate = ([x, y, z, w]: Quat, v: number[]) => {
  const [a, b, c] = v as [number, number, number];
  const tx = 2 * (y * c - z * b);
  const ty = 2 * (z * a - x * c);
  const tz = 2 * (x * b - y * a);
  return [a + w * tx + y * tz - z * ty, b + w * ty + z * tx - x * tz, c + w * tz + x * ty - y * tx];
};

describe('matrixToPose', () => {
  test('reads identity and translation', () => {
    expect(matrixToPose(matrix('x', 0, 1, [1, 2, -50]))).toEqual({
      q: [0, 0, 0, 1],
      p: [1, 2, -50],
    });
  });

  // 170 and beyond take the branches for a negative trace.
  test.each(
    (['x', 'y', 'z'] as const).flatMap((axis) =>
      [-179, -90, -20, 20, 90, 170, 180].map((deg) => [axis, deg] as const),
    ),
  )('rotates vectors like the matrix does: %s %i°', (axis, deg) => {
    const m = matrix(axis, deg, 1.7);
    const { q } = matrixToPose(m);
    expect(Math.hypot(...q)).toBeCloseTo(1, 9);
    [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ].forEach((v, col) => {
      const expected = m.slice(col * 4, col * 4 + 3).map((x) => x / 1.7);
      rotate(q, v).forEach((x, i) => expect(x).toBeCloseTo(expected[i]!, 6));
    });
  });

  test('refuses a row-major matrix', () => {
    const m = matrix('y', 20, 1, [1, 2, -50]);
    const transposed = m.map((_, i) => m[(i % 4) * 4 + Math.floor(i / 4)]!);
    expect(() => matrixToPose(transposed)).toThrow('bottom row');
  });

  test('refuses a wrong size', () => {
    expect(() => matrixToPose([1, 2, 3])).toThrow('expected 16 values, got 3');
  });
});

describe('poseAngles', () => {
  test.each([
    ['y', 'yaw'],
    ['x', 'pitch'],
    ['z', 'roll'],
  ] as const)('%s axis is %s', (axis, name) => {
    const angles = poseAngles(matrixToPose(matrix(axis, 25)).q);
    const expected = { yaw: 0, pitch: 0, roll: 0, [name]: 25 };
    for (const key of ['yaw', 'pitch', 'roll'] as const) {
      expect(angles[key]).toBeCloseTo(expected[key], 6);
    }
  });
});

test('anglesPose is the way back from poseAngles', () => {
  for (const angles of ['0 0 0', '30 -20 10', '-75 60 -45', '120 5 170']) {
    const [yaw, pitch, roll] = angles.split(' ').map(Number) as [number, number, number];
    const back = poseAngles(anglesPose(yaw, pitch, roll));
    [back.yaw, back.pitch, back.roll].forEach((x, i) =>
      expect(x).toBeCloseTo([yaw, pitch, roll][i]!, 9),
    );
  }
});
