import {
  AudioSample,
  AudioSampleSource,
  BufferTarget,
  EncodedAudioPacketSource,
  EncodedPacket,
  MkvOutputFormat,
  Mp4OutputFormat,
  Output,
} from 'mediabunny';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeAudio, openAudio } from '../../src/audio/decode';

const SECOND = 48000;
/** Frames per packet: 20 ms. */
const SIZE = 960;
const BROKEN = 0xffff;

let decoders = 0;

/** Counts on from the first packet, whatever the others say, like the decoder of Chromium. */
class Decoder {
  static isConfigSupported = async ({ codec }: { codec: string }) => ({
    supported: codec !== 'ac-3',
  });
  state = 'unconfigured';
  private needsKey = true;
  decodeQueueSize = 0;
  ondequeue = () => {};
  private toSkip = 0;
  private work: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly init: { output: (data: object) => void; error: (e: Error) => void },
  ) {
    decoders++;
  }

  configure({ codec, description }: { codec: string; description: Uint8Array }) {
    this.state = 'configured';
    this.toSkip = codec === 'opus' ? description[10]! + 256 * description[11]! : SIZE;
  }

  decode({ type, data }: { type: string; data: Uint8Array }) {
    if (this.state !== 'configured') throw new DOMException('', 'InvalidStateError');
    if (this.needsKey && type !== 'key') throw new DOMException('', 'DataError');
    this.needsKey = false;
    this.decodeQueueSize++;
    this.work = this.work.then(() => {
      if (this.state !== 'configured') return;
      this.decodeQueueSize--;
      this.ondequeue();
      const number = 256 * data[1]! + data[2]!;
      if (number === BROKEN) {
        this.state = 'closed';
        this.init.error(new DOMException('Decoding error.', 'EncodingError'));
        return;
      }
      const skipped = Math.min(SIZE, this.toSkip);
      this.toSkip -= skipped;
      if (skipped === SIZE) return;
      // Every packet sounds like its own number.
      this.init.output({
        data: new Float32Array(SIZE - skipped).fill((number + 1) / 4096),
        format: 'f32-planar',
        numberOfChannels: 1,
        sampleRate: SECOND,
        timestamp: 0,
      });
    });
  }

  flush() {
    return this.work.then(() => {
      if (this.state === 'closed') throw new DOMException('', 'EncodingError');
    });
  }

  close() {
    this.state = 'closed';
  }
}

vi.stubGlobal('AudioDecoder', Decoder);
vi.stubGlobal(
  'EncodedAudioChunk',
  class {
    type: string;
    data: Uint8Array;
    constructor(init: { type: string; data: Uint8Array }) {
      this.type = init.type;
      this.data = init.data.slice();
    }
  },
);

beforeEach(() => {
  decoders = 0;
});

interface Recording {
  codec?: 'opus' | 'vorbis';
  seconds?: number;
  preSkip?: number;
  /** Seconds in which packets were lost. */
  hole?: [number, number];
  damaged?: (packet: number) => boolean;
  /** A decoder can start at every so manieth packet only. */
  keys?: number;
  /** Bytes per packet. */
  weight?: number;
  format?: MkvOutputFormat | Mp4OutputFormat;
}

async function record({ codec = 'opus', ...rest }: Recording): Promise<Blob> {
  const { seconds = 6, preSkip = 312, hole = [0, 0], damaged = () => false } = rest;
  const { keys = 1, weight = 3 } = rest;
  const target = new BufferTarget();
  const output = new Output({ format: rest.format ?? new MkvOutputFormat(), target });
  const source = new EncodedAudioPacketSource(codec);
  output.addAudioTrack(source);
  await output.start();
  const opusHead = new Uint8Array(19);
  opusHead.set(new TextEncoder().encode('OpusHead'));
  opusHead.set([1, 1, preSkip % 256, Math.floor(preSkip / 256), 0x80, 0xbb], 8);
  const decoderConfig = {
    codec,
    sampleRate: SECOND,
    numberOfChannels: 1,
    description: codec === 'opus' ? opusHead : new Uint8Array(30),
  };
  for (let i = 0; i < (seconds * SECOND) / SIZE; i++) {
    const t = (i * SIZE - (codec === 'opus' ? preSkip : 0)) / SECOND;
    if (t >= hole[0] && t < hole[1]) continue;
    const number = damaged(i) ? BROKEN : i;
    const data = new Uint8Array(weight);
    data.set([0xf8, number >> 8, number % 256]);
    const type = i % keys === 0 ? 'key' : 'delta';
    await source.add(new EncodedPacket(data, type, t, SIZE / SECOND), { decoderConfig });
  }
  await output.finalize();
  return new Blob([target.buffer!]);
}

