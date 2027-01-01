import { BLOCK, SAMPLE_RATE } from '../audio/format';

/** How much of a block still counts one block later: a third of a second decides. */
const KEPT = 0.99;
/** Turning a side over takes 20 ms. */
const TURN_PER_BLOCK = (2 * BLOCK) / (0.02 * SAMPLE_RATE);

/**
 * Makes one voice of both sides. Some cables record the right side upside down, and the sides
 * would cancel each other. Then the right one is turned over.
 */
export class Downmix {
  private sum = 0;
  private difference = 0;
  private sign = 1;
  private target = 1;

  reset(): void {
    this.sum = this.difference = 0;
    this.sign = this.target = 1;
  }

  /** BLOCK frames. Broken samples are taken out of both sides, or filters would keep them. */
  process(left: Float32Array, right: Float32Array, mono: Float32Array): void {
    const turn = Math.max(-TURN_PER_BLOCK, Math.min(TURN_PER_BLOCK, this.target - this.sign));
    let [sum, difference] = [0, 0];
    for (let i = 0; i < BLOCK; i++) {
      if (!(Math.abs(left[i]!) < 1e3)) left[i] = 0;
      if (!(Math.abs(right[i]!) < 1e3)) right[i] = 0;
      const l = left[i]!;
      const r = right[i]!;
      mono[i] = 0.5 * (l + (this.sign + (turn * (i + 1)) / BLOCK) * r);
      sum += (l + r) ** 2;
      difference += (l - r) ** 2;
    }
    this.sign += turn;
    this.sum = KEPT * this.sum + sum;
    this.difference = KEPT * this.difference + difference;
    if (this.difference > 2 * this.sum) this.target = -1;
    else if (this.sum > this.difference) this.target = 1;
  }
}
