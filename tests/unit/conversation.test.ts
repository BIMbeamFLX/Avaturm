import { describe, expect, it } from 'vitest';
import { PEAKS_PER_SECOND } from '../../src/audio/format';
import { findTurns, listen } from '../../src/studio/conversation';

type Part = [from: number, to: number, level: number];

/** Peaks of a recording with speech in some parts and hiss everywhere else. */
function recording(seconds: number, parts: Part[], hiss = 1): Uint8Array {
  const peaks = new Uint8Array(seconds * PEAKS_PER_SECOND).fill(hiss);
  for (const [from, to, level] of parts) {
    for (let i = from * PEAKS_PER_SECOND; i < to * PEAKS_PER_SECOND; i++) {
      // Syllables: four per second, with a dip between them.
      peaks[i] = Math.max(hiss, level * Math.abs(Math.sin((Math.PI * 4 * i) / PEAKS_PER_SECOND)));
    }
  }
  return peaks;
}

const rounded = (list: { from: number; to: number }[]) =>
  list.map(({ from, to }) => [Math.round(from * 10) / 10, Math.round(to * 10) / 10]);

describe('listen', () => {
  it('finds what somebody says, loud or quiet, and bridges short pauses', () => {
    for (const level of [200, 20]) {
      const peaks = recording(20, [
        [1, 4, level],
        [4.5, 6, level],
        [9, 12, level],
      ]);
      const { passages } = listen([{ peaks, offset: 0 }]);
      expect(rounded(passages[0]!)).toEqual([
        [1, 6],
        [9, 12],
      ]);
    }
  });

  it('hears nothing in a recording of hiss', () => {
    const { passages } = listen([{ peaks: recording(30, [], 3), offset: 0 }]);
    expect(passages).toEqual([[]]);
    expect(findTurns(passages)).toEqual([]);
  });

  it('does not take what leaks from one microphone into the other for speech', () => {
    const anna = recording(20, [
      [1, 5, 200],
      [10, 14, 12],
    ]);
    const jonas = recording(20, [
      [1, 5, 10],
      [10, 14, 160],
    ]);
    const { passages } = listen([
      { peaks: anna, offset: 0 },
      { peaks: jonas, offset: 0 },
    ]);
    expect(passages.map(rounded)).toEqual([[[1, 5]], [[10, 14]]]);
  });

  it('compares at the same moment when a recording starts later', () => {
    const anna = recording(20, [
      [1, 5, 200],
      [10, 14, 12],
    ]);
    const jonas = recording(12, [[2, 6, 160]]);
    const { passages } = listen([
      { peaks: anna, offset: 0 },
      { peaks: jonas, offset: 8 },
    ]);
    expect(passages.map(rounded)).toEqual([[[1, 5]], [[10, 14]]]);
    expect(findTurns(passages).map((t) => t.lane)).toEqual([0, 1]);
  });

  it('gives the word to whoever goes on, not to a remark', () => {
    const anna = recording(20, [[1, 8, 200]]);
    const jonas = recording(20, [
      [3, 4, 200],
      [7, 15, 200],
    ]);
    const { passages } = listen([
      { peaks: anna, offset: 0 },
      { peaks: jonas, offset: 0 },
    ]);
    expect(findTurns(passages).map((t) => t.lane)).toEqual([0, 1]);
    expect(rounded(findTurns(passages))).toEqual([
      [1, 8],
      [7, 15],
    ]);
  });

  it('ignores one bang when it judges how loud a person is', () => {
    const peaks = recording(60, [[1, 50, 60]]);
    peaks.fill(255, 5200, 5210);
    expect(listen([{ peaks, offset: 0 }]).loud[0]).toBeLessThan(70);
  });
});
