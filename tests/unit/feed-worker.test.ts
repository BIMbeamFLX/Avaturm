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
const read = () => {
  if (away) throw new DOMException('', 'NotReadableError');
};
vi.mock('../../src/audio/decode', () => ({
  openAudio: async () => {
    read();
    return {};
  },
  async *decodeAudio(_: unknown, from: number): AsyncGenerator<PcmChunk> {
    searches++;
    atOnce = Math.max(atOnce, ++running);
    await new Promise((resolve) => setTimeout(resolve, slow));
    running--;
    for (let start = from - (from % 960); start < END; start += 960) {
      if (start >= HOLE[0] && start < HOLE[1]) continue;
      read();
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
let epoch = 0;

beforeEach(async () => {
  const { port1, port2 } = new MessageChannel();
  worklet = port1;
  queue = new PcmQueue();
  [decoded, searches, atOnce, slow] = [0, 0, 0, 0];
  news.length = 0;
  worklet.onmessage = ({ data }: MessageEvent<Feed>) => {
    if (data.epoch !== epoch) return;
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

it('goes on at the new place after a jump, and is silent after the end', async () => {
  await firstWrong(0, 12800);
  expect(await firstWrong(18 * SECOND + 80, 3 * SECOND)).toBe(-1);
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

it('brings a voice back when its file can be read again', async () => {
  await firstWrong(0, 12800);
  away = true;
  // It is silent, so the others can go on.
  await vi.waitUntil(() => queue.has(END));
  await new Promise((resolve) => setTimeout(resolve, 1200));
  away = false;
  const at = 10 * SECOND;
  tell({ type: 'progress', at: [at] });
  const [left, right] = [new Float32Array(128), new Float32Array(128)];
  await vi.waitUntil(() => {
    queue.read(at + 9600, left, right);
    return left[0] !== 0;
  }, 3000);
  expect([...left]).toEqual(Array.from(left, (_, i) => Math.fround(sound(at + 9600 + i, 1))));
  expect(news).toEqual([{ type: 'open' }, { type: 'gone', index: 0 }]);
});
