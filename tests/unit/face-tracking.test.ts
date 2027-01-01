import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FaceTracking as Tracking } from '../../src/track/face-tracking';
import { parseTrack, serializeFrames } from '../../src/track/format';
import type { FromWorker, ToWorker } from '../../src/track/messages';

/** Stands in for the browser's worker and remembers what it was asked. */
class FakeWorker {
  static all: FakeWorker[] = [];
  onmessage: ((e: { data: FromWorker }) => void) | null = null;
  onerror: ((e: { message?: string }) => void) | null = null;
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
  /** Track some frames at the start of the stretch. */
  begin(times: number[]) {
    this.say({ type: 'info', width: 4, height: 3, delegate: 'CPU', lines: new Uint16Array() });
    this.say({
      type: 'frames',
      batch: {
        t: Float64Array.from(times),
        seen: new Uint8Array(times.length),
        weights: new Uint8Array(times.length),
        angles: new Float32Array(3 * times.length),
        points: new Uint16Array(2 * times.length),
      },
    });
  }
  /** Track two frames, and that is all. */
  work() {
    const times = [this.job.from, this.job.from + 0.04];
    this.begin(times);
    const lines = serializeFrames(times.map((t) => ({ t, w: null })));
    this.say({ type: 'done', lines: new Blob([lines]) });
  }
}

let FaceTracking: typeof Tracking;

beforeEach(async () => {
  FakeWorker.all = [];
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('location', { search: '' });
  vi.stubGlobal('document', { baseURI: 'http://localhost/' });
  ({ FaceTracking } = await import('../../src/track/face-tracking'));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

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

  it('stops everything when one stretch has failed three times', async () => {
    const tracking = new FaceTracking(file, 600);
    const reasons: string[] = [];
    tracking.onfail = (reason) => reasons.push(reason);
    const ends = [tracking.trackNext(), tracking.trackNext()];
    for (const i of [1, 2, 3]) {
      expect(tracking.step).toBe('running');
      FakeWorker.all[i]!.say({ type: 'error', message: 'Broken file.' });
      vi.runAllTimers();
    }
    await Promise.all(ends);
    expect(FakeWorker.all).toHaveLength(4);
    expect([tracking.step, tracking.reason]).toEqual(['failed', 'Broken file.']);
    expect(reasons).toEqual(['Broken file.']);
    expect(FakeWorker.all.every((w) => w.terminated)).toBe(true);
    expect(tracking.begun).toBe(Infinity);
  });

  it('starts a stretch again when its worker has failed', async () => {
    const tracking = new FaceTracking(file, 90);
    const ends = [tracking.trackNext(), tracking.trackNext()];
    const [first, second] = FakeWorker.all;
    first!.work();
    second!.begin([60, 60.04, 60.08]);
    second!.say({ type: 'error', message: 'The browser lost its graphics driver.' });
    expect(tracking.track.frames).toBe(2);
    expect(second!.terminated).toBe(true);
    expect(tracking.step).toBe('running');
    vi.runAllTimers();
    const again = FakeWorker.all[2]!;
    expect(again.job).toEqual(second!.job);
    again.work();
    await Promise.all(ends);
    expect(tracking.step).toBe('done');
    const track = parseTrack(await tracking.result!.text());
    expect(track.frames.map((f) => f.t)).toEqual([0, 0.04, 60, 60.04]);
  });

  it('outlives a network that is gone for some seconds', async () => {
    const tracking = new FaceTracking(file, 90);
    const ends = [tracking.trackNext(), tracking.trackNext()];
    FakeWorker.all[1]!.onerror!({});
    // The other one ends in the meantime. That does not finish the track.
    FakeWorker.all[0]!.work();
    vi.advanceTimersByTime(1500);
    expect([FakeWorker.all.length, tracking.step]).toEqual([2, 'running']);
    vi.advanceTimersByTime(1500);
    FakeWorker.all[2]!.onerror!({});
    vi.advanceTimersByTime(8999);
    expect(FakeWorker.all).toHaveLength(3);
    vi.advanceTimersByTime(1);
    FakeWorker.all[3]!.work();
    await Promise.all(ends);
    expect(tracking.step).toBe('done');
  });

  it.each(['works', 'waits'])(
    'frees whoever waits for it when it is stopped while it %s',
    async (now) => {
      const tracking = new FaceTracking(file, 90);
      const end = tracking.trackNext();
      if (now === 'waits') FakeWorker.all[0]!.say({ type: 'error', message: 'No network.' });
      tracking.stop();
      await end;
      vi.runAllTimers();
      expect(FakeWorker.all.map((w) => w.terminated)).toEqual([true]);
    },
  );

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
