import { outlineLines, outlineOf } from '../track/outline';
import { createTracker, resultToFrame, type Tracker } from '../track/tracker';
import type { FromWorker, ToWorker } from './messages';

/** 1280 cost 10 ms more in Firefox and lost a small face in 89 of 200 pictures, 640 in 2. */
const LONG_SIDE = 640;

/** In between, because a browser may scale the picture, and the tracker would see a part of it. */
const canvas = new OffscreenCanvas(1, 1);
const context = canvas.getContext('2d', { alpha: false });
let tracker: Tracker;
/** Milliseconds. A time that does not rise would break the tracker for good. */
let last = 0;

const post = (message: FromWorker) => self.postMessage(message);

self.onmessage = async ({ data }: MessageEvent<ToWorker>) => {
  try {
    if (data.type === 'start') {
      tracker = await createTracker(data.modelUrl, data.delegate);
      post({ type: 'ready', lines: outlineLines() });
    } else {
      look(data.picture, data.t);
    }
  } catch (e) {
    post({ type: 'error', message: e instanceof Error ? e.message : String(e) });
  }
};

function look(picture: VideoFrame, t: number): void {
  if (!context) throw new Error('Could not create a 2D canvas.');
  const { displayWidth, displayHeight } = picture;
  const scale = Math.min(1, LONG_SIDE / Math.max(displayWidth, displayHeight));
  const [width, height] = [Math.round(displayWidth * scale), Math.round(displayHeight * scale)];
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  context.drawImage(picture, 0, 0, width, height);
  picture.close();

  last = Math.max(last + 1, t * 1000);
  const result = tracker.landmarker.detectForVideo(canvas, last);
  if (tracker.isBlind()) throw new Error('The browser lost its graphics driver.');
  const face = result.faceLandmarks[0];
  post({ type: 'face', frame: resultToFrame(t, result), points: face ? outlineOf(face) : null });
}
