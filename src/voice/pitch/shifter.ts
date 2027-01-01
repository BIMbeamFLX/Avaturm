import { BLOCK } from '../../audio/format';
import type { PitchEngine } from '../chain';
import { Bands } from './bands';
import { Grains } from './grains';
import { Marks, QUIET, sharpestEdge } from './marks';
import { Periods } from './periods';

/** 69 ms. What needs them is at the end of this file. */
const LATENCY = 26 * BLOCK;
/** Longest way from the start of a grain to its middle. */
const LEAD = 1024;

/**
 * Changes pitch and formants of one voice, independently of each other: pitch-synchronous
 * overlap-add with resampled grains.
 *
 * Every period of the voice becomes a grain. The distance of the grains is the new pitch, and how
 * fast each of them is read moves the formants. What is not a voice stays exactly where it was.
 * Everything is counted in samples since the start, so the delay is constant and nothing drifts.
 */
export class PitchShifter implements PitchEngine {
  readonly latency = LATENCY;
  readonly warmup = LATENCY + 12 * BLOCK;

  private readonly bands = new Bands();
  private readonly periods = new Periods(this.bands);
  private readonly marks = new Marks(this.bands, this.periods, -LATENCY);
  private readonly grains = new Grains(this.bands);
  private ratio = 1;
  private speed = 1;

  /** The next grain: its middle and the mark it is cut from. Then the middle of the one before. */
  private next = -LATENCY;
  private mark = 0;
  private before = -LATENCY;
  private wasVoice = false;
  /** The same for grains of steady treble. */
  private trebleNext = -LATENCY;
  private trebleMark = 0;
  private trebleBefore = -LATENCY - QUIET;

  set(pitch: number, formant: number): void {
    this.ratio = 2 ** (pitch / 12);
    this.speed = 2 ** (formant / 12);
    this.grains.set(formant);
  }

  reset(): void {
    for (const part of [this.bands, this.periods, this.marks, this.grains]) part.reset();
    this.next = this.before = this.trebleNext = -LATENCY;
    this.trebleBefore = -LATENCY - QUIET;
    this.mark = this.trebleMark = 0;
    this.wasVoice = false;
  }

  process(input: Float32Array, output: Float32Array): void {
    const { bands, grains } = this;
    bands.push(input);
    this.periods.update();
    this.marks.update();
    const end = bands.received - LATENCY;
    while (this.next - LEAD < end) this.addVoice();
    while (this.trebleNext - 2 * QUIET < end) this.addTreble();
    for (let i = 0; i < BLOCK; i++) {
      const n = end - BLOCK + i;
      output[i] = grains.take(n) + bands.rumbleAt(n);
    }
  }

  private addVoice(): void {
    const { marks, speed } = this;
    const { last } = marks;
    let i = this.mark;
    let to = this.next;
    const away = (k: number) => Math.abs(marks.position(k) - to);
    // An octave up, every second grain is halfway between two marks. Rounding must not decide.
    while (i < last && away(i + 1) <= away(i) + 1e-6) i++;
    const period = marks.period(i);
    if (!period) {
      // Not a voice: it stays in place.
      while (i < last && marks.position(i) - this.before < QUIET / 2) i++;
      to = marks.position(i);
    }
    const from = marks.position(i);
    const isVoice = marks.period(i) > 0;

    let left = to - this.before;
    if (isVoice && this.wasVoice) left = (from - marks.position(i - 1)) / speed;
    let length = marks.period(i);
    let next: number;
    let right: number;
    if (isVoice && i < last && marks.period(i + 1) > 0) {
      length = marks.position(i + 1) - from;
      next = to + length / this.ratio;
      right = length / speed;
    } else {
      // The last grain of a voice, or noise: reaches to the next mark.
      let j = i + 1;
      while (j < last && marks.position(j) - to < QUIET / 2) j++;
      next = marks.position(j);
      right = Math.min(next - to, Math.max(length, 1.5 * QUIET) / speed);
    }
    this.grains.add({
      from,
      to,
      left: Math.min(left, to - this.next + LEAD),
      right,
      step: isVoice ? Math.round(length / this.ratio) : 0,
      voice: 1,
      // It would buzz if it were repeated with the pulses, so it goes its own way.
      treble: -marks.steadiness(i),
    });
    this.before = to;
    this.next = next;
    this.mark = i;
    this.wasVoice = isVoice;
  }

  /** Friction, echo and noise above the voice stay in place even while the voice moves. */
  private addTreble(): void {
    const { marks } = this;
    const to = this.trebleNext;
    const next = sharpestEdge(
      this.bands.input,
      Math.round(to + QUIET / 2),
      Math.round(to + 1.5 * QUIET),
    );
    let i = this.trebleMark;
    while (i < marks.last && marks.position(i + 1) <= to) i++;
    let level = marks.steadiness(i);
    if (i < marks.last) {
      const from = marks.position(i);
      const share = (to - from) / (marks.position(i + 1) - from);
      level += (marks.steadiness(i + 1) - level) * share;
    }
    if (level > 0.01) {
      const left = to - this.trebleBefore;
      this.grains.add({ from: to, to, left, right: next - to, step: 0, voice: 0, treble: level });
    }
    this.trebleMark = i;
    this.trebleBefore = to;
    this.trebleNext = next;
  }
}

// What needs how much of the latency, for the longest period of 804 samples (60 Hz):
// - Periods are decided 1472 samples behind the input. A grain starts up to LEAD before its middle
//   and needs the period half a period after its mark, which lies up to half a period after that
//   middle: 1472 + 1024 + 804 = 3300.
// - A grain reads up to one and a half periods and 16 samples after its middle. The treble there is
//   known 1056 samples behind the input: 1024 + 1222 + 1056 = 3302.
