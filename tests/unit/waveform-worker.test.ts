import { beforeEach, expect, it, vi } from 'vitest';
import { PEAKS_PER_SECOND, SAMPLE_RATE } from '../../src/audio/format';
import type { PcmChunk } from '../../src/audio/timeline';
import type { WaveformNews } from '../../src/audio/waveform-worker';

const LENGTH = 12;
/** Second at which the file cannot be read, and how often. */
let failure = { at: Infinity, times: 0 };

/** Every second is as loud as its number. Half a second is missing in the third one. */
vi.mock('../../src/audio/decode', () => ({
  openAudio: async () => ({}),
  async *decodeAudio(
    _: unknown,
    from: number,
    onloss: (seconds: number) => void,
  ): AsyncGenerator<PcmChunk> {
    for (let second = Math.floor(from / SAMPLE_RATE); second < LENGTH; second++) {
      if (second === failure.at && failure.times-- > 0)
        throw new DOMException('', 'NotReadableError');
      const missing = second === 2;
      if (missing) onloss(0.5);
      const left = new Float32Array(missing ? SAMPLE_RATE / 2 : SAMPLE_RATE).fill(
        (second + 1) / 255,
      );
      yield { start: second * SAMPLE_RATE, left, right: left };
    }
  },
}));

const news: WaveformNews[] = [];
const scope = {
  onmessage: async (_: { data: unknown }) => {},
  postMessage: (message: WaveformNews) => void news.push(message),
};
vi.stubGlobal('self', scope);
await import('../../src/audio/waveform-worker');

beforeEach(() => {
  news.length = 0;
  failure = { at: Infinity, times: 0 };
});

/** The loudness that the page puts together. */
function drawn(): number[] {
  const peaks = new Uint8Array(LENGTH * PEAKS_PER_SECOND);
  for (const part of news) {
    if (part.type === 'peaks') part.peaks.forEach((peak, i) => (peaks[part.at + i] = peak));
  }
  return [...peaks];
}
const expected = Array.from({ length: LENGTH * PEAKS_PER_SECOND }, (_, i) =>
  i >= 2.5 * PEAKS_PER_SECOND && i < 3 * PEAKS_PER_SECOND
    ? 0
    : Math.floor(i / PEAKS_PER_SECOND) + 1,
);

it('tells how loud a file is, and how much of it is missing', async () => {
  await scope.onmessage({ data: new Blob() });
  expect(drawn()).toEqual(expected);
  expect(news.filter((part) => part.type !== 'peaks')).toEqual([{ type: 'end', lost: 0.5 }]);
});

it('goes on where it was when the file can be read again', async () => {
  failure = { at: 8, times: 2 };
  await scope.onmessage({ data: new Blob() });
  expect(drawn()).toEqual(expected);
  const others = news.filter((part) => part.type !== 'peaks');
  expect(others).toEqual([{ type: 'gone' }, { type: 'end', lost: 0.5 }]);
});
