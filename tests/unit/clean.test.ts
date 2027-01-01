import { describe, expect, test } from 'vitest';
import { BLENDSHAPE_NAMES, type BlendshapeName } from '../../src/track/blendshapes';
import { cleanFace, FPS, pictureAt } from '../../src/track/clean';
import { LiveTrack } from '../../src/track/live';
import { poseAngles } from '../../src/track/pose';

const JAW = BLENDSHAPE_NAMES.indexOf('jawOpen');

interface Face {
  weights?: Partial<Record<BlendshapeName, number>>;
  yaw?: number;
  pitch?: number;
  roll?: number;
}

/** A track with pictures at these times. `face` says what the tracker has seen, null for nobody. */
function trackOf(times: number[], face: (t: number) => Face | null, size = 1000): LiveTrack {
  const track = new LiveTrack();
  for (let i = 0; i < times.length; i += size) {
    const t = times.slice(i, i + size);
    const faces = t.map(face);
    track.append({
      t: Float64Array.from(t),
      seen: Uint8Array.from(faces, (f) => (f ? 1 : 0)),
      weights: Uint8Array.from(
        faces.flatMap((f) =>
          BLENDSHAPE_NAMES.map((name) => Math.round(255 * (f?.weights?.[name] ?? 0))),
        ),
      ),
      angles: Float32Array.from(faces.flatMap((f) => [f?.yaw ?? 0, f?.pitch ?? 0, f?.roll ?? 0])),
      points: new Uint16Array(2 * t.length),
    });
  }
  return track;
}
const times = (seconds: number, fps = 30) =>
  Array.from({ length: Math.round(seconds * fps) }, (_, i) => i / fps);
const jaw = (track: LiveTrack, time: number) => cleanFace(track, time).w[JAW]!;
const grid = (from: number, to: number) => times(to - from, FPS).map((t) => from + t);
const mean = (all: number[]) => all.reduce((sum, x) => sum + x, 0) / all.length;
/** How far values are from the middle of their neighbours. */
const trembling = (all: number[]) =>
  mean(all.slice(1, -1).map((x, i) => Math.abs(x - (all[i]! + all[i + 2]!) / 2)));

test('pictureAt finds the picture that is seen at a moment', () => {
  for (let n = 0; n < 1000; n++) {
    expect(pictureAt(n / FPS)).toBe(n / FPS);
    expect(pictureAt((n + 0.99) / FPS)).toBe(n / FPS);
  }
});

