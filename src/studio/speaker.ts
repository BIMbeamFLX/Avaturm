import { ALL_FORMATS, BlobSource, Input, type InputVideoTrack } from 'mediabunny';
import { PEAKS_PER_SECOND } from '../audio/format';
import type { WaveformPart } from '../audio/waveform-worker';
import { FaceTracking } from '../track/face-tracking';
import type { FaceView } from '../track/live';
import { PictureFeed } from '../video/picture-feed';
import { NATURAL, type VoiceSettings } from '../voice/settings';

/** No tile is wider than this, so larger pictures would only cost time. */
const PICTURE_WIDTH = 1280;

interface Media {
  picture: InputVideoTrack;
  duration: number;
  hasSound: boolean;
  width: number;
  height: number;
}

async function openMedia(file: File): Promise<Media> {
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
  if (!(await input.canRead())) throw new Error(`${file.name} is not a video.`);
  const picture = await input.getPrimaryVideoTrack();
  if (!picture) throw new Error(`${file.name} has no picture.`);
  if (!(await picture.canDecode())) {
    const codec = (await picture.getCodec()) ?? 'this kind of';
    throw new Error(`This browser cannot decode ${codec} video. ${file.name} was not added.`);
  }
  const sound = await input.getPrimaryAudioTrack();
  return {
    picture,
    duration: await input.computeDuration(),
    hasSound: sound !== null && (await sound.canDecode()),
    width: await picture.getDisplayWidth(),
    height: await picture.getDisplayHeight(),
  };
}

/** One person on the show: a video, the voice made from its sound, the track made of its face. */
export class Speaker {
  /** Seconds the video lasts. */
  readonly duration: number;
  readonly hasSound: boolean;
  /** Size of the video in pixels. */
  readonly width: number;
  readonly height: number;
  /** Seconds on the timeline at which the video starts. */
  offset = 0;
  voice: VoiceSettings = { ...NATURAL };
  muted = false;
  solo = false;
  readonly tracking: FaceTracking;
  /** Loudness 0..255 over the whole video. Fills up while the sound is read. */
  readonly peaks: Uint8Array;
  readonly canvas = document.createElement('canvas');
  /** Moment of the video that is on the canvas. */
  shownAt = 0;
  /** The tracker has got further, or has ended. */
  ontracking: () => void = () => {};
  /** More of the loudness is known. */
  onsound: () => void = () => {};

  private readonly feed: PictureFeed;
  private waveform: Worker | null = null;

  private constructor(
    readonly id: number,
    readonly colour: number,
    readonly file: File,
    public name: string,
    { picture, duration, hasSound, width, height }: Media,
  ) {
    this.duration = duration;
    this.hasSound = hasSound;
    this.width = width;
    this.height = height;
    const scale = Math.min(1, PICTURE_WIDTH / width);
    this.canvas.width = Math.round(width * scale);
    this.canvas.height = Math.round(height * scale);
    const context = this.canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('Could not create a 2D canvas.');
    this.feed = new PictureFeed(picture, (sample) => {
      sample.draw(context, 0, 0, this.canvas.width, this.canvas.height);
      this.shownAt = sample.timestamp;
    });
    this.peaks = new Uint8Array(Math.ceil(duration * PEAKS_PER_SECOND));

    this.tracking = new FaceTracking(file, duration);
    this.tracking.onpicture = (image, t) => {
      context.drawImage(image, 0, 0, this.canvas.width, this.canvas.height);
      this.shownAt = t;
    };
    this.tracking.onchange = () => {
      if (this.followsTracker && this.tracking.step !== 'running') this.seek(this.offset);
      this.ontracking();
    };
  }

  static async open(file: File, id: number, colour: number): Promise<Speaker> {
    const base = file.name.replace(/\.[^.]+$/, '');
    const name = base.charAt(0).toUpperCase() + base.slice(1);
    const speaker = new Speaker(id, colour, file, name, await openMedia(file));
    speaker.feed.open(0);
    speaker.readWaveform();
    return speaker;
  }

  /** The face on the canvas: null without a face, undefined while it is not tracked yet. */
  get face(): FaceView | null | undefined {
    return this.tracking.track.at(this.shownAt);
  }

  /** Until somebody moves the playhead, the canvas shows what the tracker is looking at. */
  get followsTracker(): boolean {
    return this.tracking.onpicture !== null;
  }

  /** Jump to a moment of the timeline. */
  seek(time: number): void {
    this.tracking.onpicture = null;
    this.feed.open(this.inFile(time));
  }

  /** Call once per animation frame while playing. */
  tick(time: number): void {
    if (time >= this.offset) this.feed.tick(this.inFile(time));
  }

  close(): void {
    this.tracking.stop();
    this.waveform?.terminate();
    this.feed.close();
  }

  private inFile(time: number): number {
    return Math.min(this.duration, Math.max(0, time - this.offset));
  }

  private readWaveform(): void {
    if (!this.hasSound) return;
    const worker = new Worker(new URL('../audio/waveform-worker.ts', import.meta.url), {
      type: 'module',
    });
    this.waveform = worker;
    worker.onmessage = ({ data }: MessageEvent<WaveformPart>) => {
      const room = Math.max(0, this.peaks.length - data.at);
      this.peaks.set(data.peaks.subarray(0, room), data.at);
      if (data.done) worker.terminate();
      this.onsound();
    };
    worker.postMessage(this.file);
  }
}
