/** Consecutive tracked frames, packed so that hours of them fit into memory. */
export interface FrameBatch {
  /** Seconds in the source video, rising. */
  t: Float64Array;
  /** 1 where a face was found. */
  seen: Uint8Array;
  /** Blendshape weights 0..255, all shapes of a frame together. */
  weights: Uint8Array;
  /** Yaw, pitch and roll in degrees. */
  angles: Float32Array;
  /** Outline points, x and y in 0..65535 of the picture. */
  points: Uint16Array;
}

/** What is shown for one moment of the video. */
export interface FaceView {
  weights: Uint8Array;
  yaw: number;
  pitch: number;
  roll: number;
  points: Uint16Array;
}

/** A picture in which a face was found. */
export interface Seen {
  t: number;
  /** Blendshape weights 0..255. */
  weights: Uint8Array;
  /** Yaw, pitch and roll in degrees. */
  angles: Float32Array;
}

/** A stretch of the video in seconds. */
export interface Span {
  from: number;
  to: number;
}

/** A frame stays on screen at most this long when the next one is missing. */
const HOLD_SECONDS = 0.25;

/** Columns and rows in which faces are counted to find their usual place. */
const PLACES = 64;

/** The middle one of all counted places, 0..1. A walk to the shelf does not change it. */
function median(counts: Uint32Array): number {
  const half = counts.reduce((sum, n) => sum + n, 0) / 2;
  let sum = 0;
  let place = -1;
  while (sum < half) sum += counts[++place]!;
  return (place + 0.5) / PLACES;
}

/** The middle of a face, 0..1 of the picture. */
export function middleOf(points: Uint16Array): { x: number; y: number } {
  let [x, y] = [0, 0];
  for (let i = 0; i < points.length; i += 2) {
    x += points[i]!;
    y += points[i + 1]!;
  }
  const whole = (points.length / 2) * 65536;
  return { x: x / whole, y: y / whole };
}

/** One array after the other. */
function concat<T extends FrameBatch[keyof FrameBatch]>(parts: readonly T[]): T {
  const size = parts.reduce((sum, part) => sum + part.length, 0);
  const whole = new (parts[0]!.constructor as new (size: number) => T)(size);
  let at = 0;
  for (const part of parts) {
    whole.set(part, at);
    at += part.length;
  }
  return whole;
}

