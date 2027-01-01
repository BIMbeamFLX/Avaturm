import type { TrackedFrame, TrackFrame } from './format';
import type { Quat } from './pose';

/** A relaxed face that looks straight ahead, as the tracker sees it. */
export type Neutral = Pick<TrackedFrame, 'w' | 'q'>;

/** What is left of a weight is stretched to reach 1 again, but not further, or noise would grow. */
const MOST_STRETCH = 2;

const multiply = ([ax, ay, az, aw]: Quat, [bx, by, bz, bw]: Quat): Quat => [
  aw * bx + ax * bw + ay * bz - az * by,
  aw * by - ax * bz + ay * bw + az * bx,
  aw * bz + ax * by - ay * bx + az * bw,
  aw * bw - ax * bx - ay * by - az * bz,
];

/** With fewer faces, a median cannot leave out a blink. */
const FEWEST = 3;

/** What is usual in some frames, or null if too few of them show a face. */
export function neutralOf(frames: readonly TrackFrame[]): Neutral | null {
  const faces = frames.filter((f): f is TrackedFrame => f.w !== null);
  if (faces.length < FEWEST) return null;
  const first = faces[0]!;
  const middle = Math.floor(faces.length / 2);
  const w = first.w.map((_, i) => faces.map((f) => f.w[i]!).sort((a, b) => a - b)[middle]!);
  const q: Quat = [0, 0, 0, 0];
  for (const face of faces) {
    // A rotation has two quaternions, with opposite signs.
    const sign = face.q.reduce((dot, v, i) => dot + v * first.q[i]!, 0) < 0 ? -1 : 1;
    face.q.forEach((v, i) => {
      q[i]! += sign * v;
    });
  }
  const length = Math.hypot(...q);
  return { w, q: q.map((v) => v / length) as Quat };
}

/**
 * The same moment as a difference from the neutral face. This takes out what the tracker sees in
 * every face, and a webcam that looks down from above the screen.
 */
export function fromNeutral(frame: TrackFrame, neutral: Neutral | null): TrackFrame {
  if (frame.w === null || !neutral) return frame;
  const [x, y, z, w] = neutral.q;
  return {
    ...frame,
    w: frame.w.map((v, i) => {
      const rest = neutral.w[i]!;
      return Math.min(1, Math.max(0, v - rest) * Math.min(MOST_STRETCH, 1 / (1 - rest)));
    }),
    q: multiply([-x, -y, -z, w], frame.q),
  };
}
