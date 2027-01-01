import { SAMPLE_RATE } from '../../src/audio/format';
import type { PitchEngine } from '../../src/voice/chain';

/** Stands in for the pitch engine: a delay, which may also change the level to be seen. */
export function fakeEngine(latency: number, level = 1): PitchEngine {
  const buffer = new Float32Array(latency);
  let at = 0;
  return {
    latency,
    warmup: 1000,
    set() {},
    reset: () => void buffer.fill(0),
    process(input, output) {
      for (let i = 0; i < input.length; i++) {
        output[i] = level * buffer[at]!;
        buffer[at] = input[i]!;
        at = (at + 1) % latency;
      }
    },
  };
}

export function sine(hz: number, frames: number, level = 0.5, rate = SAMPLE_RATE): Float32Array {
  return Float32Array.from(
    { length: frames },
    (_, i) => level * Math.sin((2 * Math.PI * hz * i) / rate),
  );
}

/** Repeatable noise in -level..level. */
export function noise(frames: number, level = 0.5, seed = 1): Float32Array {
  let s = seed;
  return Float32Array.from({ length: frames }, () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return level * (s / 2 ** 31 - 1);
  });
}

/** A vowel: pulses at the melody's pitch through three resonances. */
export function vowel(hz: number, frames: number, formants = [700, 1200, 2600]): Float32Array {
  const out = new Float32Array(frames);
  let phase = 0;
  const pulse = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    phase += hz / SAMPLE_RATE;
    if (phase >= 1) {
      phase -= 1;
      pulse[i] = 1;
    }
  }
  for (const f of formants) {
    const r = Math.exp((-Math.PI * 90) / SAMPLE_RATE);
    const a1 = -2 * r * Math.cos((2 * Math.PI * f) / SAMPLE_RATE);
    let y1 = 0;
    let y2 = 0;
    for (let i = 0; i < frames; i++) {
      const y = pulse[i]! - a1 * y1 - r * r * y2;
      y2 = y1;
      y1 = y;
      out[i] = out[i]! + 0.02 * y;
    }
  }
  return out;
}

export function rms(x: ArrayLike<number>, from = 0, to = x.length): number {
  let sum = 0;
  for (let i = from; i < to; i++) sum += x[i]! ** 2;
  return Math.sqrt(sum / Math.max(1, to - from));
}

export const db = (ratio: number) => 20 * Math.log10(ratio);

export function peak(x: ArrayLike<number>): number {
  let max = 0;
  for (let i = 0; i < x.length; i++) max = Math.max(max, Math.abs(x[i]!));
  return max;
}

/** Level of one frequency in a signal, as the amplitude of a sine. */
export function toneLevel(x: Float32Array, hz: number, from = 0, to = x.length): number {
  let re = 0;
  let im = 0;
  let weight = 0;
  for (let i = from; i < to; i++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i - from)) / (to - from));
    const a = (2 * Math.PI * hz * i) / SAMPLE_RATE;
    re += w * x[i]! * Math.cos(a);
    im += w * x[i]! * Math.sin(a);
    weight += w;
  }
  return (2 * Math.hypot(re, im)) / weight;
}

/** Pitch of a voice in Hz, from the distance of its repetitions in the first quarter second. */
export function pitchOf(x: Float32Array | Int32Array): number {
  const end = Math.min(x.length, SAMPLE_RATE / 4) - 1000;
  const alike = (lag: number) => {
    let sum = 0;
    for (let i = 0; i < end; i++) sum += x[i]! * x[i + lag]!;
    return sum;
  };
  let best = 60;
  // 48 Hz to 800 Hz, the shortest of nearly equal ones.
  for (let lag = 61; lag < 1000; lag++) if (alike(lag) > alike(best) * 1.03) best = lag;
  while (alike(best + 1) > alike(best)) best++;
  return SAMPLE_RATE / best;
}

/** Largest jump between neighbouring samples: clicks stand out here. */
export function steepest(x: Float32Array, from = 0, to = x.length): number {
  let max = 0;
  for (let i = Math.max(1, from); i < to; i++) max = Math.max(max, Math.abs(x[i]! - x[i - 1]!));
  return max;
}
