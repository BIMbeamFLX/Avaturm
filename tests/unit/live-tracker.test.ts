import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveFace, LiveTracker as Tracker } from '../../src/live/live-tracker';
import type { FromWorker, ToWorker } from '../../src/live/messages';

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
  postMessage(message: ToWorker, transfer: Transferable[]) {
    this.asked.push(message);
    if (message.type === 'look') expect(transfer).toEqual([message.picture]);
  }
  terminate() {
    this.terminated = true;
  }
  say(data: FromWorker) {
    this.onmessage?.({ data });
  }
  /** When the pictures came that it was given, in seconds. */
  get looked() {
    return this.asked.flatMap((m) => (m.type === 'look' ? [m.t] : []));
  }
  answer() {
    this.say({ type: 'face', frame: { t: this.looked.at(-1)!, w: null }, points: null });
  }
}

/** A video that shows a picture when it is told to. */
class FakeVideo {
  private callbacks = new Map<number, VideoFrameRequestCallback>();
  private last = 0;
  requestVideoFrameCallback(callback: VideoFrameRequestCallback) {
    this.callbacks.set(++this.last, callback);
    return this.last;
  }
  cancelVideoFrameCallback(id: number) {
    this.callbacks.delete(id);
  }
  show(ms: number, captureTime?: number) {
    const waiting = [...this.callbacks.values()];
    this.callbacks.clear();
    for (const callback of waiting) callback(ms, { captureTime } as VideoFrameCallbackMetadata);
  }
}

/** All pictures that were taken from the video, and whether they were given back. */
let taken: FakePicture[];
class FakePicture {
  closed = false;
  constructor() {
    taken.push(this);
  }
  close() {
    this.closed = true;
  }
}

let LiveTracker: typeof Tracker;
let video: FakeVideo;
let tracker: Tracker;
let faces: LiveFace[];
let failed: string[];
const worker = () => FakeWorker.all.at(-1)!;

