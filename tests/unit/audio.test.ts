import { describe, expect, it } from 'vitest';
import { BLOCK, SAMPLE_RATE } from '../../src/audio/format';
import { Limiter } from '../../src/audio/limiter';
import { Mixer } from '../../src/audio/mixer';
import { PcmQueue } from '../../src/audio/pcm-queue';
import { Resampler } from '../../src/audio/resampler';
import { VoiceChain } from '../../src/voice/chain';
import { NATURAL } from '../../src/voice/settings';
import { db, fakeEngine, noise, peak, rms, sine, steepest, toneLevel } from './signals';

function resample(x: Float32Array, from: number, chunk: number): Float32Array {
  const resampler = new Resampler(from, SAMPLE_RATE);
  const parts: Float32Array[] = [];
  for (let i = 0; i < x.length; i += chunk) parts.push(resampler.process(x.slice(i, i + chunk)));
  parts.push(resampler.flush());
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

describe('Resampler', () => {
  it.each([8000, 16000, 22050, 32000, 44100, 88200, 96000])(
    'turns %i Hz into 48 kHz with the same tone, level and length',
    (from) => {
      const x = sine(1000, from * 0.5, 0.5, from);
      const y = resample(x, from, 1000);
      expect(y.length).toBe(24000);
      const expected = sine(1000, 24000);
      let error = 0;
      for (let i = 500; i < 23500; i++) error = Math.max(error, Math.abs(y[i]! - expected[i]!));
      expect(error).toBeLessThan(0.0005);
    },
  );

  it('gives the same samples however the input is cut', () => {
    const x = noise(20000);
    const whole = resample(x, 44100, 20000);
    for (const chunk of [1, 37, 1024]) expect(resample(x, 44100, chunk)).toEqual(whole);
  });

  it('removes what 48 kHz cannot carry instead of folding it back', () => {
    const y = resample(sine(30000, 48000, 0.5, 96000), 96000, 4096);
    expect(db(rms(y, 1000, 23000) / 0.5)).toBeLessThan(-80);
  });

  it('does not drift: a click after three minutes sits where it belongs', () => {
    const resampler = new Resampler(44100, SAMPLE_RATE);
    let written = 0;
    for (let second = 0; second < 180; second++) {
      written += resampler.process(new Float32Array(44100)).length;
    }
    const click = new Float32Array(44100);
    click[441] = 1;
    const y = resampler.process(click);
    expect(written + y.indexOf(Math.max(...y))).toBe(180 * SAMPLE_RATE + 480);
  }, 20_000);

  it('hands 48 kHz through untouched', () => {
    const x = noise(5000);
    expect(resample(x, SAMPLE_RATE, 777)).toEqual(x);
  });
});

describe('Limiter', () => {
  function limit(l: Float32Array, r = l): [Float32Array, Float32Array] {
    const limiter = new Limiter();
    const left = l.slice();
    const right = r.slice();
    for (let i = 0; i < left.length; i += BLOCK) {
      limiter.process(left.subarray(i, i + BLOCK), right.subarray(i, i + BLOCK));
    }
    return [left, right];
  }

  it('passes everything below full scale bit for bit, only later', () => {
    const x = noise(20000, 0.99);
    const [left] = limit(x);
    expect(left.slice(Limiter.LATENCY)).toEqual(x.slice(0, -Limiter.LATENCY));
  });

  it.each([1.01, 1.5, 4, 40])('never lets %f times full scale through', (level) => {
    const [left, right] = limit(noise(30000, level), noise(30000, level, 7));
    expect(peak(left)).toBeLessThanOrEqual(1);
    expect(peak(right)).toBeLessThanOrEqual(1);
    expect(rms(left, 5000)).toBeGreaterThan(0.3);
  });

  it('is exactly transparent again after a peak', () => {
    const x = noise(120000, 0.5);
    x[10000] = 3;
    const [left] = limit(x);
    expect(peak(left)).toBeLessThanOrEqual(1);
    const from = 100000;
    expect(left.slice(from)).toEqual(x.slice(from - Limiter.LATENCY, -Limiter.LATENCY));
  });

  it('turns both sides down together, so the picture does not wander', () => {
    const [left, right] = limit(sine(200, 24000, 2), sine(200, 24000, 0.5));
    for (let i = 6000; i < 20000; i += 97) {
      if (Math.abs(left[i]!) > 0.01) expect(right[i]! / left[i]!).toBeCloseTo(0.25, 5);
    }
  });
});

describe('PcmQueue', () => {
  it('has no gap where sound comes twice and the second time comes late', () => {
    const queue = new PcmQueue();
    const chunk = (from: number, to: number) => {
      const sound = Float32Array.from({ length: to - from }, (_, i) => from + i + 1);
      return { start: from, left: sound, right: sound };
    };
    const heard: number[] = [];
    const out = new Float32Array(10);
    for (const [from, to] of [
      [0, 100],
      [100, 200],
      [50, 150],
    ] as const)
      queue.push(chunk(from, to));
    for (let at = 0; at < 300; at += 10) {
      if (at === 190) queue.push(chunk(150, 300));
      queue.read(at, out, new Float32Array(10));
      heard.push(...out);
    }
    expect(heard).toEqual(Array.from({ length: 300 }, (_, i) => i + 1));
  });

  const ones = (n: number, v = 1) => new Float32Array(n).fill(v);

  it('is silent before the start, in holes and after the end', () => {
    const queue = new PcmQueue();
    queue.push({ start: 10, left: ones(10), right: ones(10, 2) });
    queue.push({ start: 30, left: ones(10, 3), right: ones(10, 4) });
    queue.finish();
    const left = new Float32Array(60);
    const right = new Float32Array(60);
    queue.read(-10, left, right);
    const at = (x: Float32Array, frame: number) => x[frame + 10]!;
    expect([-10, 9, 10, 19, 20, 29, 30, 39, 40].map((f) => at(left, f))).toEqual([
      0, 0, 1, 1, 0, 0, 3, 3, 0,
    ]);
    expect(at(right, 10)).toBe(2);
    expect(at(right, 30)).toBe(4);
  });

  it('knows how far it is filled', () => {
    const queue = new PcmQueue();
    expect(queue.has(0)).toBe(true);
    expect(queue.has(1)).toBe(false);
    queue.push({ start: 0, left: ones(100), right: ones(100) });
    expect(queue.has(100)).toBe(true);
    expect(queue.has(101)).toBe(false);
    queue.finish();
    expect(queue.has(1e9)).toBe(true);
    queue.restart(500);
    expect(queue.has(501)).toBe(false);
  });
});

describe('Mixer', () => {
  const natural = { voice: { ...NATURAL }, audible: true };

  function mixer(files: Float32Array[], offsets: number[] = [], from = 0) {
    const m = new Mixer(files.map(() => new VoiceChain(fakeEngine(777))));
    m.seek(from, offsets).forEach((start, i) => {
      const rest = files[i]!.slice(start);
      m.queue(i).push({ start, left: rest, right: rest });
      m.queue(i).finish();
    });
    return m;
  }

  it('is silent and goes on when nobody is there', () => {
    expect(play(mixer([]), 1000)).toEqual(new Float32Array(1000));
  });

  function play(m: Mixer, frames: number): Float32Array {
    const out: number[] = [];
    const left = new Float32Array(BLOCK);
    const right = new Float32Array(BLOCK);
    for (let calls = 0; out.length < frames && calls < 100000; calls++) {
      if (m.process(left, right)) out.push(...left);
    }
    return Float32Array.from(out.slice(0, frames));
  }

  it('returns a single natural voice bit for bit, with no delay', () => {
    const x = noise(20000);
    expect(play(mixer([x]), 19200)).toEqual(x.slice(0, 19200));
  });

  it('puts every speaker on the exact sample of the timeline', () => {
    const click = (at: number) => {
      const x = new Float32Array(20000);
      x[at] = 0.25;
      return x;
    };
    const m = mixer([click(5000), click(1000), click(9000)], [0, 3500, -2000]);
    const y = play(m, 12800);
    const hits = [...y.entries()].filter(([, v]) => v !== 0);
    expect(hits).toEqual([
      [4500, 0.25],
      [5000, 0.25],
      [7000, 0.25],
    ]);
  });

  it('sounds the same after a jump as when played through', () => {
    const files = [noise(60000, 0.3), noise(60000, 0.3, 5)];
    const offsets = [1234, -321];
    const whole = play(mixer(files, offsets), 50000);
    for (const from of [128, 5000, 33333]) {
      const part = play(mixer(files, offsets, from), 10000);
      expect(part).toEqual(whole.slice(from, from + 10000));
    }
  });

  it('waits for all speakers together when one has no data yet', () => {
    const m = mixer([noise(20000), noise(20000, 0.5, 3)]);
    const late = m.queue(1);
    late.restart(0);
    const left = new Float32Array(BLOCK).fill(9);
    const right = new Float32Array(BLOCK).fill(9);
    for (let i = 0; i < 50; i++) expect(m.process(left, right)).toBe(false);
    expect(m.hungry()).toBe(1);
    expect(m.position).toBe(0);
    expect(peak(left)).toBe(0);
    const sound = noise(20000, 0.5, 3);
    late.push({ start: 0, left: sound, right: sound });
    expect(play(m, 1280)).toEqual(play(mixer([noise(20000), noise(20000, 0.5, 3)]), 1280));
  });

  it('mutes without a click and still meters the muted voice', () => {
    const m = mixer([sine(200, 48000)]);
    play(m, 9600);
    m.takePeaks();
    m.set(0, { ...natural, audible: false });
    const y = play(m, 9600);
    expect(peak(y.slice(1200))).toBe(0);
    expect(steepest(y)).toBeLessThan(0.02);
    const peaks = m.takePeaks();
    expect(peaks.channels[0]).toBeGreaterThan(0.45);
  });

  it('keeps the sum of four loud speakers inside full scale', () => {
    const files = [220, 330, 440, 550].map((hz) => sine(hz, 48000, 0.8));
    const y = play(mixer(files), 38400);
    expect(peak(y)).toBeLessThanOrEqual(1);
    expect(toneLevel(y, 330, 9600, 38400)).toBeGreaterThan(0.2);
  });
});
