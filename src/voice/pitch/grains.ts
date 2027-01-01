import type { Bands } from './bands';
import { sinc } from './signal';

/** Output that is being put together, and the longest piece of recording for one grain. */
const SIZE = 8192;
/** Places between two samples that have a filter of their own. */
const PHASES = 64;

/** A short piece of the recording and its place in the output. Lengths are samples. */
export interface Grain {
  /** What lies in its middle, in the recording and in the output. */
  from: number;
  to: number;
  /** How far it reaches in the output. */
  left: number;
  right: number;
  /** Distance to the next copy in a voice, 0 for noise. */
  step: number;
  /** How much it takes of the whole voice and of the treble alone. */
  voice: number;
  treble: number;
}

/** Filter for reading between samples. */
interface Reader {
  /** Samples it needs on both sides. */
  half: number;
  table: Float32Array;
}

/** Number k is for reading up to k semitones faster and removes what would alias then. */
const READERS: readonly Reader[] = Array.from({ length: 13 }, (_, semitones) => {
  const cut = 2 ** (-semitones / 12);
  const half = Math.ceil(8 / cut);
  const taps = 2 * half;
  const table = new Float32Array((PHASES + 1) * taps);
  for (let phase = 0; phase <= PHASES; phase++) {
    const row = table.subarray(phase * taps, (phase + 1) * taps);
    for (let i = 0; i < taps; i++) {
      const d = i + 1 - half - phase / PHASES;
      const window = (0.5 + 0.5 * Math.cos((Math.PI * d) / half)) ** 3;
      if (Math.abs(d) < half) row[i] = sinc(Math.PI * cut * d) * window;
    }
    const sum = row.reduce((s, v) => s + v, 0);
    for (let i = 0; i < taps; i++) row[i] = row[i]! / sum;
  }
  return { half, table };
});

/** Cuts grains out of the recording, reads them faster or slower and adds them to the output. */
export class Grains {
  private readonly output = new Float64Array(SIZE);
  private readonly source = new Float32Array(SIZE);
  private readonly samples = new Float64Array(SIZE);
  private semitones = 0;
  /** Reading a grain faster makes the throat smaller: its resonances move up. */
  private speed = 1;

  constructor(private readonly bands: Bands) {}

  set(formant: number): void {
    this.semitones = formant;
    this.speed = 2 ** (formant / 12);
  }

  add({ from, to, left, right, step, voice, treble }: Grain): void {
    const { source, samples, output, speed } = this;
    const reader = READERS[Math.max(0, Math.ceil(this.semitones))]!;
    // The recording under the grain, at its own speed and at the original one.
    const reach = Math.max(1, speed);
    const start = Math.floor(from - reach * left) - reader.half;
    const end = Math.ceil(from + reach * right) + reader.half;
    const a = this.bands.voice;
    const b = this.bands.treble;
    const at = a.at(start);
    for (let i = 0; i <= end - start; i++) {
      source[i] = voice * a.data[at + i]! + treble * b.data[at + i]!;
    }

    const first = Math.ceil(to - left);
    const length = Math.floor(to + right) - first + 1;
    // Noise that was read faster or slower adds up in power, not in amplitude.
    const noisy = step === 0 && Math.abs(this.semitones) > 0.3;
    let wanted = 1e-10;
    for (let k = 0; k < length; k++) {
      const d = first + k - to;
      const window = bell(d < 0 ? 1 + d / left : 1 - d / right);
      const value = read(source, reader, from + speed * d - start);
      // Noise is not moved, so its original is the sample at the same place.
      wanted += window * (step ? value : source[first + k - start]!) ** 2;
      samples[k] = value * (noisy ? Math.sqrt(window) : window);
    }

    let gain = 1;
    if (step) {
      // As loud as the original, if an endless row of copies follows.
      let power = 1e-10;
      for (let k = 0; k < step; k++) {
        let sum = 0;
        for (let i = k; i < length; i += step) sum += samples[i]!;
        power += sum * sum;
      }
      gain = louder(wanted, power) * Math.sqrt((2 * step) / (left + right));
    } else if (noisy) {
      let power = 1e-10;
      for (let k = 0; k < length; k++) power += samples[k]! ** 2;
      gain = louder(wanted, power);
    }
    for (let k = 0; k < length; k++) {
      const at = (first + k) & (SIZE - 1);
      output[at] = output[at]! + gain * samples[k]!;
    }
  }

  /** Output sample `n`, which is then finished. */
  take(n: number): number {
    const at = n & (SIZE - 1);
    const value = this.output[at]!;
    this.output[at] = 0;
    return value;
  }

  reset(): void {
    this.output.fill(0);
  }
}

/** A signal at a place between two samples. */
function read(source: Float32Array, { half, table }: Reader, place: number): number {
  const whole = Math.floor(place);
  const phase = (place - whole) * PHASES;
  const row = Math.floor(phase);
  const share = phase - row;
  const at = whole + 1 - half;
  const taps = 2 * half;
  const t = row * taps;
  let sum = 0;
  for (let i = 0; i < taps; i++) {
    const tap = table[t + i]!;
    sum += source[at + i]! * (tap + share * (table[t + taps + i]! - tap));
  }
  return sum;
}

/** 0..1 to 0..1. Overlapping grains add up to one, like with a Hann window, but it ends softer. */
function bell(x: number): number {
  const c = Math.cos(Math.PI * x);
  return ((1 - c) ** 2 * (2 + c)) / 4;
}

/** Factor that makes one power equal to another, within reason. */
function louder(wanted: number, power: number): number {
  return Math.max(0.5, Math.min(3, Math.sqrt(wanted / power)));
}
