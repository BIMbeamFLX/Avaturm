import type { FromPictures, ToPictures } from './picture-worker';

/** Further behind than this, the worker may leave out pictures. */
const MAX_LAG_SECONDS = 0.5;
/** Wait this long after a picture that cannot be decoded before starting afresh. */
const RETRY_MS = 1000;

type Picture = Extract<FromPictures, { type: 'picture' }>;

/**
 * Shows the pictures of one file in step with a time that is given from outside. A worker prepares
 * them: in Firefox, decoding several videos on the page would freeze it.
 */
export class PictureFeed {
  private readonly worker = new Worker(new URL('./picture-worker.ts', import.meta.url), {
    type: 'module',
  });
  private readonly queue: Picture[] = [];
  /** Counts jumps. */
  private run = 0;
  /** The time in the file that is heard. */
  private now = 0;
  private retryAt = Infinity;

  /** `show` draws a picture at once; the picture is closed afterwards. */
  constructor(
    file: File,
    { width, height }: { width: number; height: number },
    private readonly show: (image: ImageBitmap, t: number) => void,
  ) {
    this.worker.onmessage = ({ data }: MessageEvent<FromPictures>) => this.receive(data);
    this.send({ type: 'load', file, width, height });
  }

  /** Show the picture of a moment and get ready to play from there. */
  open(time: number): void {
    this.drop();
    this.now = time;
    this.retryAt = Infinity;
    this.send({ type: 'open', run: ++this.run, time });
  }

  /** Call once per animation frame with the time in the file that is heard. */
  tick(time: number): void {
    this.now = time;
    if (performance.now() > this.retryAt) this.open(time);
    let due: Picture | undefined;
    while (this.queue[0] && this.queue[0].t <= time) {
      due?.image.close();
      due = this.queue.shift();
      this.send({ type: 'used', run: this.run });
    }
    if (!due) return;
    this.draw(due);
    if (time - due.t > MAX_LAG_SECONDS) this.send({ type: 'late', run: this.run, time });
  }

  close(): void {
    this.worker.terminate();
    this.drop();
  }

  private receive(news: FromPictures): void {
    const current = news.run === this.run;
    if (news.type === 'broken') {
      if (current) this.retryAt = performance.now() + RETRY_MS;
    } else if (current) {
      this.queue.push(news);
      // Nobody ticks before the speaker's start, and pictures may begin later than the sound. Until
      // then the first one is shown.
      this.tick(news.first ? Math.max(this.now, news.t) : this.now);
    } else if (news.first) {
      // While scrubbing, the picture of an older jump is better than none.
      this.draw(news);
    } else news.image.close();
  }

  private draw({ image, t }: Picture): void {
    this.show(image, t);
    image.close();
  }

  private drop(): void {
    for (const { image } of this.queue.splice(0)) image.close();
  }

  private send(message: ToPictures): void {
    this.worker.postMessage(message);
  }
}
