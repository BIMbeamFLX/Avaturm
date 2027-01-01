import { expect, it, vi } from 'vitest';
import type { FromPictures, ToPictures } from '../../src/video/picture-worker';

/** Ten pictures per second. Every fifth is a key frame. */
const LENGTH = 100;
/** The reader of the file finds no way from the pictures before this stretch to those behind it. */
const DAMAGED = [32, 48] as const;

vi.mock('mediabunny', () => {
  const packet = (i: number) => ({ timestamp: i / 10, sequenceNumber: i });
  const isLost = (i: number) => i >= DAMAGED[0] && i < DAMAGED[1];
  return {
    ALL_FORMATS: [],
    BlobSource: class {},
    Input: class {
      getPrimaryVideoTrack = async () => ({ getDecoderConfig: async () => ({}) });
    },
    EncodedPacketSink: class {
      getPacket = async () => packet(LENGTH - 1);
      getKeyPacket = async (t: number) => {
        let i = Math.min(LENGTH - 1, Math.floor(10 * t));
        while (i % 5 > 0 || isLost(i)) i--;
        return packet(i);
      };
    },
    VideoSampleSink: class {
      async *samples(from: number) {
        for (let i = Math.round(10 * from); i < LENGTH && !isLost(i); i++) {
          yield { timestamp: i / 10, draw() {}, close() {} };
        }
      }
    },
  };
});
vi.stubGlobal('VideoDecoder', { isConfigSupported: async () => ({ supported: true }) });
vi.stubGlobal(
  'OffscreenCanvas',
  class {
    getContext = () => ({});
    transferToImageBitmap = () => ({});
  },
);

const news: FromPictures[] = [];
const scope = {
  onmessage: (_: { data: ToPictures }) => {},
  postMessage(message: FromPictures) {
    news.push(message);
    // The page shows every picture at once.
    if (message.type === 'picture') tell({ type: 'used', run: message.run });
  },
};
const tell = (data: ToPictures) => queueMicrotask(() => scope.onmessage({ data }));
vi.stubGlobal('self', scope);
await import('../../src/video/picture-worker');

it('tells when the pictures seem to end in the middle, but not at the end', async () => {
  tell({ type: 'load', file: new File([], 'a.mp4'), width: 1, height: 1 });
  tell({ type: 'open', run: 1, time: 0 });
  await vi.waitUntil(() => news.at(-1)?.type === 'broken');
  tell({ type: 'open', run: 2, time: 5 });
  await vi.waitUntil(() => news.length === 32 + 1 + 50);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(news.map((m) => (m.type === 'picture' ? Math.round(10 * m.t) : m.type))).toEqual([
    ...Array.from({ length: 32 }, (_, i) => i),
    'broken',
    ...Array.from({ length: 50 }, (_, i) => 50 + i),
  ]);
});
