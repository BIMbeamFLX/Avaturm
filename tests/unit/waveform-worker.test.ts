import { beforeEach, expect, it, vi } from 'vitest';
import { PEAKS_PER_SECOND, SAMPLE_RATE } from '../../src/audio/format';
import type { PcmChunk } from '../../src/audio/timeline';
import type { WaveformNews } from '../../src/audio/waveform-worker';

const LENGTH = 12;
/** Seconds between which there is no sound. */
let holes: [number, number][] = [];
const isSilent = (t: number) => holes.some(([from, to]) => t >= from && t < to);
/** When the first packet begins. */
let first = 0;
let duration = async () => LENGTH;
/** Second at which the file cannot be read, and how often. */
let failure = { at: Infinity, times: 0 };

/** Every second is as loud as its number. */
vi.mock('../../src/audio/decode', () => ({
  openAudio: async () => ({
    getFirstTimestamp: async () => first,
    computeDuration: () => duration(),
  }),
  async *decodeAudio(_: unknown, from: number): AsyncGenerator<PcmChunk> {
    for (let tenth = Math.floor((10 * from) / SAMPLE_RATE); tenth < 10 * LENGTH; tenth++) {
      const second = Math.floor(tenth / 10);
      if (second === failure.at && failure.times-- > 0)
        throw new DOMException('', 'NotReadableError');
      if (isSilent(tenth / 10)) continue;
      const left = new Float32Array(SAMPLE_RATE / 10).fill((second + 1) / 255);
      yield { start: (tenth * SAMPLE_RATE) / 10, left, right: left };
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
  // A recording of a call leaves out short silences. They are not missing.
  holes = [
    [1.5, 3],
    [6, 6.4],
  ];
  first = 0;
  duration = async () => LENGTH;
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
const expected = () =>
  Array.from({ length: LENGTH * PEAKS_PER_SECOND }, (_, i) => {
    const t = i / PEAKS_PER_SECOND;
    return isSilent(t) ? 0 : Math.floor(t) + 1;
  });
const others = () => news.filter((part) => part.type !== 'peaks');

it('tells how loud a file is, and how much of it is missing', async () => {
  await scope.onmessage({ data: new Blob() });
  expect(drawn()).toEqual(expected());
  expect(others()).toEqual([{ type: 'end', lost: 1.5 }]);
});

it.each([4, 8])('goes on where it was when second %i can be read again', async (at) => {
  failure = { at, times: 2 };
  await scope.onmessage({ data: new Blob() });
  expect(drawn()).toEqual(expected());
  expect(others()).toEqual([{ type: 'gone' }, { type: 'end', lost: 1.5 }]);
});

it.each([
  ['from the first packet on', 0, 2 + 3],
  ['but not before it', 2, 3],
])('counts what is missing at the start and the end, %s', async (_, start, lost) => {
  first = start;
  holes = [
    [0, 2],
    [9, LENGTH],
  ];
  await scope.onmessage({ data: new Blob() });
  expect(others()).toEqual([{ type: 'end', lost }]);
});

it('comes to an end when the end of the file is damaged', async () => {
  duration = async () => {
    throw new Error('Bad unsigned int size 15');
  };
  await scope.onmessage({ data: new Blob() });
  expect(others()).toEqual([{ type: 'end', lost: 1.5 }]);
});
