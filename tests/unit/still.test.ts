import { expect, it } from 'vitest';
import { HEIGHT, WIDTH } from '../../src/export/formats';
import { tiles } from '../../src/export/still';

it.each([1, 2, 3, 4])('%i speakers sit side by side and are equally large', (count) => {
  const all = tiles(count);
  const [{ y, width, height }] = all as [ReturnType<typeof tiles>[number]];
  expect(all).toHaveLength(count);
  for (const [i, tile] of all.entries()) {
    expect(tile).toEqual({ x: 24 + i * (width + 24), y, width, height });
  }
  // The same room on the left and on the right, above and below.
  expect(WIDTH - count * (width + 24)).toBe(24);
  expect(HEIGHT - height - y).toBeCloseTo(y, -0.5);
  expect(y).toBeGreaterThanOrEqual(24);
  // A head with shoulders is a bit higher than wide.
  expect(height / width).toBeLessThanOrEqual(1.7);
});
