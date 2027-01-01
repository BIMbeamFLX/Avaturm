import type { InputVideoTrack } from 'mediabunny';
import { expect, it, vi } from 'vitest';
import { openPictures } from '../../src/file/pictures';

const opened = vi.hoisted((): unknown[] => []);
vi.mock('mediabunny', () => ({
  VideoSampleSink: class {
    constructor(_: InputVideoTrack, options: unknown) {
      opened.push(options);
    }
  },
}));
vi.stubGlobal('VideoDecoder', {
  isConfigSupported: async ({ codec, hardwareAcceleration }: VideoDecoderConfig) => ({
    supported: codec !== 'hvc1' || hardwareAcceleration !== 'prefer-software',
  }),
});

it('uses the graphics card only where nothing else can decode', async () => {
  for (const codec of ['avc1', 'hvc1']) {
    await openPictures({ getDecoderConfig: async () => ({ codec }) } as InputVideoTrack);
  }
  expect(opened).toEqual([{ hardwareAcceleration: 'prefer-software' }, {}]);
});
