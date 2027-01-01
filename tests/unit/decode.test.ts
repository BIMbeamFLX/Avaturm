import {
  AudioSample,
  AudioSampleSource,
  BufferTarget,
  EncodedAudioPacketSource,
  EncodedPacket,
  MkvOutputFormat,
  Output,
} from 'mediabunny';
import { beforeEach, expect, it, vi } from 'vitest';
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

  decode({ data }: { data: Uint8Array }) {
    if (this.state !== 'configured') throw new DOMException('', 'InvalidStateError');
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
    data: Uint8Array;
    constructor(init: { data: Uint8Array }) {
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
  /** Bytes per packet. */
  weight?: number;
}

async function record({ codec = 'opus', ...rest }: Recording): Promise<Blob> {
  const { seconds = 6, preSkip = 312, hole = [0, 0], damaged = () => false, weight = 3 } = rest;
  const target = new BufferTarget();
  const output = new Output({ format: new MkvOutputFormat(), target });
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
    await source.add(new EncodedPacket(data, 'key', t, SIZE / SECOND), { decoderConfig });
  }
  await output.finalize();
  return new Blob([target.buffer!]);
}

/** What is heard from a frame on: the number of the packet every 10 ms, or -1 in silence. */
async function hear(
  file: Blob,
  from = 0,
  onloss?: (seconds: number) => void,
): Promise<Map<number, number>> {
  const heard = new Map<number, number>();
  const track = (await openAudio(file))!;
  for await (const { start, left } of decodeAudio(track, from, onloss)) {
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
])(
  'loses only %i damaged packets from number %i on, and says how much that is',
  async (count, first) => {
    let lost = 0;
    const damaged = (i: number) => i >= first && i < first + count;
    const heard = await hear(await record({ seconds: 15, damaged }), 0, (seconds) => {
      lost += seconds;
    });
    const back = [...heard.keys()].find((t) => t > first / 50)!;
    expect(back).toBeCloseTo((first + count) / 50, 1);
    for (const t of [back, 14.9]) expect(heard.get(t), `${t} s`).toBe(recorded(t));
    expect(lost).toBeCloseTo(count / 50, 1);
    expect(decoders).toBeLessThan(20);
  },
);

it('soon gives up on sound that is damaged from end to end', async () => {
  let lost = 0;
  const file = await record({ seconds: 60, damaged: () => true });
  const heard = await hear(file, 0, (seconds) => {
    lost += seconds;
  });
  expect(heard.size).toBe(0);
  expect(decoders).toBeLessThan(30);
  expect(lost).toBeCloseTo(60, 1);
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
