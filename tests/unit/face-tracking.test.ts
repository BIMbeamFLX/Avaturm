import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FaceTracking as Tracking } from '../../src/track/face-tracking';
import { parseTrack, serializeFrames } from '../../src/track/format';
import type { FromWorker, ToWorker } from '../../src/track/messages';

/** Stands in for the browser's worker and remembers what it was asked. */
class FakeWorker {
  static all: FakeWorker[] = [];
  onmessage: ((e: { data: FromWorker }) => void) | null = null;
  readonly asked: ToWorker[] = [];
  terminated = false;

  constructor() {
    FakeWorker.all.push(this);
  }
  postMessage(message: ToWorker) {
    this.asked.push(message);
  }
  terminate() {
    this.terminated = true;
  }
  get job() {
    return this.asked[0] as ToWorker & { type: 'start' };
  }
  say(data: FromWorker) {
    this.onmessage?.({ data });
  }
  /** Track two frames at the start of the stretch. */
  work() {
    const times = [this.job.from, this.job.from + 0.04];
    this.say({ type: 'info', width: 4, height: 3, delegate: 'CPU', lines: new Uint16Array() });
    this.say({
      type: 'frames',
      batch: {
        t: Float64Array.from(times),
        seen: new Uint8Array(2),
        weights: new Uint8Array(2),
        angles: new Float32Array(6),
        points: new Uint16Array(4),
      },
    });
    const lines = serializeFrames(times.map((t) => ({ t, w: null })));
    this.say({ type: 'done', lines: new Blob([lines]) });
  }
}

let FaceTracking: typeof Tracking;

beforeEach(async () => {
  FakeWorker.all = [];
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('location', { search: '' });
  vi.stubGlobal('document', { baseURI: 'http://localhost/' });
  ({ FaceTracking } = await import('../../src/track/face-tracking'));
});
afterEach(() => vi.unstubAllGlobals());

const file = new File(['x'], 'anna.mp4');

describe('FaceTracking', () => {
  it('covers the video with stretches of one minute', () => {
    const tracking = new FaceTracking(file, 150);
    for (let i = 0; i < 3; i++) void tracking.trackNext();
    expect(FakeWorker.all.map((w) => [w.job.from, w.job.to])).toEqual([
      [0, 60],
      [60, 120],
      [120, Infinity],
    ]);
    expect(tracking.begun).toBe(Infinity);
  });

  it('joins the stretches in order, whoever finishes first', async () => {
    const tracking = new FaceTracking(file, 150);
    const ends = [tracking.trackNext(), tracking.trackNext(), tracking.trackNext()];
    for (const i of [2, 0, 1]) {
      expect(tracking.step).toBe('running');
      FakeWorker.all[i]!.work();
    }
    await Promise.all(ends);
    expect(tracking.step).toBe('done');
    expect(tracking.progress).toBe(1);
    const track = parseTrack(await tracking.result!.text());
    expect(track.frames.map((f) => f.t)).toEqual([0, 0.04, 60, 60.04, 120, 120.04]);
    expect(track.source).toEqual({ name: 'anna.mp4', durationS: 150, width: 4, height: 3 });
    expect(FakeWorker.all.every((w) => w.terminated)).toBe(true);
  });

  it('stops everything when one stretch fails', async () => {
    const tracking = new FaceTracking(file, 600);
    const ends = [tracking.trackNext(), tracking.trackNext()];
    FakeWorker.all[1]!.say({ type: 'error', message: 'Broken file.' });
    await Promise.all(ends);
    expect([tracking.step, tracking.reason]).toEqual(['failed', 'Broken file.']);
    expect(FakeWorker.all.every((w) => w.terminated)).toBe(true);
    expect(tracking.begun).toBe(Infinity);
  });

  it('frees whoever waits when it is stopped', async () => {
    const tracking = new FaceTracking(file, 90);
    const end = tracking.trackNext();
    tracking.stop();
    await end;
    expect(FakeWorker.all[0]!.terminated).toBe(true);
  });

  it('asks only the earliest stretch for pictures, and only while somebody watches', () => {
    const tracking = new FaceTracking(file, 150);
    tracking.onpicture = () => {};
    for (let i = 0; i < 2; i++) void tracking.trackNext();
    const info = { type: 'info', width: 4, height: 3, delegate: 'CPU' } as const;
    FakeWorker.all[1]!.say({ ...info, lines: new Uint16Array() });
    expect(FakeWorker.all.map((w) => w.asked.length)).toEqual([2, 1]);
    tracking.onpicture = null;
    FakeWorker.all[0]!.say({ ...info, lines: new Uint16Array() });
    expect(FakeWorker.all.map((w) => w.asked.length)).toEqual([2, 1]);
  });
});
