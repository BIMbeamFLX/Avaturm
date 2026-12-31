const LOOKAHEAD = 240;
const CEILING = 0.999;
/** Gain recovers to a third of the reduction in about 80 ms at 48 kHz. */
const RELEASE = Math.exp(-1 / (0.08 * 48000));

/**
 * Keeps the sum of all voices below full scale. It sees peaks 5 ms ahead, so the gain is already
 * down when they arrive. Samples that need no reduction pass bit for bit.
 */
export class Limiter {
  static readonly LATENCY = LOOKAHEAD;

  private readonly delayL = new Float32Array(LOOKAHEAD);
  private readonly delayR = new Float32Array(LOOKAHEAD);
  /** Released reductions of the last LOOKAHEAD samples; their mean is the reduction applied. */
  private readonly recent = new Float64Array(LOOKAHEAD);
  /** Sliding maximum over LOOKAHEAD + 1 samples: values falling, newest last. */
  private readonly peakValue = new Float64Array(LOOKAHEAD + 1);
  private readonly peakTime = new Float64Array(LOOKAHEAD + 1);
  private head = 0;
  private count = 0;
  private time = 0;
  private at = 0;
  private sum = 0;
  private reducing = 0;
  private released = 0;

  reset(): void {
    this.delayL.fill(0);
    this.delayR.fill(0);
    this.recent.fill(0);
    this.count = 0;
    this.sum = 0;
    this.reducing = 0;
    this.released = 0;
  }

  /** In place, LATENCY samples late. */
  process(left: Float32Array, right: Float32Array): void {
    const { delayL, delayR, recent } = this;
    for (let i = 0; i < left.length; i++) {
      const l = left[i]!;
      const r = right[i]!;
      const peak = Math.max(Math.abs(l), Math.abs(r));
      const held = this.hold(peak > CEILING ? 1 - CEILING / peak : 0);
      this.released = Math.max(held, this.released * RELEASE);
      if (this.released < 1e-6) this.released = 0;

      const at = this.at;
      const old = recent[at]!;
      recent[at] = this.released;
      this.sum += this.released - old;
      this.reducing += (this.released > 0 ? 1 : 0) - (old > 0 ? 1 : 0);
      if (this.reducing === 0) this.sum = 0; // No rounding residue: the gain is exactly 1 again.
      const gain = 1 - this.sum / LOOKAHEAD;

      left[i] = delayL[at]! * gain;
      right[i] = delayR[at]! * gain;
      delayL[at] = l;
      delayR[at] = r;
      this.at = (at + 1) % LOOKAHEAD;
    }
  }

  private hold(value: number): number {
    const { peakValue, peakTime } = this;
    const size = LOOKAHEAD + 1;
    const now = this.time++;
    while (this.count > 0 && peakValue[(this.head + this.count - 1) % size]! <= value) this.count--;
    if (this.count > 0 && peakTime[this.head]! < now - LOOKAHEAD) {
      this.head = (this.head + 1) % size;
      this.count--;
    }
    const last = (this.head + this.count) % size;
    peakValue[last] = value;
    peakTime[last] = now;
    this.count++;
    return peakValue[this.head]!;
  }
}
