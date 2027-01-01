import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PictureFeed } from '../../src/video/picture-feed';

const FRAME = 0.04;
/** Every tenth picture is marked as a keyframe. */
const KEY = 10;
/** At every one of these the decoder can really start. */
let trueKey = KEY;
/** Pictures before the first one are missing. */
let firstPicture = 0;
/** This one cannot be decoded, nor can those behind it up to the next keyframe. */
let broken = -1;
/** Jumps of the decoder, and pictures that are neither shown nor thrown away. */
let opened: number[] = [];
let alive = 0;
let shown: number[] = [];
let feed: PictureFeed;

const number = (t: number) => Math.floor(t / FRAME + 1e-6);
const picture = (i: number) => {
  alive++;
  return { timestamp: i * FRAME, i, draw: () => {}, close: () => alive-- };
};

vi.mock('mediabunny', () => ({
  ALL_FORMATS: [],
  BlobSource: class {},
  Input: class {
    getPrimaryVideoTrack = async () => ({ getDecoderConfig: async () => ({}) });
  },
  EncodedPacketSink: class {
    async getKeyPacket(t: number, options?: { verifyKeyPackets?: boolean }) {
      const distance = options?.verifyKeyPackets ? trueKey : KEY;
      return { timestamp: (number(t) - (number(t) % distance)) * FRAME };
    }
  },
  VideoSampleSink: class {
    async *samples(from: number) {
      opened.push(number(from));
      const first = Math.max(firstPicture, number(from));
      for (let i = first - (first % trueKey); i < 200; i++) {
        if (i === broken) throw new Error('This picture is broken.');
        if (i >= first) yield picture(i);
      }
    }
  },
}));

/** Page and worker in one process, each with its own side of the messages. */
class FakeWorker {
  onmessage: (e: { data: unknown }) => void = () => {};
  postMessage(data: unknown) {
    queueMicrotask(() => (self as unknown as FakeWorker).onmessage({ data }));
  }
  terminate() {}
}

const settle = async () => {
  for (let i = 0; i < 80; i++) await Promise.resolve();
};
const jump = async (i: number) => {
  feed.open(i * FRAME + 0.001);
  await settle();
};
const play = async (from: number, to: number) => {
  for (let i = from; i <= to; i++) {
    feed.tick(i * FRAME + 0.001);
    await settle();
  }
};

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['performance'] });
  [firstPicture, trueKey, broken, opened, alive, shown] = [0, KEY, -1, [], 0, []];
  let worker: FakeWorker;
  vi.stubGlobal('self', {
    postMessage: (data: unknown) => queueMicrotask(() => worker.onmessage({ data })),
  });
  vi.stubGlobal('VideoDecoder', { isConfigSupported: async () => ({ supported: true }) });
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      getContext = () => ({});
      transferToImageBitmap() {
        alive++;
        return { close: () => alive-- };
      }
    },
  );
  vi.stubGlobal(
    'Worker',
    class extends FakeWorker {
      constructor() {
        super();
        worker = this;
      }
    },
  );
  await import('../../src/video/picture-worker');
  const { PictureFeed } = await import('../../src/video/picture-feed');
  feed = new PictureFeed({} as File, { width: 16, height: 9 }, (_, t) => shown.push(number(t)));
});

describe('PictureFeed', () => {
  it('shows every picture when its time has come', async () => {
    await jump(0);
    expect(shown).toEqual([0]);
    await play(0, 5);
    expect(shown).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('shows the first picture of a video that begins later', async () => {
    firstPicture = 7;
    await jump(0);
    expect(shown).toEqual([7]);
    await play(0, 8);
    expect(shown).toEqual([7, 8]);
  });

  it('shows one picture on the way when many jumps come at once', async () => {
    for (let i = 20; i <= 90; i += 10) feed.open(i * FRAME + 0.001);
    await settle();
    expect(opened).toEqual([20, 90]);
    expect(shown).toEqual([20, 90]);
  });

  it('leaves out pictures up to a keyframe ahead when it is far behind', async () => {
    await jump(0);
    await play(0, 1);
    await play(4, 4);
    expect(opened).toEqual([0]);
    await play(65, 67);
    expect(opened).toEqual([0, 65]);
    expect(shown.slice(-2)).toEqual([66, 67]);
  });

  it('does not start afresh at a keyframe that is only marked as one', async () => {
    trueKey = 100;
    await jump(0);
    await play(0, 1);
    await play(65, 67);
    expect(opened).toEqual([0]);
    await play(105, 106);
    expect(opened).toEqual([0, 105]);
    expect(shown.at(-1)).toBe(106);
  });

  it('does not hoard pictures, however often it leaves some out', async () => {
    await jump(0);
    for (let i = 20; i < 180; i += 20) await play(i, i);
    // Three on the page, and one or two in the decoder.
    expect(alive).toBeLessThanOrEqual(5);
  });

  it('goes on behind a picture that cannot be decoded', async () => {
    broken = 43;
    await jump(38);
    await play(38, 46);
    expect(shown).toEqual([38, 39, 40, 41, 42]);
    // It tries again once per second. First, the keyframe still lies before the broken picture.
    expect(opened).toEqual([38]);
    vi.advanceTimersByTime(1100);
    await play(47, 52);
    expect(opened).toEqual([38, 47]);
    vi.advanceTimersByTime(1100);
    await play(72, 74);
    expect(opened).toEqual([38, 47, 72]);
    expect(shown.slice(-3)).toEqual([72, 73, 74]);
  });
});
