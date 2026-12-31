import type { InputVideoTrack } from 'mediabunny';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PictureFeed } from '../../src/video/picture-feed';

const FRAME = 0.04;
/** Pictures from this one on cannot be decoded. */
let brokenFrom = Infinity;
let opened: number[] = [];
let alive = 0;

vi.mock('mediabunny', () => ({
  VideoSampleSink: class {
    async *samples(from: number) {
      opened.push(from);
      for (let i = Math.floor(from / FRAME + 1e-6); i < 100; i++) {
        if (i >= brokenFrom) throw new Error('This picture is broken.');
        alive++;
        yield { timestamp: i * FRAME, duration: FRAME, close: () => alive-- };
      }
    }
  },
}));

let shown: number[] = [];
let feed: PictureFeed;
/** Let the decoder work as far as it wants to. */
const settle = async () => {
  for (let i = 0; i < 50; i++) await Promise.resolve();
};
const play = async (from: number, to: number) => {
  for (let i = from; i <= to; i++) {
    feed.tick(i * FRAME + 0.001);
    await settle();
  }
};
const numbers = () => shown.map((t) => Math.round(t / FRAME));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['performance'] });
  [brokenFrom, opened, alive, shown] = [Infinity, [], 0, []];
  feed = new PictureFeed({} as InputVideoTrack, ({ timestamp }) => shown.push(timestamp));
});
afterEach(() => vi.useRealTimers());

describe('PictureFeed', () => {
  it('shows every picture when its time has come', async () => {
    feed.open(0);
    await settle();
    await play(0, 5);
    expect(numbers()).toEqual([0, 1, 2, 3, 4, 5]);
    feed.close();
    await settle();
    expect(alive).toBe(0);
  });

  it('leaves out pictures that come too late, and starts afresh far behind', async () => {
    feed.open(0);
    await settle();
    await play(0, 1);
    await play(4, 4);
    expect(numbers()).toEqual([0, 1, 4]);
    await play(60, 61);
    expect(opened.map((t) => Math.floor(t / FRAME))).toEqual([0, 60]);
    expect(numbers().slice(-2)).toEqual([60, 61]);
  });

  it('waits a moment and goes on after a picture that cannot be decoded', async () => {
    brokenFrom = 3;
    feed.open(0);
    await settle();
    await play(0, 10);
    expect(numbers()).toEqual([0, 1, 2]);
    expect(opened).toHaveLength(1);
    brokenFrom = Infinity;
    vi.advanceTimersByTime(1100);
    await play(28, 30);
    expect(opened).toHaveLength(2);
    expect(numbers()).toEqual([0, 1, 2, 28, 29, 30]);
  });
});
