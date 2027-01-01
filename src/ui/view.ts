import { clamp } from './numbers';

/** The closest look at the timeline, in seconds. */
export const SHORTEST = 4;
/** Pixels that stay free at both ends, so the playhead is whole at the very start and end. */
export const PAD = 14;
/** Strength of a voice that is muted: pale, but easy to see. */
export const UNHEARD = 0.65;

/** The stretch of the episode that the timeline shows, in seconds. */
export class View {
  from = 0;
  to = 0;
  duration = 0;
  onchange: () => void = () => {};

  get span(): number {
    return this.to - this.from;
  }

  /** The episode got longer or shorter. A view of all of it stays one. */
  setDuration(duration: number): void {
    if (duration === this.duration) return;
    const whole = this.from <= 0 && this.to >= this.duration;
    this.duration = duration;
    if (whole) this.show(0, duration);
    else this.show(this.from, this.to);
  }

  show(from: number, to: number): void {
    const span = clamp(to - from, Math.min(SHORTEST, this.duration), this.duration);
    this.from = clamp(from, 0, this.duration - span);
    this.to = this.from + span;
    this.onchange();
  }

  /** A factor below 1 comes closer. The moment `around` keeps its place. */
  zoom(factor: number, around: number): void {
    const centre = around >= this.from && around <= this.to ? around : (this.from + this.to) / 2;
    const span = clamp(this.span * factor, Math.min(SHORTEST, this.duration), this.duration);
    const share = (centre - this.from) / this.span;
    this.show(centre - span * share, centre + span * (1 - share));
  }

  /**
   * Turn the page when the playhead leaves the view. Pass where it was before while playing: if it
   * was already out of sight then, somebody is looking elsewhere.
   */
  follow(time: number, before?: number): void {
    const sees = (t: number) => t >= this.from && t <= this.to;
    if (sees(time) || (before !== undefined && !sees(before))) return;
    this.show(time - this.span * 0.1, time + this.span * 0.9);
  }
}
