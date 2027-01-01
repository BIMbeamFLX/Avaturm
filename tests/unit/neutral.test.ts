import { describe, expect, it } from 'vitest';
import type { TrackedFrame, TrackFrame } from '../../src/track/format';
import { fromNeutral, neutralOf } from '../../src/track/neutral';
import { poseAngles, type Quat } from '../../src/track/pose';

const rad = (degrees: number) => (degrees * Math.PI) / 180;
const turn = (axis: 0 | 1 | 2, degrees: number): Quat => {
  const q: Quat = [0, 0, 0, Math.cos(rad(degrees) / 2)];
  q[axis] = Math.sin(rad(degrees) / 2);
  return q;
};
/** One turn after the other, seen from outside. */
const both = ([bx, by, bz, bw]: Quat, [ax, ay, az, aw]: Quat): Quat => [
  aw * bx + ax * bw + ay * bz - az * by,
  aw * by - ax * bz + ay * bw + az * bx,
  aw * bz + ax * by - ay * bx + az * bw,
  aw * bw - ax * bx - ay * by - az * bz,
];
const face = (w: number[], q: Quat = [0, 0, 0, 1], t = 0): TrackedFrame => ({
  t,
  w,
  q,
  p: [0, 0, -50],
});
const nobody: TrackFrame = { t: 0, w: null };

describe('neutralOf', () => {
  it('is the middle of all frames with a face, so a blink does not count', () => {
    const neutral = neutralOf([
      face([0.1, 0.4], turn(0, 10)),
      nobody,
      face([0.9, 0.5], turn(0, 15)),
      face([0.2, 0.6], turn(0, 20)),
    ]);
    expect(neutral!.w).toEqual([0.2, 0.5]);
    expect(poseAngles(neutral!.q).pitch).toBeCloseTo(15, 3);
  });

  it('knows that a quaternion and its negative are the same turn', () => {
    const q = turn(1, 30);
    const same = q.map((v) => -v) as Quat;
    const neutral = neutralOf([face([0], q), face([0], same), face([0], same)]);
    expect(poseAngles(neutral!.q).yaw).toBeCloseTo(30, 3);
  });

  it('is null if there is hardly a face', () => {
    expect(neutralOf([])).toBeNull();
    expect(neutralOf([face([0]), nobody, face([0]), nobody])).toBeNull();
  });
});

describe('fromNeutral', () => {
  it('turns the neutral face into a resting one', () => {
    const rest = face([0.2, 0.8], turn(0, 12));
    const seen = fromNeutral(rest, neutralOf([rest, rest, rest])) as TrackedFrame;
    expect(seen.w).toEqual([0, 0]);
    expect(seen.q[3]).toBeCloseTo(1);
  });

  it('measures the head from the neutral one, for a webcam that looks down', () => {
    // The webcam sees everybody nod by 20 degrees. Then somebody turns to the left by 30.
    const webcam = turn(0, 20);
    const turned = face([0], both(turn(1, 30), webcam));
    const seen = fromNeutral(turned, { w: [0], q: webcam }) as TrackedFrame;
    const { yaw, pitch, roll } = poseAngles(seen.q);
    expect(yaw).toBeCloseTo(30, 3);
    expect(pitch).toBeCloseTo(0, 3);
    expect(roll).toBeCloseTo(0, 3);
  });

  it('still reaches 1, stays within 0..1, and does not blow up noise', () => {
    const neutral = { w: [0.2, 0.8, 1, 0.5], q: [0, 0, 0, 1] as Quat };
    const at = (w: number[]) => (fromNeutral(face(w), neutral) as TrackedFrame).w;
    expect(at([1, 1, 1, 1])).toEqual([1, expect.closeTo(0.4), 0, 1]);
    expect(at([0, 0, 0, 0])).toEqual([0, 0, 0, 0]);
    expect(at([0.6, 0.85, 0.9, 0.5])).toEqual([expect.closeTo(0.5), expect.closeTo(0.1), 0, 0]);
  });

  it('leaves time and place alone, and pictures without a face', () => {
    const neutral = { w: [0.5], q: turn(0, 20) };
    expect(fromNeutral(face([0.5], [0, 0, 0, 1], 7), neutral)).toMatchObject({
      t: 7,
      p: [0, 0, -50],
    });
    expect(fromNeutral(nobody, neutral)).toBe(nobody);
    const frame = face([0.5]);
    expect(fromNeutral(frame, null)).toBe(frame);
  });
});
