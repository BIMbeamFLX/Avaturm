import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { BLENDSHAPE_NAMES } from '../../src/track/blendshapes';
import { MODEL_SHA256, resultToFrame, TRACKER_VERSION } from '../../src/track/tracker';
import { pairRows } from '../../src/ui/shapes';

const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -50, 1];
type Result = Parameters<typeof resultToFrame>[1];

function result(names: readonly string[]): Result {
  const categories = names.map((categoryName, index) => ({
    categoryName,
    index,
    displayName: '',
    score: categoryName === 'jawOpen' ? 0.71239 : 0.1,
  }));
  return {
    faceBlendshapes: [{ categories, headIndex: 0, headName: '' }],
    facialTransformationMatrixes: [{ rows: 4, columns: 4, data: identity }],
  };
}

describe('resultToFrame', () => {
  test('matches weights by name and drops _neutral', () => {
    const shuffled = ['_neutral', ...BLENDSHAPE_NAMES].reverse();
    const frame = resultToFrame(1.23456789, result(shuffled));
    expect(frame.t).toBe(1.234568);
    expect(frame.w).toHaveLength(51);
    expect(frame.w?.[BLENDSHAPE_NAMES.indexOf('jawOpen')]).toBe(0.7124);
    expect(frame.w?.filter((w) => w === 0.1)).toHaveLength(50);
  });

  test('marks a frame without a face', () => {
    const none = { faceBlendshapes: [], facialTransformationMatrixes: [] };
    expect(resultToFrame(2, none)).toEqual({ t: 2, w: null });
  });

  test('fails when the model changes its names', () => {
    const names = BLENDSHAPE_NAMES.filter((n) => n !== 'jawOpen');
    expect(() => resultToFrame(0, result(names))).toThrow('jawOpen');
  });
});

describe('pinned tracker', () => {
  test('the installed version is the recorded one', () => {
    const pkg = JSON.parse(readFileSync('node_modules/@mediapipe/tasks-vision/package.json', 'utf8'));
    expect(pkg.version).toBe(TRACKER_VERSION);
  });

  test('the model file is the recorded one', () => {
    const model = readFileSync('public/models/face_landmarker.task');
    expect(createHash('sha256').update(model).digest('hex')).toBe(MODEL_SHA256);
  });
});

test('meters show every blendshape once', () => {
  const shown = pairRows(BLENDSHAPE_NAMES).flatMap((r) =>
    [r.left, r.right, r.single].filter((i) => i >= 0),
  );
  expect(shown.sort((a, b) => a - b)).toEqual(BLENDSHAPE_NAMES.map((_, i) => i));
});
