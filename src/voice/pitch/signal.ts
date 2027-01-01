import { SAMPLE_RATE } from '../../audio/format';

/**
 * The latest samples of an endless signal. Every sample is stored twice, so that any stretch of
 * them lies in one piece.
 */
export class Ring {
  readonly data: Float32Array;

  /** `size` is a power of two. */
  constructor(private readonly size: number) {
    this.data = new Float32Array(2 * size);
  }

  /** Where sample `n` is stored. The samples after it follow. */
  at(n: number): number {
    return n & (this.size - 1);
  }

  get(n: number): number {
    return this.data[this.at(n)]!;
  }

  set(n: number, value: number): void {
    const at = this.at(n);
    this.data[at] = value;
    this.data[at + this.size] = value;
  }

  reset(): void {
    this.data.fill(0);
  }
}

/** An angle that grows in equal steps, without calling cos and sin for each of them. */
export class Rotor {
  cos: number;
  sin: number;
  private readonly stepCos: number;
  private readonly stepSin: number;

  constructor(start: number, step: number) {
    this.cos = Math.cos(start);
    this.sin = Math.sin(start);
    this.stepCos = Math.cos(step);
    this.stepSin = Math.sin(step);
  }

  turn(): void {
    const cos = this.cos * this.stepCos - this.sin * this.stepSin;
    this.sin = this.sin * this.stepCos + this.cos * this.stepSin;
    this.cos = cos;
  }
}

/** sin(x) / x, the ideal low-pass. */
export const sinc = (x: number) => (x === 0 ? 1 : Math.sin(x) / x);

/** The filter of a low-pass, which is `half` samples late. */
export function lowpass(hz: number, half: number): Float64Array {
  const taps = Float64Array.from({ length: 2 * half + 1 }, (_, i) => {
    const d = i - half;
    const window = 0.5 + 0.5 * Math.cos((Math.PI * d) / (half + 1));
    return sinc((2 * Math.PI * hz * d) / SAMPLE_RATE) * window;
  });
  const sum = taps.reduce((s, v) => s + v, 0);
  return taps.map((v) => v / sum);
}

/** Applies a filter of `lowpass` to the samples from `from` on. Its two halves are equal. */
export function convolve(filter: Float64Array, data: Float32Array, from: number): number {
  const half = (filter.length - 1) / 2;
  const end = from + 2 * half;
  let sum = filter[half]! * data[from + half]!;
  for (let i = 0; i < half; i++) sum += filter[i]! * (data[from + i]! + data[end - i]!);
  return sum;
}