/** What is heard from a frame on: the number of the packet every 10 ms, or -1 in silence. */
async function hear(file: Blob, from = 0): Promise<Map<number, number>> {
  const heard = new Map<number, number>();
  const track = (await openAudio(file))!;
  for await (const { start, left } of decodeAudio(track, from)) {
    for (let at = Math.ceil(start / 480) * 480; at < start + left.length; at += 480) {
      heard.set(at / SECOND, Math.round(left[at - start]! * 4096) - 1);
    }
  }
  return heard;
}

/** The packet that was recorded at a moment. Times in the file are whole milliseconds. */
const recorded = (t: number, preSkip = 312) => Math.floor((t * SECOND + preSkip) / SIZE);

it('puts sound where its packets say, across a hole', async () => {
  const heard = await hear(await record({ hole: [2, 3] }));
  for (const t of [0, 0.5, 1.9, 3.05, 3.5, 5.9]) expect(heard.get(t), `${t} s`).toBe(recorded(t));
  expect(heard.has(2.5)).toBe(false);
});

it('puts sound in its place after a jump to the far side of a hole', async () => {
  const heard = await hear(await record({ hole: [2, 3] }), 3.1 * SECOND);
  for (const t of [3.1, 3.5, 5.9]) expect(heard.get(t), `${t} s`).toBe(recorded(t));
});

it('knows what decoders keep to themselves at the start', async () => {
  const late = await hear(await record({ preSkip: 3840 }));
  for (const t of [0, 0.5, 5.5]) expect(late.get(t), `${t} s`).toBe(recorded(t, 3840));
  const vorbis = await hear(await record({ codec: 'vorbis' }));
  for (const t of [0.03, 0.5, 5.5]) expect(vorbis.get(t), `${t} s`).toBe(recorded(t, 0));
});

it('leaves out a damaged packet and nothing else', async () => {
  const heard = await hear(await record({ damaged: (i) => i === 100 }));
  for (const t of [1.9, 1.98, 2.02, 2.1, 5.9]) expect(heard.get(t), `${t} s`).toBe(recorded(t));
  expect(heard.has(2)).toBe(false);
});

it.each([
  [2, 100],
  [16, 100],
  [260, 100],
  // What follows is shorter than the damage.
  [128, 522],
])('loses only %i damaged packets from number %i on', async (count, first) => {
  const damaged = (i: number) => i >= first && i < first + count;
  const heard = await hear(await record({ seconds: 15, damaged }));
  const back = [...heard.keys()].find((t) => t > first / 50)!;
  expect(back).toBeCloseTo((first + count) / 50, 1);
  for (const t of [back, 14.9]) expect(heard.get(t), `${t} s`).toBe(recorded(t));
  expect(decoders).toBeLessThan(30);
});

it('finds good sound between two damaged stretches', async () => {
  const damaged = (i: number) => i >= 100 && i < 700 && !(i >= 400 && i < 500);
  const heard = await hear(await record({ seconds: 15, damaged }));
  for (const t of [1.9, 8.1, 9.9, 14.1]) expect(heard.get(t), `${t} s`).toBe(recorded(t));
});

it('starts again only where a decoder can', async () => {
  const format = new Mp4OutputFormat({ fastStart: 'fragmented' });
  const file = await record({ format, keys: 10, damaged: (i) => i === 103 });
  const heard = await hear(file);
  for (const t of [1.9, 2.3, 5.9]) expect(heard.get(t), `${t} s`).toBe(recorded(t));
});

it('soon gives up on sound that is damaged from end to end', async () => {
  const heard = await hear(await record({ seconds: 60, damaged: () => true }));
  expect(heard.size).toBe(0);
  expect(decoders).toBeLessThan(40);
});

