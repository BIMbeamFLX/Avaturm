import { BLENDSHAPE_NAMES } from './blendshapes';
import type { TrackedFrame, TrackFrame } from './format';
import type { Quat } from './pose';

/** A relaxed face that looks straight ahead, as the tracker sees it. */
export type Neutral = Pick<TrackedFrame, 'w' | 'q'>;

/** What is left of a weight is stretched to reach 1 again, but not further, or noise would grow. */
const MOST_STRETCH = 2;
/**
 * What the tracker says about an open eye and about a shut one, which never comes near 1. The
 * numbers are those of VMagicMirror for the same tracker. Two photos of open eyes gave 0 to 0.21.
 */
const LID = { open: 0.2, shut: 0.5 };
const LIDS = [BLENDSHAPE_NAMES.indexOf('eyeBlinkLeft'), BLENDSHAPE_NAMES.indexOf('eyeBlinkRight')];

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
  const middle = Math.floor(faces.length / 2);
  const w = faces[0]!.w.map((_, i) => faces.map((f) => f.w[i]!).sort((a, b) => a - b)[middle]!);
  // Nobody turns more than 90 degrees from the webcam. All signs are the same up to there.
  const sum = [0, 1, 2, 3].map((i) => faces.reduce((all, { q }) => all + q[i]!, 0));
  const length = Math.hypot(...sum);
  return { w, q: sum.map((v) => v / length) as Quat };
}

/** What an avatar gets for a weight of the tracker. `rest` is the same one in a neutral face. */
export function avatarWeight(v: number, i: number, rest = 0): number {
  const [from, stretch] = LIDS.includes(i)
    ? [Math.max(LID.open, rest), 1 / (LID.shut - LID.open)]
    : [rest, Math.min(MOST_STRETCH, 1 / (1 - rest))];
  return Math.min(1, Math.max(0, v - from) * stretch);
}

/**
 * The same moment for an avatar, as a difference from the neutral face if there is one. This takes
 * out what the tracker sees in every face, and a webcam that looks down from above the screen.
 */
export function forAvatar(frame: TrackFrame, neutral: Neutral | null): TrackFrame {
  if (frame.w === null) return frame;
  const w = frame.w.map((v, i) => avatarWeight(v, i, neutral?.w[i]));
  if (!neutral) return { ...frame, w };
  const [x, y, z, real] = neutral.q;
  return { ...frame, w, q: multiply([-x, -y, -z, real], frame.q) };
}
