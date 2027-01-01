import { beforeEach, expect, it, vi } from 'vitest';
import type { Feed, FeederNews, ToFeeder } from '../../src/audio/messages';
import { PcmQueue } from '../../src/audio/pcm-queue';
import type { PcmChunk } from '../../src/audio/timeline';

const SECOND = 48000;
/** Not at the edge of a batch, or joining across it would go unnoticed. */
const HOLE = [3 * SECOND + 960, 3.5 * SECOND] as const;
const END = 20 * SECOND;
/** Every frame has its own value and the sides differ. Silence in the hole and after the end. */
const sound = (n: number, side: 1 | -1) =>
  (n >= HOLE[0] && n < HOLE[1]) || n >= END ? 0 : (side * (1 + (n % 30011))) / 32768;

let decoded = 0;
/** Searches that run, and how many there have been, all together and at once. */
let running = 0;
let searches = 0;
let atOnce = 0;
/** Milliseconds until a search finds its place. */
let slow = 0;
/** The disk with the file is gone. */
let away = false;
/** Nobody can read the file at this frame. */
let bad = Infinity;
interface FakeTrack {
  failed: boolean;
}
/** A track that could not be read once stays like that. */
const read = (track: FakeTrack, frame = 0) => {
  track.failed ||= away || frame === bad;
  if (track.failed) throw new DOMException('', 'NotReadableError');
  return track;
};
vi.mock('../../src/audio/decode', () => ({
  openAudio: async () => read({ failed: false }),
  async *decodeAudio(track: FakeTrack, from: number): AsyncGenerator<PcmChunk> {
    searches++;
    atOnce = Math.max(atOnce, ++running);
    await new Promise((resolve) => setTimeout(resolve, slow));
    running--;
    for (let start = Math.max(0, from - (from % 960) - 9600); start < END; start += 960) {
      if (start >= HOLE[0] && start < HOLE[1]) continue;
      read(track, start);
      decoded = Math.max(decoded, start + 960);
      const side = (s: 1 | -1) => Float32Array.from({ length: 960 }, (_, i) => sound(start + i, s));
      yield { start, left: side(1), right: side(-1) };
    }
  },
}));

const news: FeederNews[] = [];
const scope = {
  onmessage: async (_: { data: unknown }) => {},
  postMessage: (message: FeederNews) => void news.push(message),
};
vi.stubGlobal('self', scope);
await import('../../src/audio/feed-worker');

let worklet: MessagePort;
let queue: PcmQueue;
/** Frames that the worklet got. */
let got = 0;
let epoch = 0;

beforeEach(async () => {
  const { port1, port2 } = new MessageChannel();
  worklet = port1;
  queue = new PcmQueue();
  [decoded, searches, atOnce, slow, got, bad] = [0, 0, 0, 0, 0, Infinity];
  news.length = 0;
  worklet.onmessage = ({ data }: MessageEvent<Feed>) => {
    if (data.epoch !== epoch) return;
    got += data.chunk?.left.length ?? 0;
    if (data.chunk) queue.push(data.chunk);
    else queue.finish();
  };
  await scope.onmessage({ data: { files: [new Blob()], port: port2 } });
  return () => worklet.close();
});

const tell = (message: ToFeeder) => worklet.postMessage(message);

/** Jump to a frame and play. Returns the first frame that sounds wrong, or -1. */
async function firstWrong(from: number, frames: number): Promise<number> {
  queue.restart(from);
  tell({ type: 'start', epoch: ++epoch, at: [from] });
  const [left, right] = [new Float32Array(128), new Float32Array(128)];
  for (let n = from; n < from + frames; n += 128) {
    await vi.waitUntil(() => queue.has(n + 128), { interval: 1 });
    queue.read(n, left, right);
    for (let i = 0; i < 128; i++)
      if (left[i] !== sound(n + i, 1) || right[i] !== sound(n + i, -1)) return n + i;
    if (n % 16 === 0) tell({ type: 'progress', at: [n + 128] });
  }
  return -1;
}

it('plays both sides of a file in their place, across a hole', async () => {
  expect(await firstWrong(0, 5 * SECOND)).toBe(-1);
});

it('goes on at the new place after every jump, and is silent after the end', async () => {
  await firstWrong(0, 12800);
  expect(await firstWrong(18 * SECOND + 80, 3 * SECOND)).toBe(-1);
  expect(await firstWrong(5 * SECOND, 12800)).toBe(-1);
});

it('keeps only a few seconds of a long file in memory', async () => {
  await firstWrong(0, 12800);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(decoded).toBeLessThan(3 * SECOND);
});

it('searches one place at a time while the playhead is dragged', async () => {
  slow = 100;
  for (let i = 1; i <= 15; i++) {
    tell({ type: 'start', epoch: ++epoch, at: [i * 9600] });
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  expect(await firstWrong(8 * SECOND, SECOND)).toBe(-1);
  expect(atOnce).toBe(1);
  expect(searches).toBeLessThan(12);
});

it('brings a voice back every time its file can be read again', async () => {
  await firstWrong(0, 12800);
  const gone = [{ type: 'gone', index: 0 }];
  for (const at of [10 * SECOND, 15 * SECOND]) {
    away = true;
    tell({ type: 'progress', at: [at - 2 * SECOND] });
    // It is silent, so the others can go on.
    await vi.waitUntil(() => news.length === 1 + gone.length);
    expect(queue.has(END)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 1200));
    away = false;
    tell({ type: 'progress', at: [at] });
    const [left, right] = [new Float32Array(128), new Float32Array(128)];
    await vi.waitUntil(() => {
      queue.read(at + 9600, left, right);
      return left[0] !== 0;
    }, 3000);
    expect([...left]).toEqual(Array.from(left, (_, i) => Math.fround(sound(at + 9600 + i, 1))));
    expect(news).toEqual([{ type: 'open' }, ...gone]);
    gone.push(gone[0]!);
  }
});

it('sends nothing twice while it waits in front of a place that cannot be read', async () => {
  bad = 1.2 * SECOND;
  queue.restart(0);
  tell({ type: 'start', epoch: ++epoch, at: [0] });
  await new Promise((resolve) => setTimeout(resolve, 2500));
  expect(got).toBe(bad);
  expect(news).toEqual([{ type: 'open' }, { type: 'gone', index: 0 }]);
  tell({ type: 'progress', at: [bad + 9600 + 960] });
  await vi.waitUntil(() => got > bad, 3000);
});
