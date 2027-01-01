import {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  EncodedAudioPacketSource,
  EncodedPacket,
  EncodedPacketSink,
  EncodedVideoPacketSource,
  Input,
  MkvOutputFormat,
  Output,
} from 'mediabunny';
import { describe, expect, it } from 'vitest';
import { withIndex } from '../../src/studio/webm-index';

const SECONDS = 120;

/** As a browser records it: a key frame every five seconds, and no index unless it is finished. */
async function record(finished: boolean): Promise<Uint8Array<ArrayBuffer>> {
  const target = new BufferTarget();
  const output = new Output({ format: new MkvOutputFormat({ appendOnly: !finished }), target });
  const video = new EncodedVideoPacketSource('vp8');
  const audio = new EncodedAudioPacketSource('opus');
  output.addVideoTrack(video);
  output.addAudioTrack(audio);
  await output.start();
  const head = new Uint8Array(19);
  head.set(new TextEncoder().encode('OpusHead\x01\x01'));
  for (let i = 0; i < 10 * SECONDS; i++) {
    const picture = new Uint8Array(20_000).fill(i % 251);
    const type = i % 50 === 0 ? 'key' : 'delta';
    await video.add(new EncodedPacket(picture, type, i / 10, 0.1), {
      decoderConfig: { codec: 'vp8', codedWidth: 640, codedHeight: 360 },
    });
    await audio.add(new EncodedPacket(new Uint8Array(80).fill(i % 241), 'key', i / 10, 0.1), {
      decoderConfig: { codec: 'opus', sampleRate: 48000, numberOfChannels: 1, description: head },
    });
  }
  await output.finalize();
  return new Uint8Array(target.buffer!);
}
const live = await record(false);
const fileOf = (...parts: Uint8Array<ArrayBuffer>[]) =>
  new File(parts, 'anna.webm', { type: 'video/webm', lastModified: 1234 });

function open(file: File) {
  // Streams of Node hand over everything at once, so the bytes would say nothing.
  const source = new BlobSource(file, { useStreamReader: false });
  const input = new Input({ source, formats: ALL_FORMATS });
  const reads: [number, number][] = [];
  source.on('read', ({ start, end }) => void reads.push([start, end]));
  const bytesRead = () => reads.reduce((sum, [from, to]) => sum + to - from, 0);
  return { input, bytesRead };
}

async function packetsOf(file: File): Promise<string[]> {
  const found: string[] = [];
  for (const track of await open(file).input.getTracks()) {
    for await (const { type, timestamp, data } of new EncodedPacketSink(track).packets()) {
      found.push(`${track.id} ${type} ${timestamp} ${data.length} ${data[0]}`);
    }
  }
  return found;
}

describe('a recording without an index', () => {
  it('gets one, so that no jump reads everything before it', async () => {
    const jump = async (file: File) => {
      const { input, bytesRead } = open(file);
      const sink = new EncodedPacketSink((await input.getPrimaryVideoTrack())!);
      const packet = await sink.getKeyPacket(0.9 * SECONDS + 1);
      return { time: packet?.timestamp, share: bytesRead() / file.size };
    };
    const before = await jump(fileOf(live));
    expect(before.time).toBe(105);
    expect(before.share).toBeGreaterThan(0.8);
    const after = await jump(await withIndex(fileOf(live)));
    expect(after.time).toBe(105);
    expect(after.share).toBeLessThan(0.3);
  });

  it('keeps every packet, its name and its date', async () => {
    const indexed = await withIndex(fileOf(live));
    expect(await packetsOf(indexed)).toEqual(await packetsOf(fileOf(live)));
    expect(indexed).toMatchObject({ name: 'anna.webm', type: 'video/webm', lastModified: 1234 });
    expect(await open(indexed).input.computeDuration()).toBeCloseTo(SECONDS, 3);
  });

  it('ends where somebody has put a second one behind it', async () => {
    const [one, two] = [await withIndex(fileOf(live)), await withIndex(fileOf(live, live))];
    expect(two.size - one.size).toBe(live.length);
  });

  it('can be damaged', async () => {
    const damaged = live.slice().fill(0, live.length / 2, live.length / 2 + 50000);
    const indexed = await withIndex(fileOf(damaged));
    expect(indexed.size).toBeGreaterThan(damaged.length);
    expect(await packetsOf(indexed)).toEqual(await packetsOf(fileOf(damaged)));
  });
});

it('leaves all other files alone', async () => {
  const text = new Uint8Array(new TextEncoder().encode('No video. '.repeat(100)));
  const finished = await record(true);
  const again = await (await withIndex(fileOf(live))).bytes();
  for (const bytes of [finished, again, text, new Uint8Array(), live.slice(0, 40)]) {
    const file = fileOf(bytes);
    expect(await withIndex(file)).toBe(file);
  }
});