/** Index of the last value that is not above `x`, or -1. */
function lastUpTo(count: number, valueAt: (i: number) => number, x: number): number {
  let low = 0;
  let high = count;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (valueAt(middle) <= x) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

/**
 * The tracked face of one speaker while the studio is open. Several trackers work on different
 * stretches of the video, so batches arrive in any order.
 */
export class LiveTrack {
  frames = 0;
  /** Where the face usually is, 0..1 of the picture. */
  centre = { x: 0.5, y: 0.5 };

  private batches: FrameBatch[] = [];
  private known: { tracked: Span[]; faceless: Span[] } | null = null;
  private readonly columns = new Uint32Array(PLACES);
  private readonly rows = new Uint32Array(PLACES);

  append(batch: FrameBatch): void {
    if (batch.t.length === 0) return;
    this.batches.splice(this.batchAt(batch.t[0]!) + 1, 0, batch);
    this.frames += batch.t.length;
    this.known = null;
    this.locate(batch);
  }

  /** Make one batch of a finished stretch. Hours in small batches would slow down the page. */
  join({ from, to }: Span): void {
    const parts = this.batches.filter(({ t }) => t[0]! >= from && t[0]! < to);
    if (parts.length < 2) return;
    this.batches.splice(this.batches.indexOf(parts[0]!), parts.length, {
      t: concat(parts.map((part) => part.t)),
      seen: concat(parts.map((part) => part.seen)),
      weights: concat(parts.map((part) => part.weights)),
      angles: concat(parts.map((part) => part.angles)),
      points: concat(parts.map((part) => part.points)),
    });
  }

  /** All of it without the outlines, which are most of it. An avatar does not need them. */
  get moves(): FrameBatch[] {
    return this.batches.map((batch) => ({ ...batch, points: new Uint16Array(0) }));
  }

  /** Drop everything in a stretch, because it has to be tracked again. */
  forget({ from, to }: Span): void {
    this.batches = this.batches.filter(({ t }) => t[0]! < from || t[0]! >= to);
    this.frames = this.batches.reduce((sum, { t }) => sum + t.length, 0);
    this.known = null;
  }

  /** Stretches that have been tracked. */
  get tracked(): readonly Span[] {
    return this.spans().tracked;
  }

  /** Stretches in which no face was found. */
  get faceless(): readonly Span[] {
    return this.spans().faceless;
  }

  /** Stretches of more than a second without any picture, from the start to the end of the video. */
  missing(duration: number): Span[] {
    return [{ from: 0, to: 0 }, ...this.tracked]
      .map(({ to }, i, all) => ({ from: to, to: all[i + 1]?.from ?? duration }))
      .filter(({ from, to }) => to - from > 1);
  }

  /** The face at a moment: null without a face, undefined where nothing is tracked yet. */
  at(time: number): FaceView | null | undefined {
    // Tracks keep microseconds. At 30 fps, 0.0666666 is the picture that they know as 0.066667.
    const moment = Number(time.toFixed(6));
    const batch = this.batches[this.batchAt(moment)];
    if (!batch) return undefined;
    const i = lastUpTo(batch.t.length, (n) => batch.t[n]!, moment);
    if (moment - batch.t[i]! > HOLD_SECONDS) return undefined;
    if (batch.seen[i] !== 1) return null;
    const row = <T extends Uint8Array | Uint16Array>(all: T): T => {
      const size = all.length / batch.t.length;
      return all.subarray(i * size, (i + 1) * size) as T;
    };
    return {
      weights: row(batch.weights),
      yaw: batch.angles[3 * i]!,
      pitch: batch.angles[3 * i + 1]!,
      roll: batch.angles[3 * i + 2]!,
      points: row(batch.points),
    };
  }

  /** All pictures with a face in a stretch, both ends included. */
  faces({ from, to }: Span): Seen[] {
    const found: Seen[] = [];
    for (let b = Math.max(0, this.batchAt(from)); b < this.batches.length; b++) {
      const { t, seen, weights, angles } = this.batches[b]!;
      const size = weights.length / t.length;
      for (let i = Math.max(0, lastUpTo(t.length, (n) => t[n]!, from)); i < t.length; i++) {
        if (t[i]! > to) return found;
        if (t[i]! < from || seen[i] !== 1) continue;
        found.push({
          t: t[i]!,
          weights: weights.subarray(i * size, (i + 1) * size),
          angles: angles.subarray(3 * i, 3 * i + 3),
        });
      }
    }
    return found;
  }

  /** One frame per batch is enough. */
  private locate({ t, seen, points }: FrameBatch): void {
    const frame = seen.indexOf(1);
    if (frame < 0 || points.length === 0) return;
    const size = points.length / t.length;
    const { x, y } = middleOf(points.subarray(frame * size, (frame + 1) * size));
    this.columns[Math.floor(x * PLACES)]!++;
    this.rows[Math.floor(y * PLACES)]!++;
    this.centre = { x: median(this.columns), y: median(this.rows) };
  }

  private batchAt(time: number): number {
    return lastUpTo(this.batches.length, (i) => this.batches[i]!.t[0]!, time);
  }

  private spans(): { tracked: Span[]; faceless: Span[] } {
    if (this.known) return this.known;
    const tracked: Span[] = [];
    const faceless: Span[] = [];
    let last = -Infinity;
    let open = false;
    for (const { t, seen } of this.batches) {
      for (let i = 0; i < t.length; i++) {
        const now = t[i]!;
        if (now - last > HOLD_SECONDS) {
          tracked.push({ from: now, to: now });
          open = false;
        }
        tracked.at(-1)!.to = now;
        if (open) faceless.at(-1)!.to = now;
        else if (seen[i] !== 1) faceless.push({ from: now, to: now });
        open = seen[i] !== 1;
        last = now;
      }
    }
    this.known = { tracked, faceless };
    return this.known;
  }
}
