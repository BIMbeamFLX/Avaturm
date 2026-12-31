/** Input samples on each side of an output sample. */
const HALF = 32;
/** Kaiser window shape for about 90 dB of attenuation. */
const BETA = 9;

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

function bessel0(x: number): number {
  let sum = 1;
  let term = 1;
  for (let k = 1; term > 1e-12 * sum; k++) {
    term *= (x / (2 * k)) ** 2;
    sum += term;
  }
  return sum;
}

/**
 * Converts one channel of a stream to another sample rate with a windowed sinc. Output sample n
 * sits at input position n * down / up, in whole numbers, so long files cannot drift.
 */
export class Resampler {
  private readonly up: number;
  private readonly down: number;
  private readonly half: number;
  /** One filter per possible position between two input samples. */
  private readonly filters: Float32Array[];
  /** Input still needed, starting at input sample `pendingStart`. */
  private pending: Float32Array;
  private pendingStart: number;
  private inputs = 0;
  private outputs = 0;

  constructor(from: number, to: number) {
    const divisor = gcd(from, to);
    this.up = to / divisor;
    this.down = from / divisor;
    // When the rate goes down, the filter gets longer and cuts lower, or the top would alias.
    const stretch = Math.max(1, from / to);
    this.half = Math.ceil(HALF * stretch);
    const cutoff = 0.92 / stretch;
    this.filters = Array.from({ length: from === to ? 0 : this.up }, (_, phase) => {
      const filter = Float32Array.from({ length: 2 * this.half }, (_, i) => {
        const x = i - this.half + 1 - phase / this.up;
        const window = bessel0(BETA * Math.sqrt(Math.max(0, 1 - (x / this.half) ** 2)));
        return x === 0
          ? window
          : (window * Math.sin(Math.PI * cutoff * x)) / (Math.PI * cutoff * x);
      });
      const sum = filter.reduce((a, b) => a + b, 0);
      return filter.map((v) => v / sum);
    });
    this.pending = new Float32Array(this.half);
    this.pendingStart = -this.half;
  }

  process(input: Float32Array): Float32Array {
    this.inputs += input.length;
    return this.up === this.down ? input : this.convert(input, Infinity);
  }

  /** The end of the stream. All output together is as long as all input. */
  flush(): Float32Array {
    if (this.up === this.down) return new Float32Array(0);
    const total = Math.round((this.inputs * this.up) / this.down);
    return this.convert(new Float32Array(2 * this.half), total);
  }

  private convert(input: Float32Array, limit: number): Float32Array {
    const { up, down, half, filters } = this;
    const buffer = new Float32Array(this.pending.length + input.length);
    buffer.set(this.pending);
    buffer.set(input, this.pending.length);

    const end = this.pendingStart + buffer.length - half;
    const possible = Math.max(0, Math.ceil((end * up) / down) - this.outputs);
    const output = new Float32Array(Math.min(possible, limit - this.outputs));
    let whole = Math.floor((this.outputs * down) / up);
    let phase = this.outputs * down - whole * up;
    for (let n = 0; n < output.length; n++) {
      const filter = filters[phase]!;
      const first = whole - half + 1 - this.pendingStart;
      let sum = 0;
      for (let i = 0; i < filter.length; i++) sum += buffer[first + i]! * filter[i]!;
      output[n] = sum;
      phase += down;
      while (phase >= up) {
        phase -= up;
        whole++;
      }
    }
    this.outputs += output.length;

    const drop = Math.min(buffer.length, Math.max(0, whole - half + 1 - this.pendingStart));
    this.pending = buffer.slice(drop);
    this.pendingStart += drop;
    return output;
  }
}
