import { describe, expect, it } from 'vitest';
import { SAMPLE_RATE } from '../../src/audio/format';
import { type DecodedBlock, type PcmChunk, placeOnTimeline } from '../../src/audio/timeline';
import { noise, sine, steepest } from './signals';

const FRAMES = 960;

async function* cut(
  x: Float32Array,
  stamp: (frame: number) => number,
  right = x,
  sampleRate = SAMPLE_RATE,
): AsyncGenerator<DecodedBlock> {
  for (let i = 0; i < x.length; i += FRAMES) {
    const left = x.slice(i, i + FRAMES);
    yield {
      timestamp: stamp(i),
      sampleRate,
      left,
      right: right === x ? left : right.slice(i, i + FRAMES),
    };
  }
}

async function collect(chunks: AsyncIterable<PcmChunk>): Promise<PcmChunk[]> {
  const all: PcmChunk[] = [];
  for await (const chunk of chunks) all.push(chunk);
  return all;
}

const end = (c: PcmChunk) => c.start + c.left.length;

function join(chunks: PcmChunk[], side: 'left' | 'right' = 'left'): Float32Array {
  const out = new Float32Array(Math.max(...chunks.map(end)));
  for (const c of chunks) out.set(c[side], c.start);
  return out;
}

describe('placeOnTimeline', () => {
  it('returns exact recordings bit for bit, both sides', async () => {
    const left = noise(48000);
    const right = noise(48000, 0.5, 9);
    const chunks = await collect(placeOnTimeline(cut(left, (i) => i / SAMPLE_RATE, right)));
    expect(join(chunks)).toEqual(left);
    expect(join(chunks, 'right')).toEqual(right);
  });

  it('shares one array for mono', async () => {
    const chunks = await collect(placeOnTimeline(cut(noise(9600), (i) => i / SAMPLE_RATE)));
    expect(chunks.every((c) => c.left === c.right)).toBe(true);
  });

  it('is not disturbed by timestamps rounded to milliseconds', async () => {
    const x = noise(480000);
    const rounded = (i: number) => Math.round((i / SAMPLE_RATE) * 1000 + 0.4) / 1000;
    const chunks = await collect(placeOnTimeline(cut(x, rounded)));
    expect(join(chunks)).toEqual(x);
  });

  it('starts late sound late and drops the run-up of the encoder', async () => {
    const x = noise(4800);
    const late = await collect(placeOnTimeline(cut(x, (i) => 0.5 + i / SAMPLE_RATE)));
    expect(late[0]!.start).toBe(24000);
    const early = await collect(placeOnTimeline(cut(x, (i) => (i - 1024) / SAMPLE_RATE)));
    expect(early[0]!.start).toBe(0);
    expect(join(early)).toEqual(x.slice(1024));
  });

  it('leaves a hole where the recording has one', async () => {
    const x = noise(9600);
    const holed = (i: number) => (i < 4800 ? i : i + 48000) / SAMPLE_RATE;
    const chunks = await collect(placeOnTimeline(cut(x, holed)));
    const y = join(chunks);
    expect(y.length).toBe(57600);
    expect(y.slice(0, 4800)).toEqual(x.slice(0, 4800));
    expect(y.slice(52800)).toEqual(x.slice(4800));
  });

  it('tells a lost packet from a late timestamp', async () => {
    const x = noise(96000);
    const ms = (i: number) => Math.round((i / SAMPLE_RATE) * 1000) / 1000;
    const lost = (i: number) => ms(i < 48000 ? i : i + FRAMES);
    const y = join(await collect(placeOnTimeline(cut(x, lost))));
    expect(y.slice(0, 48000)).toEqual(x.slice(0, 48000));
    expect(y.slice(48000 + FRAMES)).toEqual(x.slice(48000));
    const late = (i: number) => ms(i) + (i === 48000 ? 0.06 : 0);
    expect(join(await collect(placeOnTimeline(cut(x, late))))).toEqual(x);
  });

  it('makes no holes out of restless timestamps', async () => {
    const jitter = noise(1000, 0.015, 3);
    const stamp = (i: number) => i / SAMPLE_RATE + jitter[i / FRAMES]!;
    const chunks = await collect(placeOnTimeline(cut(noise(1000 * FRAMES), stamp)));
    for (let i = 1; i < chunks.length; i++) expect(chunks[i]!.start).toBe(end(chunks[i - 1]!));
  });

  it('corrects a voice that is on one side only without clicks', async () => {
    const x = sine(200, 20 * SAMPLE_RATE, 0.4);
    const stamp = (i: number) => (i / SAMPLE_RATE) * 1.001;
    const chunks = await collect(placeOnTimeline(cut(new Float32Array(x.length), stamp, x)));
    expect(end(chunks.at(-1)!)).toBeGreaterThan(x.length + 600);
    expect(steepest(join(chunks, 'right'))).toBeLessThan(1.5 * steepest(x));
  });

  it.each([500, -500])('follows a sound card that is off by %i ppm', async (ppm) => {
    // A minute of a tone with jittering timestamps. Without correction: 30 ms off at the end.
    const x = sine(200, 60 * SAMPLE_RATE, 0.4);
    const jitter = noise(x.length / FRAMES, 0.002, 3);
    const stamp = (i: number) => (i / SAMPLE_RATE) * (1 + ppm / 1e6) + jitter[i / FRAMES]!;
    const chunks = await collect(placeOnTimeline(cut(x, stamp)));
    const total = end(chunks.at(-1)!);
    const wanted = x.length * (1 + ppm / 1e6);
    expect(Math.abs(total - wanted) / SAMPLE_RATE).toBeLessThan(0.008);
    // Without holes and without clicks.
    for (let i = 1; i < chunks.length; i++) expect(chunks[i]!.start).toBe(end(chunks[i - 1]!));
    expect(steepest(join(chunks), 1)).toBeLessThan(1.5 * steepest(x));
  });

  it('keeps other sample rates in place', async () => {
    const x = sine(500, 44100, 0.5, 44100);
    const chunks = await collect(placeOnTimeline(cut(x, (i) => 1 + i / 44100, x, 44100)));
    expect(chunks[0]!.start).toBe(48000);
    expect(end(chunks.at(-1)!)).toBe(96000);
    const y = join(chunks).slice(48000);
    const expected = sine(500, 48000);
    for (let i = 2000; i < 46000; i += 101) expect(y[i]).toBeCloseTo(expected[i]!, 3);
  });
});
