import { type InputVideoTrack, type VideoSample, VideoSampleSink } from 'mediabunny';

/** Decoded pictures that wait here, on top of the few the sink keeps. */
const AHEAD = 3;
/** Further behind than this, starting afresh beats decoding all pictures between. */
const MAX_LAG_SECONDS = 1;
/** Wait this long after a picture that could not be decoded before starting afresh. */
const RETRY_MS = 1000;

/** Decodes the pictures of one file in step with a time that is given from outside. */
export class PictureFeed {
  private readonly sink: VideoSampleSink;
  private iterator: AsyncGenerator<VideoSample, void, unknown> | null = null;
  private readonly queue: VideoSample[] = [];
  private wake = () => {};
  private run = 0;
  /** Time to open next. Newer requests replace older ones that did not start yet. */
  private wanted: number | null = null;
  private opening: Promise<void> | null = null;
  private retryAt = Infinity;

  /** `show` draws a picture at once; the picture is closed afterwards. */
  constructor(
    track: InputVideoTrack,
    private readonly show: (picture: VideoSample) => void,
  ) {
    this.sink = new VideoSampleSink(track);
  }

  /** Show the picture of a moment and get ready to play from there. */
  open(time: number): void {
    this.wanted = time;
    // A picture that cannot be decoded is skipped. The tracker reports broken files.
    this.opening ??= this.openWanted()
      .catch(() => {})
      .finally(() => {
        this.opening = null;
      });
  }

  /** Call once per animation frame with the time in the file that is heard. */
  tick(time: number): void {
    if (this.opening) return;
    if (performance.now() > this.retryAt) this.open(time);
    let due: VideoSample | undefined;
    while (this.queue[0] && this.queue[0].timestamp <= time) {
      due?.close();
      due = this.queue.shift();
    }
    if (!due) return;
    const lag = time - due.timestamp - due.duration;
    this.draw(due);
    this.wake();
    if (lag > MAX_LAG_SECONDS) this.open(time);
  }

  close(): void {
    this.run++;
    this.wanted = null;
    void this.iterator?.return();
    this.iterator = null;
    for (const picture of this.queue.splice(0)) picture.close();
    this.wake();
  }

  /** One decoder at a time: a decode that has started ends before the next one starts. */
  private async openWanted(): Promise<void> {
    while (this.wanted !== null) {
      const time = this.wanted;
      this.close();
      this.retryAt = Infinity;
      const { run } = this;
      const iterator = this.sink.samples(time);
      this.iterator = iterator;
      const { value: first } = await iterator.next();
      if (run !== this.run) {
        first?.close();
        return;
      }
      if (first && first.timestamp <= time) this.draw(first);
      else if (first) this.queue.push(first);
      if (this.wanted !== null) continue;
      this.pump(run, iterator).catch(() => {
        if (run === this.run) this.retryAt = performance.now() + RETRY_MS;
      });
    }
  }

  private async pump(run: number, iterator: AsyncIterable<VideoSample>): Promise<void> {
    for await (const picture of iterator) {
      if (run !== this.run) return picture.close();
      this.queue.push(picture);
      while (this.queue.length >= AHEAD) {
        await new Promise<void>((resolve) => {
          this.wake = resolve;
        });
        if (run !== this.run) return;
      }
    }
  }

  private draw(picture: VideoSample): void {
    this.show(picture);
    picture.close();
  }
}
