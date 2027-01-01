import { VoiceChain } from '../voice/chain';
import { PitchShifter } from '../voice/pitch/shifter';
import { BLOCK, SAMPLE_RATE } from './format';
import type { Feed, PlayState, Status, ToFeeder, ToWorklet } from './messages';
import { Mixer } from './mixer';

/** TypeScript's DOM library does not know the inside of an audio worklet. */
declare const currentFrame: number;
declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, type: new () => AudioWorkletProcessor): void;

/** Blocks between two reports: about 40 ms. */
const REPORT_EVERY = 16;
/** Starting, stopping and jumping fade over 10 ms, so they do not click. */
const FADE_PER_FRAME = 1 / (0.01 * SAMPLE_RATE);
/** A start waits for this much sound. With less, a slow moment of the feeder is heard as a gap. */
const START_FRAMES = 0.1 * SAMPLE_RATE;
/** With less than this left, the sound fades out before it breaks off: the fade, and one block. */
const FADE_OUT_FRAMES = 0.01 * SAMPLE_RATE + BLOCK;

type Seek = Extract<ToWorklet, { type: 'seek' }>;

class StudioProcessor extends AudioWorkletProcessor {
  private mixer = new Mixer([]);
  private feed: MessagePort | null = null;
  private epoch = -1;
  private length = 0;
  private wanted = false;
  private jump: Seek | null = null;
  /** New files, and all that follows them, wait until the old sound has faded out. */
  private readonly held: ToWorklet[] = [];
  private gain = 0;
  private state: PlayState = 'paused';
  /** Frame of the context at which the mixer reached its position. */
  private reachedAt = 0;
  private blocks = 0;

  constructor() {
    super();
    this.port.onmessage = ({ data }: MessageEvent<ToWorklet>) => {
      if (data.type === 'open' || this.held.length > 0) this.held.push(data);
      else this.receive(data);
    };
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const [left, right] = outputs[0]!;
    if (!left || !right) return true;
    if (this.gain === 0) {
      while (this.held.length > 0) this.receive(this.held.shift()!);
      if (this.jump) this.seek(this.jump);
    }

    const wanted = this.wanted && !this.jump && this.held.length === 0;
    const needed = this.state === 'playing' ? FADE_OUT_FRAMES : START_FRAMES;
    const running = wanted && this.mixer.buffered() >= needed;
    let state: PlayState = wanted ? 'waiting' : 'paused';
    if (running || this.gain > 0) {
      const position = this.mixer.position;
      const heard = this.mixer.process(left, right);
      state = heard ? 'playing' : 'waiting';
      if (heard) this.reachedAt = currentFrame + BLOCK;
      // Silence while waiting must not use up the fade-in.
      if (heard || !running) this.fade(left, right, running ? 1 : 0);
      // While it fades out for a jump, the end that it reaches does not count.
      if (running && heard && position + BLOCK >= this.length) this.wanted = false;
    }

    const changed = state !== this.state;
    this.state = state;
    if (changed || ++this.blocks >= REPORT_EVERY) this.report();
    return true;
  }

  private receive(message: ToWorklet): void {
    switch (message.type) {
      case 'open':
        this.feed?.close();
        this.feed = message.feed;
        this.feed.onmessage = ({ data }: MessageEvent<Feed>) => this.fill(data);
        this.mixer = new Mixer(
          Array.from({ length: message.speakers }, () => new VoiceChain(new PitchShifter())),
        );
        break;
      case 'channels':
        message.channels.forEach((channel, i) => this.mixer.set(i, channel));
        break;
      case 'seek':
        this.jump = message;
        break;
      case 'play':
        this.wanted = message.on;
    }
  }

  private seek({ epoch, position, offsets, length }: Seek): void {
    this.jump = null;
    this.epoch = epoch;
    this.length = length;
    this.tellFeeder({ type: 'start', epoch, at: this.mixer.seek(position, offsets) });
    this.report();
  }

  private fill({ epoch, index, chunk }: Feed): void {
    if (epoch !== this.epoch) return;
    const queue = this.mixer.queue(index);
    if (chunk) queue.push(chunk);
    else queue.finish();
  }

  private tellFeeder(message: ToFeeder): void {
    this.feed?.postMessage(message);
  }

  private fade(left: Float32Array, right: Float32Array, target: number): void {
    if (this.gain === 1 && target === 1) return;
    for (let i = 0; i < left.length; i++) {
      this.gain =
        target > this.gain
          ? Math.min(target, this.gain + FADE_PER_FRAME)
          : Math.max(target, this.gain - FADE_PER_FRAME);
      left[i] = left[i]! * this.gain;
      right[i] = right[i]! * this.gain;
    }
  }

  private report(): void {
    this.blocks = 0;
    const status: Status = {
      epoch: this.epoch,
      state: this.state,
      position: this.mixer.position,
      at: this.reachedAt,
      peaks: this.mixer.takePeaks(),
    };
    this.port.postMessage(status);
    if (this.state !== 'paused') this.tellFeeder({ type: 'progress', at: this.mixer.nextFrames() });
  }
}

registerProcessor('studio', StudioProcessor);
