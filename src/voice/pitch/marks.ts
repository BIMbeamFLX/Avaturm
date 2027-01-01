import type { Bands } from './bands';
import type { Periods } from './periods';
import { type Ring, Rotor } from './signal';

/** Mean distance of marks where nobody speaks, in samples. */
export const QUIET = 240;
const KEPT = 256;
/** How much the treble beats in time with the voice: below this it is steady, above that a voice. */
const STEADY = 0.18;
const BEATING = 0.3;
/** Reach of that measurement to each side, in samples. */
const REACH = 700;

/**
 * One mark on every period of the voice, always at the same place of the wave, and some marks in
 * between where there is no voice. They depend on the recording alone, never on the settings.
 */
export class Marks {
  /** Number of the newest mark. */
  last = 0;
  private readonly positions = new Float64Array(KEPT);
  private readonly periods = new Float64Array(KEPT);
  /** Results of `steadiness`, -1 while not measured. */
  private readonly steady = new Float64Array(KEPT);

  /** The first mark lies at `start`. */
  constructor(
    private readonly bands: Bands,
    private readonly found: Periods,
    private readonly start: number,
  ) {
    this.reset();
  }

  /** Sample of mark `i`. */
  position(i: number): number {
    return this.positions[i & (KEPT - 1)]!;
  }

  /** Length of the voice's period at mark `i`, 0 without a voice. */
  period(i: number): number {
    return this.periods[i & (KEPT - 1)]!;
  }

  reset(): void {
    this.last = 0;
    this.positions.fill(this.start);
    this.periods.fill(0);
    this.steady.fill(-1);
  }

  /** Places marks as far as the periods are decided. */
  update(): void {
    for (;;) {
      const at = this.position(this.last);
      const before = this.period(this.last);
      const period = this.found.at(at + (before || QUIET) / 2);
      if (period === null) return;
      const limit = at + 1.5 * QUIET;
      let next = limit + QUIET / 2;
      if (period) {
        // A voice that starts here keeps its distance from the noise before it.
        next = before ? at + period : at + (QUIET + period) / 2;
        // A running voice is corrected gently, so a single odd period does not shake it.
        next += (before ? 0.06 : 1) * this.pulseNear(next, period);
      }
      // Without a voice, or if its first pulse is too far away for one grain.
      const quiet = !period || (!before && next > limit);
      if (quiet) {
        const to = Math.min(limit, next - QUIET / 2);
        next = sharpestEdge(this.bands.input, Math.round(at + QUIET / 2), to);
      }
      this.last++;
      const k = this.last & (KEPT - 1);
      this.positions[k] = next;
      this.periods[k] = quiet ? 0 : period;
      this.steady[k] = -1;
    }
  }

  /**
   * How much of the treble around mark `i` is steady: 0 for the pulses of a voice, 1 for friction,
   * echo and noise. In a room the echo of a vowel lies under every "s", so both can be there.
   */
  steadiness(i: number): number {
    const k = i & (KEPT - 1);
    if (!this.periods[k]) return 0;
    if (this.steady[k]! < 0) this.steady[k] = this.measure(this.positions[k]!, this.periods[k]!);
    return this.steady[k]!;
  }

  /** Does the energy of the treble go up and down with the voice? */
  private measure(position: number, period: number): number {
    const { treble } = this.bands;
    const wide = period * Math.max(1, Math.floor(REACH / period));
    const reach = Math.min(REACH, Math.floor(wide));
    const window = new Rotor((-Math.PI * reach) / wide, Math.PI / wide);
    const beat = new Rotor((-2 * Math.PI * reach) / period, (2 * Math.PI) / period);
    const from = treble.at(Math.round(position) - reach);
    let energy = 1e-12;
    let cos = 0;
    let sin = 0;
    for (let k = from; k <= from + 2 * reach; k++) {
      const e = treble.data[k]! ** 2 * (0.5 + 0.5 * window.cos);
      energy += e;
      cos += e * beat.cos;
      sin += e * beat.sin;
      window.turn();
      beat.turn();
    }
    const strength = Math.hypot(cos, sin) / energy;
    return Math.max(0, Math.min(1, (BEATING - strength) / (BEATING - STEADY)));
  }

  /** Distance from `n` to the middle of the burst that follows when the vocal folds close. */
  private pulseNear(n: number, period: number): number {
    const { input } = this.bands;
    const step = (2 * Math.PI) / period;
    const first = Math.round(n - period / 2);
    const from = input.at(first);
    const angle = new Rotor(step * (first - n), step);
    let cos = 0;
    let sin = 0;
    for (let i = 1; i <= period; i++) {
      const energy = (input.data[from + i + 1]! - input.data[from + i]!) ** 2;
      angle.turn();
      cos += energy * angle.cos;
      sin += energy * angle.sin;
    }
    return Math.atan2(sin, cos) / step;
  }
}

/**
 * Where the input jumps most between two samples. So a plosive keeps its place, and the distances
 * in noise are random: equal ones would hum.
 */
export function sharpestEdge(input: Ring, from: number, to: number): number {
  let top = 0;
  let at = from;
  for (let n = from; n < to; n++) {
    const k = input.at(n);
    const jump = Math.abs(input.data[k + 1]! - input.data[k]!);
    if (jump < top) continue;
    top = jump;
    at = n;
  }
  return at;
}
