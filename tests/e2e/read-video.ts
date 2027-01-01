import type { BrowserContext } from '@playwright/test';
import type { Box } from '../../src/export/still';
import { openFixture } from './fixture-page';

/** What is in a video file, as a player finds it. */
export interface VideoFile {
  format: string;
  codecs: string[];
  size: number[];
  /** Seconds at which the pictures start, and those from which a player can go on. */
  times: number[];
  keys: number[];
  /** The left channel at 48 kHz, from 0 s on. */
  sound: Float32Array;
  /** The mean red, green and blue of every box, for every picture. */
  looks: number[][][];
}

/** Decode a file again. `boxes` are the places that are looked at. */
export async function readVideo(
  context: BrowserContext,
  file: Buffer,
  boxes: Box[] = [],
): Promise<VideoFile> {
  const page = await openFixture(context, file);
  const found = await page.evaluate(async (boxes) => {
    const url = '/__fixture/mediabunny.js';
    const mb = (await import(url)) as typeof import('mediabunny');
    const blob = await (await fetch('/__fixture/a.video')).blob();
    const input = new mb.Input({ formats: mb.ALL_FORMATS, source: new mb.BlobSource(blob) });
    const video = (await input.getPrimaryVideoTrack())!;
    const audio = (await input.getPrimaryAudioTrack())!;
    const [width, height] = [await video.getDisplayWidth(), await video.getDisplayHeight()];

    const keys: number[] = [];
    for await (const packet of new mb.EncodedPacketSink(video).packets()) {
      if (packet.type === 'key') keys.push(packet.timestamp);
    }
    const c = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!;
    const times: number[] = [];
    const looks: number[][][] = [];
    for await (const picture of new mb.VideoSampleSink(video).samples()) {
      times.push(picture.timestamp);
      picture.draw(c, 0, 0, width, height);
      picture.close();
      looks.push(
        boxes.map((box) => {
          const { data } = c.getImageData(box.x, box.y, box.width, box.height);
          const sum = [0, 0, 0];
          data.forEach((v, i) => i % 4 < 3 && (sum[i % 4]! += v));
          return sum.map((v) => (4 * v) / data.length);
        }),
      );
    }

    const parts: { at: number; data: Float32Array }[] = [];
    for await (const sample of new mb.AudioSampleSink(audio).samples()) {
      const data = new Float32Array(sample.numberOfFrames);
      sample.copyTo(data, { planeIndex: 0, format: 'f32-planar' });
      parts.push({ at: Math.round(sample.timestamp * 48_000), data });
      sample.close();
    }
    const sound = new Float32Array(Math.max(...parts.map(({ at, data }) => at + data.length)));
    for (const { at, data } of parts) {
      for (let i = Math.max(0, -at); i < data.length; i++) sound[at + i] = data[i]!;
    }
    const bytes = new Uint8Array(sound.buffer);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return {
      format: (await input.getFormat()).name,
      codecs: [(await video.getCodec())!, (await audio.getCodec())!],
      size: [width, height],
      times,
      keys,
      looks,
      sound: btoa(binary),
    };
  }, boxes);
  await page.close();
  const bytes = Uint8Array.from(Buffer.from(found.sound, 'base64'));
  return { ...found, sound: new Float32Array(bytes.buffer) };
}
