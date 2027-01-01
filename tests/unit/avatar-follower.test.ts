import { describe, expect, test } from 'vitest';
import { Follower } from '../../src/avatar/follower';
import type { TrackFrame } from '../../src/track/format';
import type { Quat } from '../../src/track/pose';

const yaw = (degrees: number): Quat => {
  const half = (degrees * Math.PI) / 360;
  return [0, Math.sin(half), 0, Math.cos(half)];
};
const degrees = ([, y, , w]: Quat) => (Math.atan2(y, w) * 360) / Math.PI;
const face = (t: number, w: number, turn = 0): TrackFrame => ({
  t,
  w: [w],
  q: yaw(turn),
  p: [0, 0, 0],
});

/** Run the screen at 60 Hz up to a moment. */
const run = (follower: Follower, seconds: number) => {
  for (let i = 0; i < Math.round(seconds * 60); i++) follower.step(1 / 60);
};

describe('Follower', () => {
  test('is at most 30 ms behind a moving face', () => {
    // The mouth opens and the head turns evenly, 30 pictures per second.
    const follower = new Follower(1);
    const late: number[] = [];
    for (let i = 0; i <= 120; i++) {
      const now = i / 120;
      if (i % 4 === 0) follower.drive(face(now, now, 40 * now));
      if (i % 2 === 0) follower.step(1 / 60);
      if (now > 0.3) late.push(now - follower.weights[0]!, now - degrees(follower.turn) / 40);
    }
    // Pictures that are shown as they come are 12 ms late here, as each one stands for 33 ms.
    const mean = late.reduce((sum, x) => sum + x, 0) / late.length;
    expect(mean - 0.012).toBeLessThan(0.03);
    expect(mean).toBeGreaterThan(0);
  });

  test('moves between two pictures of the camera', () => {
    const follower = new Follower(1);
    follower.drive(face(0, 0));
    run(follower, 0.5);
    follower.drive(face(1, 1));
    const shown = [1, 2, 3].map(() => {
      follower.step(1 / 60);
      return follower.weights[0]!;
    });
    expect(shown[0]).toBeGreaterThan(0.4);
    expect(shown[1]).toBeGreaterThan(shown[0]!);
    expect(shown[2]).toBeGreaterThan(0.9);
    expect(shown[2]).toBeLessThan(1);
  });

  test('shows a face of a recording at once and exactly', () => {
    const follower = new Follower(1);
    follower.drive(face(0, 1, 20));
    run(follower, 0.5);
    follower.jumpTo({ w: [0.25], q: yaw(-30) });
    expect(follower.step(1 / 60)).toBe(true);
    expect(follower.weights[0]).toBe(0.25);
    expect(degrees(follower.turn)).toBeCloseTo(-30, 9);
    expect(follower.step(1 / 60)).toBe(false);
  });

  test('keeps the face through a short gap', () => {
    const follower = new Follower(1);
    follower.drive(face(0, 1, 20));
    run(follower, 0.5);
    for (const t of [0.05, 0.1, 0.2, 0.25]) follower.drive({ t, w: null });
    run(follower, 0.5);
    expect(follower.weights[0]).toBeCloseTo(1, 2);
    expect(degrees(follower.turn)).toBeCloseTo(20, 0);
  });

  test('goes back to rest calmly when the face stays away, and comes back softly', () => {
    const follower = new Follower(1);
    follower.drive(face(0, 1, 20));
    run(follower, 0.5);
    follower.drive({ t: 0.3, w: null });
    run(follower, 0.1);
    expect(follower.weights[0]).toBeGreaterThan(0.5);
    run(follower, 1.5);
    expect(follower.weights[0]).toBeLessThan(0.01);
    expect(Math.abs(degrees(follower.turn))).toBeLessThan(0.2);

    follower.drive(face(3, 1, 20));
    run(follower, 1 / 60);
    expect(follower.weights[0]).toBeLessThan(0.15);
    run(follower, 0.5);
    expect(follower.weights[0]).toBeGreaterThan(0.99);
  });

  test('starts again when the time goes back', () => {
    const follower = new Follower(1);
    follower.drive(face(60, 1, 20));
    run(follower, 0.5);
    follower.drive(face(0, 0.2, -10));
    follower.step(1 / 60);
    expect(follower.weights[0]).toBeCloseTo(0.2, 6);
    expect(degrees(follower.turn)).toBeCloseTo(-10, 6);
    // Without a face at the new place, it does not hold the one from before.
    follower.drive(face(61, 1));
    follower.drive({ t: 1, w: null });
    follower.step(1 / 60);
    expect(follower.weights[0]).toBe(0);
  });

  test('says when there is nothing new to draw', () => {
    const follower = new Follower(1);
    expect(follower.step(1)).toBe(false);
    follower.drive(face(0, 0.5));
    expect(follower.step(1 / 60)).toBe(true);
    run(follower, 1);
    expect(follower.step(1 / 60)).toBe(false);
  });

  test('takes the short way between two rotations', () => {
    const follower = new Follower(1);
    follower.drive(face(0, 0, 10));
    run(follower, 1);
    const [x, y, z, w] = yaw(12);
    follower.drive({ t: 1, w: [0], q: [-x, -y, -z, -w], p: [0, 0, 0] });
    follower.step(1 / 60);
    expect(degrees(follower.turn)).toBeGreaterThan(10);
    expect(degrees(follower.turn)).toBeLessThan(12);
  });
});
