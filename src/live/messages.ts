import type { TrackFrame } from '../track/format';
import type { Delegate } from '../track/messages';

export type ToWorker =
  | { type: 'start'; modelUrl: string; delegate: Delegate }
  /** Find the face in this picture. `t` in seconds, rising. */
  | { type: 'look'; picture: VideoFrame; t: number };

export type FromWorker =
  /** The tracker is loaded. The outline of a face is drawn between these pairs of its points. */
  | { type: 'ready'; lines: Uint16Array }
  /** `points` are those of the outline, x and y in 0..65535 of the picture. */
  | { type: 'face'; frame: TrackFrame; points: Uint16Array | null }
  | { type: 'error'; message: string };
