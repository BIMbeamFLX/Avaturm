import { FaceLandmarker, type NormalizedLandmark } from '@mediapipe/tasks-vision';
import { ALL_FORMATS, BlobSource, Input, VideoSampleSink } from 'mediabunny';
import { BLENDSHAPE_NAMES } from './blendshapes';
import { serializeFrames, type TrackFrame } from './format';
import type { FrameBatch } from './live';
import type { FromWorker, ToWorker } from './messages';
import { poseAngles } from './pose';
import { createTracker, resultToFrame } from './tracker';

/**
 * The tracker smooths over time and needs a moment to settle. It starts this many seconds before
 * its stretch, so the face does not jump where two stretches meet.
 */
const RUN_UP = 1;
const PICTURE_WIDTH = 960;
const REPORT_INTERVAL_MS = 100;

/** The outline is drawn from these points only; the full mesh would be four times as much. */
const LINES = [
  ...FaceLandmarker.FACE_LANDMARKS_CONTOURS,
  ...FaceLandmarker.FACE_LANDMARKS_LEFT_IRIS,
  ...FaceLandmarker.FACE_LANDMARKS_RIGHT_IRIS,
];
const OUTLINE = [...new Set(LINES.flatMap(({ start, end }) => [start, end]))];

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<ToWorker>) => void) | null;
  postMessage(message: FromWorker, transfer?: Transferable[]): void;
};

let pictureWanted = false;

scope.onmessage = ({ data }) => {
  if (data.type === 'look') {
    pictureWanted = true;
    return;
  }
  run(data).catch((e: unknown) => {
    scope.postMessage({ type: 'error', message: e instanceof Error ? e.message : String(e) });
  });
};

async function run(job: ToWorker & { type: 'start' }) {
  const { file, from, to } = job;
  using input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
  const video = await input.getPrimaryVideoTrack();
  if (!video) throw new Error('This file has no video track.');
  const width = await video.getDisplayWidth();
  const height = await video.getDisplayHeight();
  const { landmarker, delegate, isBlind } = await createTracker(job.modelUrl, job.delegate);
  scope.postMessage({
    type: 'info',
    width,
    height,
    delegate,
    lines: Uint16Array.from(
      LINES.flatMap(({ start, end }) => [OUTLINE.indexOf(start), OUTLINE.indexOf(end)]),
    ),
  });

  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new Error('Could not create a 2D canvas.');

  const frames: TrackFrame[] = [];
  const outlines: (NormalizedLandmark[] | undefined)[] = [];
  let lastT = -1;
  let lastReport = 0;
  const report = () => {
    const batch = pack(frames.slice(frames.length - outlines.length), outlines);
    outlines.length = 0;
    scope.postMessage(
      { type: 'frames', batch },
      Object.values(batch).map((values) => values.buffer),
    );
  };

  for await (const sample of new VideoSampleSink(video).samples(Math.max(0, from - RUN_UP), to)) {
    const t = sample.timestamp;
    if (t < 0 || t <= lastT) {
      sample.close();
      continue;
    }
    lastT = t;
    sample.draw(context, 0, 0, width, height);
    sample.close();

    const result = landmarker.detectForVideo(canvas, t * 1000);
    if (isBlind()) throw new Error('The browser lost its graphics driver.');
    if (t < from) continue;
    frames.push(resultToFrame(t, result));
    outlines.push(result.faceLandmarks[0]);

    const now = performance.now();
    if (now - lastReport < REPORT_INTERVAL_MS && !pictureWanted) continue;
    lastReport = now;
    report();
    if (pictureWanted) {
      pictureWanted = false;
      const image = await createImageBitmap(canvas, {
        resizeWidth: Math.min(PICTURE_WIDTH, width),
      });
      scope.postMessage({ type: 'picture', image, t }, [image]);
    }
    // Let messages in; detection itself never yields.
    await new Promise((resolve) => setTimeout(resolve));
  }
  landmarker.close();
  report();
  scope.postMessage({ type: 'done', lines: new Blob([serializeFrames(frames)]) });
}

function pack(
  frames: readonly TrackFrame[],
  outlines: readonly (NormalizedLandmark[] | undefined)[],
): FrameBatch {
  const count = frames.length;
  const batch = {
    t: new Float64Array(count),
    seen: new Uint8Array(count),
    weights: new Uint8Array(count * BLENDSHAPE_NAMES.length),
    angles: new Float32Array(count * 3),
    points: new Uint16Array(count * OUTLINE.length * 2),
  };
  frames.forEach((frame, i) => {
    batch.t[i] = frame.t;
    const outline = outlines[i];
    if (frame.w === null || !outline) return;
    batch.seen[i] = 1;
    batch.weights.set(
      frame.w.map((w) => Math.round(w * 255)),
      i * BLENDSHAPE_NAMES.length,
    );
    const { yaw, pitch, roll } = poseAngles(frame.q);
    batch.angles.set([yaw, pitch, roll], i * 3);
    const unit = (v: number) => Math.round(65535 * Math.min(1, Math.max(0, v)));
    batch.points.set(
      OUTLINE.flatMap((n) => [unit(outline[n]!.x), unit(outline[n]!.y)]),
      i * OUTLINE.length * 2,
    );
  });
  return batch;
}
