import { ALL_FORMATS, BlobSource, Input } from 'mediabunny';
import { primarySound } from '../audio/decode';
import { PEAKS_PER_SECOND } from '../audio/format';
import type { WaveformNews } from '../audio/waveform-worker';
import { withIndex } from '../file/webm-index';
import { pictureAt } from '../track/clean';
import { FaceTracking } from '../track/face-tracking';
import type { FaceView } from '../track/live';
import { PictureFeed } from '../video/picture-feed';
import { NATURAL, type VoiceSettings } from '../voice/settings';
import { Puppet } from './puppet';

/** No tile is wider than this, so larger pictures would only cost time. */
const PICTURE_WIDTH = 1280;

interface Media {
  duration: number;
  hasSound: boolean;
  width: number;
  height: number;
}

async function openMedia(file: File): Promise<Media> {
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
  if (!(await input.canRead())) throw new Error('It is not a video.');
  const picture = await input.getPrimaryVideoTrack();
  if (!picture) throw new Error('It has no picture.');
  if (!(await picture.canDecode())) {
    const codec = (await picture.getCodec()) ?? 'this kind of';
    throw new Error(`This browser cannot decode ${codec} video.`);
  }
  return {
    duration: await input.computeDuration(),
    hasSound: (await primarySound(input)) !== null,
    width: await picture.getDisplayWidth(),
    height: await picture.getDisplayHeight(),
  };
}

/**
 * One person on the show: a video, the voice made from its sound, the track made of its face, and
 * the avatar that the track moves.
 */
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
  /** Voice or start have been changed since the last export. */
  edited = false;
  readonly tracking: FaceTracking;
  /** Loudness 0..255 over the whole video. Fills up while the sound is read. */
  readonly peaks: Uint8Array;
  readonly canvas = document.createElement('canvas');
  readonly puppet: Puppet;
  /** The avatar is seen, not the video. */
  acting = false;
  /** Moment of the video that is on the canvas, or that the avatar shows. */
  shownAt = 0;
  /** The tracker has got further, or has ended. */
  ontracking: () => void = () => {};
  /** More of the loudness is known. */
  onsound: () => void = () => {};
  /** The file cannot be read. It is tried again until it can. */
  ongone: () => void = () => {};
  /** So many seconds of the sound are missing in the file. */
  onhole: (seconds: number) => void = () => {};

  private readonly feed: PictureFeed;
  private waveform: Worker | null = null;
  /** The avatar is wanted, so the video rests. */
  private resting = false;

  private constructor(
    readonly id: number,
    readonly colour: number,
    readonly file: File,
    /** The same with an index. Everything is read from here. */
    readonly recording: File,
    public name: string,
    { duration, hasSound, width, height }: Media,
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
    const show = (image: ImageBitmap, t: number) => {
      context.drawImage(image, 0, 0, this.canvas.width, this.canvas.height);
      this.shownAt = t;
      if (!this.resting) this.acting = false;
    };
    this.feed = new PictureFeed(recording, this.canvas, show);
    this.peaks = new Uint8Array(Math.ceil(duration * PEAKS_PER_SECOND));

    this.tracking = new FaceTracking(recording, duration);
    this.puppet = new Puppet(this.tracking.track);
    this.tracking.onpicture = show;
    this.tracking.onchange = () => {
      if (this.followsTracker && this.tracking.step !== 'running') this.seek(this.offset);
      this.ontracking();
    };
  }

  static async open(file: File, name: string, id: number, colour: number): Promise<Speaker> {
    const recording = await withIndex(file);
    const speaker = new Speaker(id, colour, file, recording, name, await openMedia(recording));
    speaker.feed.open(0);
    speaker.readWaveform();
    return speaker;
  }

  /** The face of this moment: null without a face, undefined while it is not tracked yet. */
  get face(): FaceView | null | undefined {
    return this.tracking.track.at(this.shownAt);
  }

  /** Until somebody moves the playhead, what the tracker is looking at is shown. */
  get followsTracker(): boolean {
    return this.tracking.onpicture !== null;
  }

  /** Let the avatar be seen, or the video again as soon as it has the picture of this moment. */
  act(on: boolean, time: number): void {
    if (on === this.resting) return;
    this.resting = on;
    // The tracker goes on painting the canvas, whatever is seen.
    if (on || this.followsTracker) this.acting = on;
    if (!this.followsTracker) this.seek(time);
  }

  /** Jump to a moment of the timeline. */
  seek(time: number): void {
    this.tracking.onpicture = null;
    if (this.resting) this.tick(time);
    else this.feed.open(this.inFile(time));
  }

  /** Call once per animation frame with the playhead. */
  tick(time: number): void {
    if (this.acting && !this.followsTracker) {
      // Before the start and behind the end there is no face, so the avatar is at rest.
      this.shownAt = pictureAt(time) - this.offset;
    }
    if (!this.resting && time >= this.offset) this.feed.tick(this.inFile(time));
  }

  close(): void {
    this.tracking.stop();
    this.waveform?.terminate();
    this.feed.close();
    this.puppet.close();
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
    worker.onmessage = ({ data }: MessageEvent<WaveformNews>) => {
      if (data.type === 'gone') this.ongone();
      else if (data.type === 'end') {
        worker.terminate();
        if (data.lost > 0) this.onhole(data.lost);
      } else {
        const room = this.peaks.length - data.at;
        if (room > 0) this.peaks.set(data.peaks.subarray(0, room), data.at);
        this.onsound();
      }
    };
    worker.postMessage(this.recording);
  }
}
