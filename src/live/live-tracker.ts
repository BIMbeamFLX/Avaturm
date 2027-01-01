import { delegate, modelUrl } from '../track/face-tracking';
import type { TrackFrame } from '../track/format';
import type { FromWorker, ToWorker } from './messages';

/** The face in one picture of the webcam. */
export interface LiveFace {
  frame: TrackFrame;
  /** Points of the outline, or null without a face. */
  points: Uint16Array | null;
  /** When the browser got the picture, on the clock of performance.now(). */
  taken: number;
}

/** How often in a row the tracker may fail. */
const ATTEMPTS = 3;
/** A graphics driver needs time to come back. */
const PAUSE_MS = 1000;
/** A tracker that hangs says nothing. The slowest first picture so far took 3.3 s. */
const PATIENCE_MS = 5000;

/**
 * Finds the face in what a video shows right now. It always takes the newest picture. Those that
 * come while it is busy are skipped, so a slow computer shows fewer pictures, but not older ones.
 */
export class LiveTracker {
  onface: (face: LiveFace) => void = () => {};
  onfail: (reason: string) => void = () => {};
  /** The first time, 15 MB have to be loaded. */
  loaded = false;
  /** The outline of a face is drawn between these pairs of its points. */
  outline: Uint16Array = new Uint16Array();
  /** How many pictures the video has shown. */
  pictures = 0;

  private worker!: Worker;
  private idle = false;
  /** The newest picture, unless the tracker has got it already. */
  private waiting: { picture: VideoFrame; t: number; taken: number } | null = null;
  private taken = 0;
  private failures = 0;
  /** Runs while the tracker is busy, or until the next one is started. */
  private timer: ReturnType<typeof setTimeout> | undefined;
  private request = 0;

  constructor(private readonly video: HTMLVideoElement) {
    this.hire();
    this.watch();
  }

  close(): void {
    this.video.cancelVideoFrameCallback(this.request);
    clearTimeout(this.timer);
    this.waiting?.picture.close();
    this.worker.terminate();
  }

  private hire(): void {
    const worker = new Worker(new URL('./live-worker.ts', import.meta.url), { type: 'module' });
    this.worker = worker;
    worker.onerror = (e) => this.replace(e.message || 'It crashed.');
    worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
      if (data.type === 'error') {
        this.replace(data.message);
        return;
      }
      clearTimeout(this.timer);
      const { taken } = this;
      // First the next picture, then the work with this one.
      this.idle = true;
      this.look();
      if (data.type === 'ready') {
        this.loaded = true;
        this.outline = data.lines;
      } else {
        this.failures = 0;
        this.onface({ frame: data.frame, points: data.points, taken });
      }
    };
    this.send({ type: 'start', modelUrl, delegate });
  }

  private replace(reason: string): void {
    this.worker.terminate();
    clearTimeout(this.timer);
    this.idle = false;
    if (++this.failures === ATTEMPTS) this.onfail(reason);
    else this.timer = setTimeout(() => this.hire(), PAUSE_MS * this.failures);
  }

  private watch(): void {
    this.request = this.video.requestVideoFrameCallback((now, { captureTime }) => {
      this.watch();
      this.pictures++;
      this.waiting?.picture.close();
      // Chromium may have none to give for a moment. Then no closed one must be left here.
      this.waiting = null;
      const picture = new VideoFrame(this.video);
      this.waiting = { picture, t: now / 1000, taken: captureTime ?? now };
      this.look();
    });
  }

  /** Hand over the newest picture, as soon as there is one and the tracker has time for it. */
  private look(): void {
    if (!this.idle || !this.waiting) return;
    const { picture, t, taken } = this.waiting;
    this.waiting = null;
    this.idle = false;
    this.taken = taken;
    this.timer = setTimeout(() => this.replace('It did not answer.'), PATIENCE_MS);
    this.send({ type: 'look', picture, t }, [picture]);
  }

  private send(message: ToWorker, transfer: Transferable[] = []): void {
    this.worker.postMessage(message, transfer);
  }
}
