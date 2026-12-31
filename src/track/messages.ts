import type { FrameBatch } from './live';

export type Delegate = 'GPU' | 'CPU';

export type ToWorker =
  /** Track the frames with from <= t < to. */
  | { type: 'start'; file: File; from: number; to: number; modelUrl: string; delegate: Delegate }
  /** Send the next picture. */
  | { type: 'look' };

export type FromWorker =
  | {
      type: 'info';
      width: number;
      height: number;
      delegate: Delegate;
      /** Index pairs into the outline points: the lines to draw. */
      lines: Uint16Array;
    }
  /** Every tracked frame, in order. */
  | { type: 'frames'; batch: FrameBatch }
  /** The picture of the last frame in the batches so far. */
  | { type: 'picture'; image: ImageBitmap; t: number }
  /** All frames, serialized for the track file. */
  | { type: 'done'; lines: Blob }
  | { type: 'error'; message: string };
