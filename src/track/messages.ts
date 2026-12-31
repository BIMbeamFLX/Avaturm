import type { TrackFrame } from './format';

export type Delegate = 'GPU' | 'CPU';

export type ToWorker =
  | { type: 'start'; file: File; modelUrl: string; delegate: Delegate }
  /** The last preview is on screen, send the next one. */
  | { type: 'previewed' };

export interface Preview {
  image: ImageBitmap;
  frame: TrackFrame;
  /** x, y pairs in 0..1 of the image, or null without a face. */
  landmarks: Float32Array | null;
}

export type FromWorker =
  | {
      type: 'info';
      width: number;
      height: number;
      durationS: number;
      delegate: Delegate;
      /** Landmark index pairs for the overlay lines. */
      contours: Uint16Array;
    }
  | ({ type: 'preview' } & Preview)
  | { type: 'progress'; frames: number; missed: number; t: number }
  | { type: 'done'; json: Blob; frames: number; missed: number; elapsedS: number }
  | { type: 'error'; message: string };
