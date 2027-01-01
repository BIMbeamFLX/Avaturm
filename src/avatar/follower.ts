import type { TrackFrame } from '../track/format';
import type { Quat } from '../track/pose';

/** A face stays this long when the next pictures show none. Short gaps are mostly mistakes. */
const HOLD_SECONDS = 0.25;
/**
 * How fast the avatar follows a live face, in seconds: two thirds of the way in this time. It hides
 * the steps between camera pictures and costs 11 to 17 ms on the demo videos. The tracker itself
 * smooths, too, so there is no other filter.
 */
const QUICK = 0.02;
/** The same for the way back to rest, and for the first moment of a face that returns. */
const CALM = 0.2;
/** Smaller differences are not worth a picture: in weights, and in parts of a quaternion. */
const STILL = 0.001;

/**
 * Turns the pictures of a camera, which come 15 to 30 times per second and not evenly, into a face
 * for every moment. It knows only the past, so it can run live.
 */
export class Follower {
  readonly weights: Float32Array;
  turn: Quat = [0, 0, 0, 1];

  private goal: { w: ArrayLike<number>; q: Quat };
  private readonly rest: { w: ArrayLike<number>; q: Quat };
  /** Camera time of the last picture with a face, and of the last picture. */
  private seen = -Infinity;
  private last = -Infinity;
  private pace = QUICK;
  private jump = false;

  constructor(count: number) {
    this.weights = new Float32Array(count);
    this.rest = { w: new Float32Array(count), q: [0, 0, 0, 1] };
    this.goal = this.rest;
  }

  /** The newest picture. When its time goes back, everything before is forgotten. */
  drive(frame: TrackFrame): void {
    if (frame.t < this.last) {
      this.jump = true;
      this.seen = -Infinity;
    }
    this.last = frame.t;
    if (frame.w) {
      this.goal = frame;
      this.seen = frame.t;
    } else if (frame.t - this.seen > HOLD_SECONDS) {
      this.goal = this.rest;
      this.pace = CALM;
    }
  }

  /** Be there with the next step, wherever the face is now. */
  jumpTo(face: { w: ArrayLike<number>; q: Quat }): void {
    this.goal = face;
    this.jump = true;
  }

  /** Go on by some seconds. Returns false when there is nothing new to show. */
  step(seconds: number): boolean {
    const { w, q } = this.goal;
    const way = this.jump ? 1 : 1 - Math.exp(-seconds / this.pace);
    this.jump = false;
    // A face that returns is caught up with softly.
    if (this.goal !== this.rest) this.pace = Math.max(QUICK, this.pace * Math.exp(-seconds / 0.12));

    // q and -q are the same rotation. Take the short way.
    const same = q.reduce((sum, x, i) => sum + x * this.turn[i]!, 0) < 0 ? -1 : 1;
    const gaps = q.map((x, i) => same * x - this.turn[i]!);
    let most = Math.max(...gaps.map(Math.abs));
    for (let i = 0; i < w.length; i++) most = Math.max(most, Math.abs(w[i]! - this.weights[i]!));
    if (most < STILL) return false;

    for (let i = 0; i < w.length; i++) this.weights[i]! += (w[i]! - this.weights[i]!) * way;
    const turned = this.turn.map((x, i) => x + gaps[i]! * way);
    const size = Math.hypot(...turned);
    this.turn = turned.map((x) => x / size) as Quat;
    return true;
  }
}
