import { describe, expect, it } from 'vitest';
import { type FrameBatch, LiveTrack } from '../../src/track/live';

/** Two shapes, one outline point. The weight names the frame. */
function batch(first: number, faces: boolean[], fps = 25): FrameBatch {
  return {
    t: Float64Array.from(faces, (_, i) => Number(((first + i) / fps).toFixed(6))),
    seen: Uint8Array.from(faces, (f) => (f ? 1 : 0)),
    weights: Uint8Array.from(faces.flatMap((_, i) => [first + i, 7])),
    angles: Float32Array.from(faces.flatMap((_, i) => [first + i, 2, 3])),
    points: Uint16Array.from(faces.flatMap((_, i) => [first + i, 9])),
  };
}

describe('LiveTrack', () => {
  // The second stretch arrives first, as it does with several trackers.
  const track = new LiveTrack();
  track.append(batch(100, [true, false]));
  track.append(batch(0, Array(10).fill(true)));
  track.append(batch(102, [false, true]));
  track.append(batch(10, [true, true, false, false, false, true, true, false]));
  track.append(batch(18, [false, true, true]));

  it('finds the frame that is on screen at a moment', () => {
    for (const n of [0, 1, 9, 10, 11, 15, 20, 100, 103]) {
      for (const inside of [0, 0.02, 0.039]) {
        const view = track.at(n / 25 + inside)!;
        expect([...view.weights]).toEqual([n, 7]);
        expect([...view.points]).toEqual([n, 9]);
        expect([view.yaw, view.pitch, view.roll]).toEqual([n, 2, 3]);
      }
    }
  });

  it('lists the faces of a stretch across batches, without the pictures that have none', () => {
    const faces = track.faces({ from: 9 / 25, to: 19 / 25 });
    expect(faces.map(({ t }) => Math.round(t * 25))).toEqual([9, 10, 11, 15, 16, 19]);
    expect(faces.map(({ weights, angles }) => [weights[0], weights.length, ...angles])).toEqual(
      [9, 10, 11, 15, 16, 19].map((n) => [n, 2, n, 2, 3]),
    );
    expect(track.faces({ from: 2, to: 3 })).toEqual([]);
    expect(track.faces({ from: -1, to: 0 }).length).toBe(1);
    expect(new LiveTrack().faces({ from: 0, to: 1 })).toEqual([]);
  });

  it('gives the same faces after a journey without the outlines', () => {
    const copy = new LiveTrack();
    for (const batch of structuredClone(track.moves)) copy.append(batch);
    const all = { from: 0, to: 5 };
    expect(copy.faces(all)).toEqual(track.faces(all));
    expect(copy.at(0)!.points).toHaveLength(0);
    expect(track.at(0)!.points).toHaveLength(2);
    expect(copy.centre).toEqual({ x: 0.5, y: 0.5 });
  });

  it('tells "no face" from "not tracked yet"', () => {
    expect(track.at(13 / 25)).toBeNull();
    expect(track.at(18 / 25)).toBeNull();
    expect(track.at(-0.1)).toBeUndefined();
    expect(track.at(2)).toBeUndefined();
    expect(track.at(30)).toBeUndefined();
    expect(new LiveTrack().at(0)).toBeUndefined();
  });

  it('knows which stretches are tracked and where the face was missing', () => {
    expect(track.frames).toBe(25);
    expect(track.tracked).toEqual([
      { from: 0, to: 20 / 25 },
      { from: 100 / 25, to: 103 / 25 },
    ]);
    expect(track.faceless).toEqual([
      { from: 12 / 25, to: 15 / 25 },
      { from: 17 / 25, to: 19 / 25 },
      { from: 101 / 25, to: 103 / 25 },
    ]);
  });

  it('knows where pictures are missing, at the start, in the middle and at the end', () => {
    const late = new LiveTrack();
    late.append(batch(100, [true]));
    expect(late.missing(5)).toEqual([{ from: 0, to: 4 }]);
    expect(track.missing(103 / 25 + 0.9)).toEqual([{ from: 20 / 25, to: 100 / 25 }]);
    expect(track.missing(10)).toEqual([
      { from: 20 / 25, to: 100 / 25 },
      { from: 103 / 25, to: 10 },
    ]);
  });

  it.each([24, 25, 29.97, 30, 60])('gives every picture its own face at %f fps', (fps) => {
    const steady = new LiveTrack();
    steady.append(batch(0, Array(250).fill(true), fps));
    for (let n = 0; n < 250; n++) expect(steady.at(n / fps)!.weights[0]).toBe(n);
  });

  it('gives the same answers after the batches of a stretch have been joined', () => {
    const joined = new LiveTrack();
    for (const first of [20, 0, 15, 10, 5]) {
      joined.append(batch(first, [true, false, true, false, true]));
    }
    const answers = () => [
      Array.from({ length: 30 }, (_, n) => joined.at(n / 25)),
      [...joined.tracked],
      [...joined.faceless],
      joined.frames,
      joined.centre,
    ];
    const before = structuredClone(answers());
    joined.join({ from: 5 / 25, to: 20 / 25 });
    joined.join({ from: 4, to: 5 });
    expect(structuredClone(answers())).toEqual(before);
    joined.forget({ from: 5 / 25, to: 20 / 25 });
    expect(joined.frames).toBe(10);
  });

  it('forgets a stretch that is tracked again', () => {
    const again = new LiveTrack();
    for (const first of [0, 10, 20]) again.append(batch(first, Array(10).fill(true)));
    again.forget({ from: 10 / 25, to: 20 / 25 });
    expect(again.frames).toBe(20);
    expect(again.at(19 / 25)).toBeUndefined();
    expect(again.at(20 / 25)).toBeDefined();
    again.append(batch(10, Array(10).fill(false)));
    expect(again.tracked).toEqual([{ from: 0, to: 29 / 25 }]);
    expect(again.at(19 / 25)).toBeNull();
  });

  it('knows where the face usually is, not where it has been once', () => {
    const moving = new LiveTrack();
    expect(moving.centre).toEqual({ x: 0.5, y: 0.5 });
    const at = (t: number, x: number, seen = 1): FrameBatch => ({
      ...batch(t, [seen === 1]),
      points: Uint16Array.of(x * 65535, 0.2 * 65535, x * 65535, 0.4 * 65535),
    });
    moving.append(at(0, 0.4));
    moving.append(at(1, 0.1, 0));
    moving.append(at(2, 0.95));
    moving.append(at(3, 1));
    moving.append(at(4, 0.42));
    moving.append(at(5, 0.38));
    expect(Math.abs(moving.centre.x - 0.42)).toBeLessThan(1 / 64);
    expect(Math.abs(moving.centre.y - 0.3)).toBeLessThan(1 / 64);
  });
});
