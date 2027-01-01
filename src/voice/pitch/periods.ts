import { BLOCK, SAMPLE_RATE } from '../../audio/format';
import type { Bands } from './bands';
import { convolve, lowpass, Ring } from './signal';

/** The search works on a copy at 6 kHz: every eighth sample. */
const STEP = 8;
const SMOOTH = lowpass(900, 32);
/** Lengths of a period in that copy: 500 to 60 Hz. `octaveUp` adds the octave above. */
const SHORTEST = 12;
const LONGEST = 100;
/** Sound that is compared with itself: 16 ms. */
const WINDOW = 96;

/** One frame every 256 samples. Frame f is about sample f * HOP - DELAY. */
const HOP = 256;
const DELAY = 832;
/** A frame is decided once this many more are known. That avoids jumps by an octave. */
const LOOK_AHEAD = 2;
const FRAMES = 64;
/** Choices per frame. Number 0 is "no voice", the others are possible periods. */
const CHOICES = 6;

/** How well "no voice" fits. A perfect period has 1. */
const NO_VOICE = 0.5;
/** Of two equal periods the shorter one is right. This is its advantage per octave. */
const SHORTER = 0.05;
/** Cost of a change between two frames: per octave, and between voice and no voice. */
const JUMP = 0.65;
const SWITCH = 0.25;

/**
 * Follows the period of a voice from 60 to 1000 Hz. Every frame has some possible periods, found
 * by comparing the sound with itself; the decision is the cheapest path through all frames.
 */
export class Periods {
  private readonly copy = new Ring(1024);
  /** Two high-pass filters in a row, each with two states. */
  private readonly highpass = new Float64Array(4);
  /** How well the sound repeats itself after so many samples of the copy. 1 is perfect. */
  private readonly match = new Float64Array(LONGEST + 2);

  private frame = 0;
  private readonly lengths = new Float64Array(FRAMES * CHOICES);
  private readonly fits = new Float64Array(CHOICES);
  private readonly costs = new Float64Array(FRAMES * CHOICES);
  /** The choice in the frame before that the cheapest path comes from. */
  private readonly origins = new Uint8Array(FRAMES * CHOICES);
  private readonly decided = new Float64Array(FRAMES);

  constructor(private readonly bands: Bands) {}

  /** To be called after every block. */
  update(): void {
    this.extendCopy();
    if (this.bands.received % HOP !== 0) return;
    this.frame++;
    this.compare();
    this.propose();
    this.decide();
  }

  /** The period around sample `n`, 0 without a voice, null while it is not decided yet. */
  at(n: number): number | null {
    const place = (n + DELAY) / HOP;
    const frame = Math.floor(place);
    if (frame >= this.frame - LOOK_AHEAD) return null;
    const a = this.decided[frame & (FRAMES - 1)]!;
    const b = this.decided[(frame + 1) & (FRAMES - 1)]!;
    const share = place - frame;
    if (a && b && Math.abs(a - b) < 0.2 * a) return a + share * (b - a);
    return share < 0.5 ? a : b;
  }

  reset(): void {
    this.frame = 0;
    this.copy.reset();
    for (const list of [this.highpass, this.lengths, this.costs, this.origins, this.decided]) {
      list.fill(0);
    }
  }

  /** The copy has nothing above 900 Hz and nothing below 55 Hz. */
  private extendCopy(): void {
    const { input, received } = this.bands;
    const s = this.highpass;
    const g = Math.tan((Math.PI * 55 * STEP) / SAMPLE_RATE);
    const last = Math.floor((received - 33) / STEP);
    for (let k = last - BLOCK / STEP + 1; k <= last; k++) {
      let v = convolve(SMOOTH, input.data, input.at(k * STEP - 32));
      for (let j = 0; j < 4; j += 2) {
        const damping = j === 0 ? 1.847759 : 0.765367;
        const high = (v - (damping + g) * s[j]! - s[j + 1]!) / (1 + g * (g + damping));
        const band = g * high + s[j]!;
        s[j] = g * high + band;
        s[j + 1] = s[j + 1]! + 2 * g * band;
        v = high;
      }
      for (let j = 0; j < 4; j++) if (Math.abs(s[j]!) < 1e-15) s[j] = 0;
      this.copy.set(k, v);
    }
  }

