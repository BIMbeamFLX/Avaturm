import { BLENDSHAPE_NAMES } from './blendshapes';
import { TRACK_FORMAT, TRACK_VERSION, trackFile } from './format';
import { LiveTrack, type Span } from './live';
import type { Delegate, FromWorker, ToWorker } from './messages';
import { MODEL_SHA256, TRACKER_VERSION } from './version';

/**
 * Several trackers share one video, each has a stretch of it. The length is fixed, so the result
 * does not depend on how many of them a machine can run.
 */
const STRETCH_SECONDS = 60;

/** How often one stretch is tried. A crash of the graphics driver takes tracker and decoder along. */
const ATTEMPTS = 3;
/** Every stretch loads the tracker again. So wait longer and longer for a network that has gone. */
const pauseAfter = (attempt: number) => 1000 * 3 ** attempt;

/**
 * The CPU is the default: integrated graphics, which browsers prefer on laptops, take three times
 * as long, and they cannot be shared by several trackers. `?delegate=GPU` is worth a try on others.
 */
export const delegate: Delegate =
  new URLSearchParams(location.search).get('delegate')?.toUpperCase() === 'GPU' ? 'GPU' : 'CPU';
export const modelUrl = new URL('models/face_landmarker.task', document.baseURI).href;

/** Turns the video of one speaker into a track. */
export class FaceTracking {
  step: 'waiting' | 'running' | 'done' | 'failed' = 'waiting';
  /** Why it has failed. */
  reason = '';
  /** The finished track file, and whether it has been saved. */
  result: Blob | null = null;
  saved = false;
  readonly track = new LiveTrack();
  /** The outline of a face is drawn between these pairs of its points. */
  outline: Uint16Array = new Uint16Array();

  onchange: () => void = () => {};
  onfail: (reason: string) => void = () => {};
  /** Receives what the first of the trackers is looking at. Null when nobody watches. */
  onpicture: ((image: ImageBitmap, t: number) => void) | null = null;

  private readonly stretches: Span[];
  private readonly lines: Blob[] = [];
  private readonly workers = new Map<number, Worker>();
  private readonly endings = new Set<() => void>();
  private started = 0;
  private info: (FromWorker & { type: 'info' }) | null = null;

  constructor(
    private readonly file: File,
    private readonly duration: number,
  ) {
    const count = Math.max(1, Math.ceil(duration / STRETCH_SECONDS));
    this.stretches = Array.from({ length: count }, (_, i) => ({
      from: i * STRETCH_SECONDS,
      to: i === count - 1 ? Infinity : (i + 1) * STRETCH_SECONDS,
    }));
  }

  /** Stretches that have been handed out, or Infinity when there is nothing left to do. */
  get begun(): number {
    const left = this.step !== 'failed' && this.started < this.stretches.length;
    return left ? this.started : Infinity;
  }

  /** Share 0..1 that has been tracked. */
  get progress(): number {
    if (this.step === 'done') return 1;
    const seconds = this.track.tracked.reduce((sum, { from, to }) => sum + to - from, 0);
    return Math.min(1, seconds / this.duration);
  }

  /** Track the next stretch. Resolves when that has ended, well or badly. */
  trackNext(): Promise<void> {
    const index = this.started++;
    const { promise, resolve } = Promise.withResolvers<void>();
    this.step = 'running';
    this.hire(index, resolve);
    this.onchange();
    return promise;
  }

  stop(): void {
    for (const end of [...this.endings]) end();
  }

  /** Put a worker on one stretch. */
  private hire(index: number, resolve: () => void, attempt = 1): void {
    const stretch = this.stretches[index]!;
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    this.workers.set(index, worker);
    let pause: ReturnType<typeof setTimeout> | undefined;
    const end = () => {
      clearTimeout(pause);
      worker.terminate();
      this.workers.delete(index);
      this.endings.delete(end);
      resolve();
    };
    this.endings.add(end);
    const tryAgain = (reason: string) => {
      this.track.forget(stretch);
      if (attempt === ATTEMPTS) return this.fail(reason);
      worker.terminate();
      pause = setTimeout(() => {
        this.endings.delete(end);
        this.hire(index, resolve, attempt + 1);
      }, pauseAfter(attempt));
      this.onchange();
    };
    worker.onerror = (e) => tryAgain(e.message || 'The tracker stopped.');
    worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
      switch (data.type) {
        case 'info':
          this.info = data;
          this.outline = data.lines;
          this.look();
          break;
        case 'frames':
          this.track.append(data.batch);
          break;
        case 'picture':
          this.onpicture?.(data.image, data.t);
          data.image.close();
          requestAnimationFrame(() => this.look());
          break;
        case 'done':
          this.track.join(stretch);
          this.lines[index] = data.lines;
          end();
          this.look();
          this.finish();
          break;
        case 'error':
          tryAgain(data.message);
          break;
      }
      this.onchange();
    };
    const job: ToWorker = { type: 'start', file: this.file, ...stretch, modelUrl, delegate };
    worker.postMessage(job);
  }

  /** Ask the tracker with the earliest stretch for its next picture. */
  private look(): void {
    const worker = this.workers.get(Math.min(...this.workers.keys()));
    const message: ToWorker = { type: 'look' };
    if (this.onpicture) worker?.postMessage(message);
  }

  private fail(reason: string): void {
    this.step = 'failed';
    this.reason = reason;
    this.stop();
    this.onfail(reason);
    this.onchange();
  }

  private finish(): void {
    if (!this.info || this.workers.size > 0 || this.started < this.stretches.length) return;
    if (this.track.frames === 0) {
      this.fail('None of its pictures can be decoded.');
      return;
    }
    const { width, height } = this.info;
    this.result = trackFile(
      {
        format: TRACK_FORMAT,
        version: TRACK_VERSION,
        source: {
          name: this.file.name,
          durationS: Number(this.duration.toFixed(6)),
          width,
          height,
        },
        tracker: {
          name: 'mediapipe-face-landmarker',
          version: TRACKER_VERSION,
          modelSha256: MODEL_SHA256,
          delegate: this.info.delegate,
        },
        blendshapes: [...BLENDSHAPE_NAMES],
      },
      this.lines,
    );
    this.step = 'done';
  }
}