describe('where the reader of the file gives up', () => {
  /** Write `damage` into one of the parts of a file with this name. Every part lasts a second. */
  const hurt = async (
    file: Blob,
    part: number,
    name: number[],
    offset: number,
    damage: number[],
  ) => {
    const bytes = await file.bytes();
    let at = -1;
    for (let n = 0; n <= part; n++) {
      do at++;
      while (at < bytes.length && !name.every((byte, i) => byte === bytes[at + i]));
    }
    expect(at).toBeLessThan(bytes.length);
    bytes.set(damage, at + offset);
    return new Blob([bytes]);
  };
  const inFragments = async (part: number) =>
    hurt(
      await record({ seconds: 9, format: new Mp4OutputFormat({ fastStart: 'fragmented' }) }),
      part,
      [0x6d, 0x6f, 0x6f, 0x66],
      -4,
      Array(64).fill(0),
    );
  /** Its time claims to have 15 bytes. */
  const inClusters = async (part: number) =>
    hurt(await record({ seconds: 9 }), part, [0x1f, 0x43, 0xb6, 0x75], 10, [0xe7, 0x8f]);

  it.each([
    ['ends', 0, inFragments],
    ['ends', 3, inFragments],
    ['throws', 0, inClusters],
    ['throws', 3, inClusters],
  ])('goes on behind the place where it %s in second %i', async (_, second, make) => {
    const file = await make(second);
    const all = await hear(file);
    const jumped = await hear(file, (second + 0.5) * SECOND);
    // The next half second may be lost, too.
    for (let t = 0.6; t < 9; t++) {
      const wanted = Math.floor(t) === second ? undefined : recorded(t);
      expect(all.get(t), `${t} s`).toBe(wanted);
      if (t > second) expect(jumped.get(t), `${t} s after a jump`).toBe(wanted);
    }
  });
});

it('finds the sound that can be decoded behind one that cannot', async () => {
  const target = new BufferTarget();
  const output = new Output({ format: new MkvOutputFormat(), target });
  const sources = (['ac3', 'vorbis'] as const).map((codec) => {
    const source = new EncodedAudioPacketSource(codec);
    output.addAudioTrack(source);
    const decoderConfig = {
      codec: codec === 'ac3' ? 'ac-3' : codec,
      sampleRate: SECOND,
      numberOfChannels: 1,
      description: new Uint8Array(30),
    };
    return (i: number) =>
      source.add(new EncodedPacket(new Uint8Array(3).fill(i), 'key', i / 50, 1 / 50), {
        decoderConfig,
      });
  });
  await output.start();
  for (let i = 0; i < 50; i++) for (const add of sources) await add(i);
  await output.finalize();
  const track = await openAudio(new Blob([target.buffer!]));
  expect(await track?.getCodec()).toBe('vorbis');
});

it('takes broken samples out of a recording in floats', async () => {
  const target = new BufferTarget();
  const output = new Output({ format: new MkvOutputFormat(), target });
  const source = new AudioSampleSource({ codec: 'pcm-f32' });
  output.addAudioTrack(source);
  await output.start();
  const data = new Float32Array(SECOND).fill(0.25);
  data.set([Number.NaN, Number.POSITIVE_INFINITY, 1e30, Number.NEGATIVE_INFINITY], 9000);
  const sample = new AudioSample({
    data,
    format: 'f32',
    numberOfChannels: 1,
    sampleRate: SECOND,
    timestamp: 0,
  });
  await source.add(sample);
  sample.close();
  await output.finalize();
  const heard: number[] = [];
  const file = new Blob([target.buffer!]);
  for await (const { left } of decodeAudio((await openAudio(file))!)) heard.push(...left);
  const expected = Array.from(data, (v, i) => (i >= 9000 && i < 9004 ? 0 : v));
  expect(heard).toEqual(expected);
});

it.each([3, 4, 6])('hears a voice that is on the last of %i channels', async (channels) => {
  const target = new BufferTarget();
  const output = new Output({ format: new MkvOutputFormat(), target });
  const source = new AudioSampleSource({ codec: 'pcm-s16' });
  output.addAudioTrack(source);
  await output.start();
  const data = new Float32Array(SECOND * channels);
  for (let i = channels - 1; i < data.length; i += channels) data[i] = 0.5;
  const sample = new AudioSample({
    data,
    format: 'f32',
    numberOfChannels: channels,
    sampleRate: SECOND,
    timestamp: 0,
  });
  await source.add(sample);
  sample.close();
  await output.finalize();
  for await (const { left, right } of decodeAudio((await openAudio(new Blob([target.buffer!])))!)) {
    expect(Math.min(...left, ...right)).toBeGreaterThan(0.3);
  }
});

it('reports a file that cannot be read any more', async () => {
  // Larger than what is kept in memory once it has been read.
  const file = await record({ weight: 1e5 });
  const slice = file.slice.bind(file);
  let gone = false;
  file.slice = (from = 0) => {
    const part = slice(from);
    part.stream = () =>
      new ReadableStream({
        async pull(controller) {
          if (gone) throw new DOMException('The file has changed.', 'NotReadableError');
          controller.enqueue(await slice(from, from + 65536).bytes());
          from += 65536;
        },
      });
    return part;
  };
  const track = (await openAudio(file))!;
  gone = true;
  const read = async () => {
    for await (const _ of decodeAudio(track, 5 * SECOND));
  };
  await expect(read()).rejects.toThrow('The file has changed.');
});
