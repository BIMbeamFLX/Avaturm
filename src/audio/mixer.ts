import type { VoiceChain } from '../voice/chain';
import type { VoiceSettings } from '../voice/settings';
import { BLOCK, SAMPLE_RATE } from './format';
import { Limiter } from './limiter';
import { PcmQueue } from './pcm-queue';

/** While it warms up, the mixer runs this many blocks per call. Nothing is heard meanwhile. */
const WARMUP_BLOCKS_PER_CALL = 8;
const FADE_PER_BLOCK = BLOCK / (0.01 * SAMPLE_RATE);

export interface ChannelSettings {
  voice: VoiceSettings;
  audible: boolean;
  /** Timeline frame at which the file starts. */
  offset: number;
}

class Channel {
  readonly queue = new PcmQueue();
  audible = true;
  offset = 0;
  gain = 1;
  /** Loudest sample since the last look at the meter, before mute and solo. */
  peak = 0;

  constructor(readonly chain: VoiceChain) {}
}

/**
 * Plays all speakers on one timeline, sample by sample, so they cannot drift apart. The playing
 * studio and the export run this same class and therefore sound the same.
 *
 * The voices are late by a fixed latency. The mixer reads ahead by exactly that much: the block it
 * returns belongs to `position`, and lips stay in sync.
 */
export class Mixer {
  /** Timeline frame of the next block that will be heard. */
  position = 0;
  peak = 0;

  private readonly channels: Channel[];
  private readonly limiter = new Limiter();
  private readonly latency: number;
  private readonly warmupBlocks: number;
  private readonly left = new Float32Array(BLOCK);
  private readonly right = new Float32Array(BLOCK);
  private feed = 0;

  constructor(chains: readonly VoiceChain[]) {
    this.channels = chains.map((chain) => new Channel(chain));
    this.latency = Math.max(0, ...chains.map((c) => c.latency)) + Limiter.LATENCY;
    if (chains.some((c) => c.latency + Limiter.LATENCY !== this.latency)) {
      throw new Error('all voices need the same latency');
    }
    const warmup = Math.max(0, ...chains.map((c) => c.warmup));
    this.warmupBlocks = Math.ceil((this.latency + warmup) / BLOCK);
    this.seek(0);
  }

  queue(index: number): PcmQueue {
    return this.channel(index).queue;
  }

  set(index: number, { voice, audible, offset }: ChannelSettings): void {
    const channel = this.channel(index);
    channel.chain.set(voice);
    channel.audible = audible;
    channel.offset = offset;
  }

  /** First frame of a file that is needed to play from a timeline position. */
  firstFrameNeeded(index: number, position: number): number {
    const from = position + this.latency - this.warmupBlocks * BLOCK;
    return Math.max(0, from - this.channel(index).offset);
  }

  /** Jump. The queues must be restarted and filled from firstFrameNeeded() on. */
  seek(position: number): void {
    this.position = position;
    this.feed = position + this.latency - this.warmupBlocks * BLOCK;
    this.limiter.reset();
    for (const channel of this.channels) {
      channel.chain.reset();
      channel.gain = channel.audible ? 1 : 0;
      channel.peak = 0;
    }
  }

  /**
   * Fill one block. Returns false, with silence, while it warms up or waits for audio; the
   * position stands still then, for all speakers together.
   */
  process(left: Float32Array, right: Float32Array): boolean {
    for (let i = 0; i < WARMUP_BLOCKS_PER_CALL; i++) {
      left.fill(0);
      right.fill(0);
      const end = this.feed + BLOCK;
      if (!this.channels.every((c) => c.queue.has(end - c.offset))) return false;
      this.mix(left, right);
      this.feed = end;
      if (end - this.latency > this.position) {
        this.position += BLOCK;
        return true;
      }
    }
    left.fill(0);
    right.fill(0);
    return false;
  }

  /** Peaks since the last call, per speaker and for the sum. */
  takePeaks(): { channels: number[]; master: number } {
    const peaks = { channels: this.channels.map((c) => c.peak), master: this.peak };
    for (const channel of this.channels) channel.peak = 0;
    this.peak = 0;
    return peaks;
  }

  private channel(index: number): Channel {
    const channel = this.channels[index];
    if (!channel) throw new Error(`no channel ${index}`);
    return channel;
  }

  private mix(outLeft: Float32Array, outRight: Float32Array): void {
    const { left, right } = this;
    for (const channel of this.channels) {
      channel.queue.read(this.feed - channel.offset, left, right);
      channel.chain.process(left, right);
      const target = channel.audible ? 1 : 0;
      const before = channel.gain;
      channel.gain += Math.max(-FADE_PER_BLOCK, Math.min(FADE_PER_BLOCK, target - before));
      const step = (channel.gain - before) / BLOCK;
      for (let i = 0; i < BLOCK; i++) {
        const l = left[i]!;
        const r = right[i]!;
        channel.peak = Math.max(channel.peak, Math.abs(l), Math.abs(r));
        const g = before + step * (i + 1);
        outLeft[i] = outLeft[i]! + l * g;
        outRight[i] = outRight[i]! + r * g;
      }
    }
    this.limiter.process(outLeft, outRight);
    for (let i = 0; i < BLOCK; i++) {
      this.peak = Math.max(this.peak, Math.abs(outLeft[i]!), Math.abs(outRight[i]!));
    }
  }
}
