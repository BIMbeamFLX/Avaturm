/** Second-order filter after the Audio EQ Cookbook (Robert Bristow-Johnson). */
export class Biquad {
  private b0 = 1;
  private b1 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;
  private z1 = 0;
  private z2 = 0;

  constructor(private readonly sampleRate: number) {}

  set(type: 'highpass' | 'lowpass' | 'peak', hz: number, q: number, db = 0): void {
    const w = (2 * Math.PI * Math.min(hz, 0.45 * this.sampleRate)) / this.sampleRate;
    const cos = Math.cos(w);
    const alpha = Math.sin(w) / (2 * q);
    const a = 10 ** (db / 40);
    let b: [number, number, number];
    let a0 = 1 + alpha;
    let a2 = 1 - alpha;
    if (type === 'highpass') b = [(1 + cos) / 2, -(1 + cos), (1 + cos) / 2];
    else if (type === 'lowpass') b = [(1 - cos) / 2, 1 - cos, (1 - cos) / 2];
    else {
      b = [1 + alpha * a, -2 * cos, 1 - alpha * a];
      a0 = 1 + alpha / a;
      a2 = 1 - alpha / a;
    }
    this.b0 = b[0] / a0;
    this.b1 = b[1] / a0;
    this.b2 = b[2] / a0;
    this.a1 = (-2 * cos) / a0;
    this.a2 = a2 / a0;
  }

  reset(): void {
    this.z1 = 0;
    this.z2 = 0;
  }

  next(x: number): number {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
}

/** The filters move in steps this small, or the change would crackle. */
const STEP = 16;
/** Below this amount the untouched voice is faded out. */
const MIXED_UNTIL = 0.2;

/** Narrow band with a little drive. The amount moves the filters, it does not mix two signals. */
export class Radio {
  private readonly low: [Biquad, Biquad];
  private readonly high: [Biquad, Biquad];
  private readonly presence: Biquad;
  private tunedTo = -1;

  constructor(sampleRate: number) {
    const biquad = () => new Biquad(sampleRate);
    this.low = [biquad(), biquad()];
    this.high = [biquad(), biquad()];
    this.presence = biquad();
  }

  reset(): void {
    for (const filter of [...this.low, ...this.high, this.presence]) filter.reset();
  }

  /** In place, without latency, while the amount (0..1) moves from one value to the other. */
  process(io: Float32Array, from: number, to: number): void {
    if (from <= 0 && to <= 0) return;
    if (from <= 0) this.reset();
    const { low, high, presence } = this;
    const slope = (to - from) / io.length;
    for (let start = 0; start < io.length; start += STEP) {
      const end = Math.min(io.length, start + STEP);
      const amount = from + slope * end;
      if (amount !== this.tunedTo) this.tune(amount);
      const drive = 1 + 4 * amount;
      const makeup = 1 / drive ** 0.8;
      for (let i = start; i < end; i++) {
        const x = io[i]!;
        const band = presence.next(low[1].next(low[0].next(x)));
        const y = high[1].next(high[0].next(Math.tanh(drive * band) * makeup));
        const mix = Math.min(1, (from + slope * i) / MIXED_UNTIL);
        io[i] = x + mix * (y - x);
      }
    }
  }

  private tune(amount: number): void {
    const { low, high, presence } = this;
    this.tunedTo = amount;
    const lowHz = 40 * (320 / 40) ** amount;
    const highHz = 16000 * (3200 / 16000) ** amount;
    // Two sections with these Q values make a fourth-order Butterworth filter.
    low[0].set('highpass', lowHz, 0.541);
    low[1].set('highpass', lowHz, 1.307);
    high[0].set('lowpass', highHz, 0.541);
    high[1].set('lowpass', highHz, 1.307);
    presence.set('peak', 1700, 0.8, 8 * amount);
  }
}