beforeEach(async () => {
  FakeWorker.all = [];
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('location', { search: '' });
  vi.stubGlobal('document', { baseURI: 'http://localhost/' });
  vi.stubGlobal('VideoFrame', FakePicture);
  taken = [];
  ({ LiveTracker } = await import('../../src/live/live-tracker'));
  video = new FakeVideo();
  tracker = new LiveTracker(video as unknown as HTMLVideoElement);
  faces = [];
  failed = [];
  tracker.onface = (face) => faces.push(face);
  tracker.onfail = (reason) => failed.push(reason);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const ready = () => worker().say({ type: 'ready', lines: Uint16Array.of(0, 1) });

describe('LiveTracker', () => {
  it('loads the tracker at once and waits with the pictures until it is ready', () => {
    expect(worker().asked).toMatchObject([
      { type: 'start', modelUrl: 'http://localhost/models/face_landmarker.task', delegate: 'CPU' },
    ]);
    video.show(1000);
    video.show(1033);
    expect(worker().looked).toEqual([]);
    ready();
    expect(tracker.outline).toEqual(Uint16Array.of(0, 1));
    expect(worker().looked).toEqual([1.033]);
  });

  it('always takes the newest picture and skips those that came while it was busy', () => {
    ready();
    for (const ms of [1000, 1033, 1066, 1100]) video.show(ms);
    expect(worker().looked).toEqual([1]);
    worker().answer();
    expect(worker().looked).toEqual([1, 1.1]);
    worker().answer();
    // Nothing new has come, so it waits for the next one.
    expect(worker().looked).toEqual([1, 1.1]);
    video.show(1133);
    expect(worker().looked).toEqual([1, 1.1, 1.133]);
  });

  it('gives back every picture that nobody will look at', () => {
    for (const ms of [1000, 1033, 1066]) video.show(ms);
    expect(taken.map(({ closed }) => closed)).toEqual([true, true, false]);
    ready();
    // What the tracker gets, it gives back itself.
    video.show(1100);
    video.show(1133);
    expect(taken.map(({ closed }) => closed)).toEqual([true, true, false, true, false]);
    tracker.close();
    expect(taken.at(-1)!.closed).toBe(true);
    expect(tracker.pictures).toBe(5);
  });

  it('goes on when the browser has no picture to give', () => {
    ready();
    video.show(1000);
    video.show(1033);
    const none = () => {
      throw new Error('Invalid source state');
    };
    vi.stubGlobal('VideoFrame', vi.fn(none));
    expect(() => video.show(1066)).toThrow('Invalid source state');
    vi.stubGlobal('VideoFrame', FakePicture);
    // The one that waited is closed, and nobody can look at it.
    worker().answer();
    expect(worker().looked).toEqual([1]);
    video.show(1100);
    expect(worker().looked).toEqual([1, 1.1]);
  });

  it('knows when the tracker is loaded, also while a new one is', () => {
    expect(tracker.loaded).toBe(false);
    ready();
    expect(tracker.loaded).toBe(true);
    worker().onerror!({ message: 'x' });
    vi.advanceTimersByTime(1000);
    expect(FakeWorker.all).toHaveLength(2);
    expect(tracker.loaded).toBe(true);
    // The new one gets nothing before it is ready, either.
    video.show(2000);
    expect(worker().looked).toEqual([]);
    ready();
    expect(worker().looked).toEqual([2]);
  });

  it('says when the browser got the picture, if the browser tells it', () => {
    ready();
    video.show(1000, 991.5);
    video.show(1033);
    worker().answer();
    worker().answer();
    expect(faces.map((face) => face.taken)).toEqual([991.5, 1033]);
  });

  it('does not wait for ever for an answer', () => {
    ready();
    video.show(1000);
    vi.advanceTimersByTime(4999);
    expect(worker().terminated).toBe(false);
    vi.advanceTimersByTime(1);
    expect(worker().terminated).toBe(true);
    vi.advanceTimersByTime(1000);
    expect(FakeWorker.all).toHaveLength(2);
    // Only an open question has a limit. A webcam that is silent for a while has not.
    ready();
    video.show(8000);
    worker().answer();
    vi.advanceTimersByTime(60_000);
    expect(FakeWorker.all).toHaveLength(2);
  });

  it('starts again after a crash, each time a little later, and then gives up', () => {
    ready();
    video.show(1000);
    worker().say({ type: 'error', message: 'The browser lost its graphics driver.' });
    expect(worker().terminated).toBe(true);
    vi.advanceTimersByTime(999);
    expect(FakeWorker.all).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeWorker.all).toHaveLength(2);

    // To be loaded is not enough. Some fail with every picture.
    ready();
    worker().onerror?.({});
    vi.advanceTimersByTime(1999);
    expect(FakeWorker.all).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(FakeWorker.all).toHaveLength(3);
    expect(failed).toEqual([]);

    ready();
    worker().say({ type: 'error', message: 'No.' });
    expect(failed).toEqual(['No.']);
    vi.advanceTimersByTime(60_000);
    expect(FakeWorker.all).toHaveLength(3);
  });

  it('forgets old crashes as soon as it has seen a picture', () => {
    for (let i = 1; i <= 5; i++) {
      worker().say({ type: 'error', message: 'No.' });
      vi.advanceTimersByTime(1000);
      expect(FakeWorker.all).toHaveLength(i + 1);
      ready();
      video.show(1000 * i);
      worker().answer();
    }
    expect(failed).toEqual([]);
  });

  it('leaves nothing behind when it is closed', () => {
    ready();
    tracker.close();
    expect(worker().terminated).toBe(true);
    video.show(1000);
    expect(worker().looked).toEqual([]);

    const other = new LiveTracker(video as unknown as HTMLVideoElement);
    worker().say({ type: 'error', message: 'No.' });
    other.close();
    vi.advanceTimersByTime(60_000);
    expect(FakeWorker.all).toHaveLength(2);
  });
});