  private compare(): void {
    const { copy, match } = this;
    const { data } = copy;
    const centre = (this.frame * HOP - DELAY) / STEP;
    for (let length = SHORTEST / 2 - 1; length < match.length; length++) {
      const from = copy.at(centre - ((length + WINDOW) >> 1));
      let both = 0;
      let first = 1e-12;
      let second = 1e-12;
      for (let i = from; i < from + WINDOW; i++) {
        const a = data[i]!;
        const b = data[i + length]!;
        both += a * b;
        first += a * a;
        second += b * b;
      }
      match[length] = both / Math.sqrt(first * second);
    }
  }

  /** The lengths after which the sound repeats itself best. */
  private propose(): void {
    const { match, lengths, fits } = this;
    const now = (this.frame & (FRAMES - 1)) * CHOICES;
    lengths.fill(0, now, now + CHOICES);
    fits.fill(-1);
    fits[0] = NO_VOICE;
    let lowest = 1;
    for (let length = SHORTEST / 2; length <= LONGEST; length++) {
      const here = match[length]!;
      lowest = Math.min(lowest, here);
      if (length < SHORTEST) continue;
      // A period stands out from the shorter lengths. A bump on the slope of a hum does not.
      if (here < Math.max(0.25, lowest + 0.3)) continue;
      if (here <= match[length - 1]! || here < match[length + 1]!) continue;
      const top = this.topAt(length);
      const height = here - 0.25 * (match[length - 1]! - match[length + 1]!) * top;
      const fit = height - SHORTER * Math.log2(length / 28);
      let weakest = 1;
      for (let k = 2; k < CHOICES; k++) if (fits[k]! < fits[weakest]!) weakest = k;
      if (fit <= fits[weakest]!) continue;
      fits[weakest] = fit;
      lengths[now + weakest] = STEP * (this.octaveUp(length, top) ?? length + top);
    }
  }

  /** Where the curve is highest around a peak: the top of a parabola through three points. */
  private topAt(length: number): number {
    const a = this.match[length - 1]!;
    const b = this.match[length]!;
    const c = this.match[length + 1]!;
    return (a - c) / (2 * (a - 2 * b + c) || 1);
  }

  /** From 250 Hz on, half the length may fit just as well. Then somebody laughs in 500 Hz or more. */
  private octaveUp(length: number, top: number): number | null {
    if (length >= 2 * SHORTEST) return null;
    const { match } = this;
    let half = Math.round((length + top) / 2);
    if (match[half + 1]! > match[half]!) half++;
    else if (match[half - 1]! > match[half]!) half--;
    const isPeak = match[half]! > match[half - 1]! && match[half]! >= match[half + 1]!;
    const fits = half >= SHORTEST / 2 && match[half]! > match[length]! - 0.03;
    return isPeak && fits ? half + this.topAt(half) : null;
  }

  private decide(): void {
    const { lengths, fits, costs, origins, frame } = this;
    const now = (frame & (FRAMES - 1)) * CHOICES;
    const before = ((frame - 1) & (FRAMES - 1)) * CHOICES;
    let least = Number.POSITIVE_INFINITY;
    let choice = 0;
    for (let k = 0; k < CHOICES; k++) {
      const length = lengths[now + k]!;
      let best = Number.POSITIVE_INFINITY;
      for (let j = 0; j < CHOICES; j++) {
        const old = lengths[before + j]!;
        let change = 0;
        if (length && old) change = JUMP * Math.abs(Math.log2(length / old));
        else if (length || old) change = SWITCH;
        const cost = costs[before + j]! + change;
        if (cost >= best) continue;
        best = cost;
        origins[now + k] = j;
      }
      costs[now + k] = best + 1 - fits[k]!;
      if (costs[now + k]! >= least) continue;
      least = costs[now + k]!;
      choice = k;
    }
    for (let k = now; k < now + CHOICES; k++) costs[k] = costs[k]! - least;

    for (let f = frame; f > frame - LOOK_AHEAD; f--) {
      choice = origins[(f & (FRAMES - 1)) * CHOICES + choice]!;
    }
    const f = (frame - LOOK_AHEAD) & (FRAMES - 1);
    this.decided[f] = lengths[f * CHOICES + choice]!;
  }
}