describe('cleanFace', () => {
  test('keeps a still face as it is, with the head turned to the same side', () => {
    const still = { weights: { jawOpen: 0.4, eyeBlinkLeft: 1 }, yaw: 25, pitch: -10, roll: 5 };
    const { w, q } = cleanFace(trackOf(times(4), () => still), 2);
    BLENDSHAPE_NAMES.forEach((name, i) =>
      expect(w[i]).toBeCloseTo({ jawOpen: 0.4, eyeBlinkLeft: 1 }[name as 'jawOpen'] ?? 0, 2),
    );
    const { yaw, pitch, roll } = poseAngles(q);
    [yaw, pitch, roll].forEach((x, i) => expect(x).toBeCloseTo([25, -10, 5][i]!, 4));
  });

  test('shuts an eye when the tracker sees it half shut', () => {
    const lids = (eyeBlinkLeft: number, eyeBlinkRight: number) => {
      const weights = { eyeBlinkLeft, eyeBlinkRight };
      const { w } = cleanFace(trackOf(times(4), () => ({ weights })), 2);
      return Object.keys(weights).map((name) => w[BLENDSHAPE_NAMES.indexOf(name as 'jawOpen')]!);
    };
    expect(lids(0.15, 0.55)).toEqual([0, 1]);
    expect(lids(0.35, 0.44)).toEqual([expect.closeTo(0.5, 1), expect.closeTo(0.8, 1)]);
  });

  test('takes out at least half of the trembling', () => {
    let seed = 1;
    const noise = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647 - 0.5;
    };
    const seen = new Map(times(6).map((t) => [t, { jaw: 0.3 + 0.03 * noise(), yaw: 2 * noise() }]));
    const track = trackOf([...seen.keys()], (t) => ({
      weights: { jawOpen: seen.get(t)!.jaw },
      yaw: seen.get(t)!.yaw,
    }));
    const moments = grid(1, 5);
    const raw = moments.map((t) => track.at(t + 1e-4)!);
    const clean = moments.map((t) => cleanFace(track, t));
    expect(trembling(clean.map(({ w }) => w[JAW]!))).toBeLessThan(
      trembling(raw.map(({ weights }) => weights[JAW]! / 255)) / 2,
    );
    expect(trembling(clean.map(({ q }) => poseAngles(q).yaw))).toBeLessThan(
      trembling(raw.map(({ yaw }) => yaw)) / 2,
    );
  });

  test('keeps a blink high and at its moment', () => {
    // 0.2 seconds, its highest point at 2 s.
    const blink = (t: number) => Math.max(0, 1 - Math.abs(t - 2) / 0.1);
    const track = trackOf(times(4), (t) => ({ weights: { jawOpen: blink(t) } }));
    expect(jaw(track, 2)).toBeGreaterThan(0.85);
    for (const aside of [1 / 30, 2 / 30, 0.1, 0.2]) {
      expect(jaw(track, 2 - aside)).toBeCloseTo(jaw(track, 2 + aside), 3);
    }
    expect(jaw(track, 2.3)).toBeLessThan(0.05);
  });

  test('makes even steps from pictures that come unevenly', () => {
    // A webcam: 25 pictures per second, every fifth one is missing, all a bit early or late.
    const uneven = times(6, 25)
      .filter((_, i) => i % 5 !== 3)
      .map((t, i) => t + 0.012 * Math.sin(7 * i) + 0.012);
    const track = trackOf(uneven, (t) => ({ weights: { jawOpen: t / 6 }, yaw: 10 * t }));
    for (const t of grid(1, 5)) {
      expect(jaw(track, t)).toBeCloseTo(t / 6, 2);
      expect(Math.abs(poseAngles(cleanFace(track, t).q).yaw - 10 * t)).toBeLessThan(0.3);
    }
  });

  test('bridges a short gap', () => {
    const track = trackOf(times(4), (t) =>
      t > 2 && t < 2.4 ? null : { weights: { jawOpen: t < 2.2 ? 0.2 : 0.6 } },
    );
    expect(jaw(track, 2)).toBeCloseTo(0.2, 1);
    expect(jaw(track, 2.2)).toBeCloseTo(0.4, 1);
    expect(jaw(track, 2.4)).toBeCloseTo(0.6, 1);
  });

  test('goes to rest in a long gap, and is back when the face is', () => {
    const track = trackOf(times(6), (t) =>
      t > 2 && t < 4 ? null : { weights: { jawOpen: 0.8 }, yaw: 30 },
    );
    for (const t of [2, 4]) expect(jaw(track, t)).toBeCloseTo(0.8, 2);
    for (const t of [2.31, 3, 3.69]) {
      const { w, q } = cleanFace(track, t);
      expect(Math.max(...w)).toBe(0);
      expect(Math.abs(q[3])).toBe(1);
    }
    // No jumps on the way.
    const way = grid(1.9, 4.1).map((t) => jaw(track, t));
    way.slice(1).forEach((x, i) => expect(Math.abs(x - way[i]!)).toBeLessThan(0.15));
  });

  test('is at rest where nothing is tracked', () => {
    const rest = { w: BLENDSHAPE_NAMES.map(() => 0), q: [0, 0, 0, 1] };
    expect(cleanFace(new LiveTrack(), 0)).toEqual(rest);
    const track = trackOf(times(2), () => ({ weights: { jawOpen: 1 } }));
    expect(cleanFace(track, 10)).toEqual(rest);
    expect(cleanFace(trackOf(times(2), () => null), 1)).toEqual(rest);
  });

  test('gives the same face, whatever was asked before and however the track has arrived', () => {
    const face = (t: number) =>
      Math.sin(9 * t) > 0.95 ? null : { weights: { jawOpen: Math.sin(5 * t) ** 2 }, roll: 9 * t };
    const moments = grid(0, 5);
    const [whole, parts] = [trackOf(times(5), face), trackOf(times(5), face, 7)];
    const forwards = moments.map((t) => cleanFace(whole, t));
    const backwards = moments.toReversed().map((t) => cleanFace(parts, t));
    expect(backwards.toReversed()).toEqual(forwards);
  });
});
