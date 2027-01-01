import type { ChannelSettings } from './mixer';
import type { PcmChunk } from './timeline';

/** Page to audio worklet. Positions, offsets and lengths are frames at 48 kHz. */
export type ToWorklet =
  | { type: 'open'; speakers: number; feed: MessagePort }
  | { type: 'channels'; channels: ChannelSettings[] }
  | { type: 'seek'; epoch: number; position: number; offsets: number[]; length: number }
  | { type: 'play'; on: boolean };

export type PlayState = 'paused' | 'waiting' | 'playing';

/** Audio worklet to page. */
export interface Status {
  /** Number of the last seek that has been carried out. */
  epoch: number;
  state: PlayState;
  /** The next timeline frame, and the frame of the audio context at which its turn came. */
  position: number;
  at: number;
  /** Peaks since the last status, per speaker and for the sum. */
  peaks: { channels: number[]; master: number };
}

/** Page to feeder. */
export interface OpenFiles {
  files: Blob[];
  port: MessagePort;
}

/** Feeder to page. */
export type FeederNews =
  /** It is ready for the first jump. */
  | { type: 'open' }
  /** The file with this index cannot be read. It is silent until it can be read again. */
  | { type: 'gone'; index: number };

/** Audio worklet to feeder. `at` holds the next frame needed, per file. */
export type ToFeeder =
  { type: 'start'; epoch: number; at: number[] } | { type: 'progress'; at: number[] };

/** Feeder to audio worklet. Without a chunk, the file has ended. */
export interface Feed {
  epoch: number;
  index: number;
  chunk?: PcmChunk;
}
