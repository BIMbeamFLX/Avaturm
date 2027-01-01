import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PictureFeed } from '../../src/video/picture-feed';

const FRAME = 0.04;
/** Every tenth picture is a keyframe. */
const KEY = 10;
/** Pictures before the first one are missing, those from `brokenFrom` on cannot be decoded. */
let firstPicture = 0;
let brokenFrom = Infinity;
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
    getPrimaryVideoTrack = async () => ({});
  },
  EncodedPacketSink: class {
    getKeyPacket = async (t: number) => ({ timestamp: (number(t) - (number(t) % KEY)) * FRAME });
  },
  VideoSampleSink: class {
    async *samples(from: number) {
      opened.push(number(from));
      for (let i = Math.max(firstPicture, number(from)); i < 200; i++) {
        if (i >= brokenFrom) throw new Error('This picture is broken.');
        yield picture(i);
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
  [firstPicture, brokenFrom, opened, alive, shown] = [0, Infinity, [], 0, []];
  let worker: FakeWorker;
  vi.stubGlobal('self', {
    postMessage: (data: unknown) => queueMicrotask(() => worker.onmessage({ data })),
  });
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

  it('does not hoard pictures, however often it leaves some out', async () => {
    await jump(0);
    for (let i = 20; i < 180; i += 20) await play(i, i);
    // Three on the page, and one or two in the decoder.
    expect(alive).toBeLessThanOrEqual(5);
  });

  it('waits a moment and goes on after a picture that cannot be decoded', async () => {
    brokenFrom = 3;
    await jump(0);
    await play(0, 10);
    expect(shown).toEqual([0, 1, 2]);
    expect(opened).toEqual([0]);
    brokenFrom = Infinity;
    vi.advanceTimersByTime(1100);
    await play(28, 30);
    expect(opened).toEqual([0, 28]);
    expect(shown).toEqual([0, 1, 2, 28, 29, 30]);
  });
});
