import { FaceLandmarker } from '@mediapipe/tasks-vision';
import { ALL_FORMATS, BlobSource, Input, VideoSampleSink } from 'mediabunny';
import { BLENDSHAPE_NAMES } from './blendshapes';
import { serializeTrack, TRACK_FORMAT, TRACK_VERSION, type TrackFrame } from './format';
import type { FromWorker, ToWorker } from './messages';
import { createTracker, MODEL_SHA256, resultToFrame, TRACKER_VERSION } from './tracker';

const PREVIEW_WIDTH = 960;
const PROGRESS_INTERVAL_MS = 100;

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<ToWorker>) => void) | null;
  postMessage(message: FromWorker, transfer?: Transferable[]): void;
};

let previewFree = true;

scope.onmessage = ({ data }) => {
  if (data.type === 'previewed') {
    previewFree = true;
    return;
  }
  run(data).catch((e: unknown) => {
    scope.postMessage({ type: 'error', message: e instanceof Error ? e.message : String(e) });
  });
};

async function run({ file, modelUrl, delegate: preferred }: ToWorker & { type: 'start' }) {
  using input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
  if (!(await input.canRead())) throw new Error('This file is not a supported video format.');
  const video = await input.getPrimaryVideoTrack();
  if (!video) throw new Error('This file has no video track.');
  if (!(await video.canDecode())) {
    const codec = (await video.getCodec()) ?? 'unknown';
    throw new Error(`This browser cannot decode the video codec "${codec}".`);
  }

  const width = await video.getDisplayWidth();
  const height = await video.getDisplayHeight();
  const durationS = await video.computeDuration();
  const { landmarker, delegate } = await createTracker(modelUrl, preferred);
  scope.postMessage({
    type: 'info',
    width,
    height,
    durationS,
    delegate,
    contours: Uint16Array.from(
      FaceLandmarker.FACE_LANDMARKS_CONTOURS.flatMap(({ start, end }) => [start, end]),
    ),
  });

  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new Error('Could not create a 2D canvas.');

  const frames: TrackFrame[] = [];
  const started = performance.now();
  let missed = 0;
  let lastT = -1;
  let lastProgress = 0;

  // Every frame is tracked. Only the preview skips frames when the screen is slower.
  for await (const sample of new VideoSampleSink(video).samples(0)) {
    const t = sample.timestamp;
    if (t <= lastT) {
      sample.close();
      continue;
    }
    lastT = t;
    sample.draw(context, 0, 0, width, height);
    sample.close();

    const result = landmarker.detectForVideo(canvas, t * 1000);
    const frame = resultToFrame(t, result);
    frames.push(frame);
    if (frame.w === null) missed++;

    if (previewFree) {
      previewFree = false;
      const points = result.faceLandmarks[0];
      const landmarks = points ? Float32Array.from(points.flatMap(({ x, y }) => [x, y])) : null;
      const image = await createImageBitmap(canvas, {
        resizeWidth: Math.min(PREVIEW_WIDTH, width),
      });
      scope.postMessage({ type: 'preview', image, frame, landmarks }, [image]);
    }
    const now = performance.now();
    if (now - lastProgress > PROGRESS_INTERVAL_MS) {
      lastProgress = now;
      scope.postMessage({ type: 'progress', frames: frames.length, missed, t });
      // Let the "previewed" message in; detection itself never yields.
      await new Promise((resolve) => setTimeout(resolve));
    }
  }
  landmarker.close();
  if (frames.length === 0) throw new Error('The video contains no frames.');

  const json = serializeTrack({
    format: TRACK_FORMAT,
    version: TRACK_VERSION,
    source: { name: file.name, durationS: Number(durationS.toFixed(6)), width, height },
    tracker: {
      name: 'mediapipe-face-landmarker',
      version: TRACKER_VERSION,
      modelSha256: MODEL_SHA256,
      delegate,
    },
    blendshapes: [...BLENDSHAPE_NAMES],
    frames,
  });
  scope.postMessage({
    type: 'done',
    json: new Blob([json], { type: 'application/json' }),
    frames: frames.length,
    missed,
    elapsedS: (performance.now() - started) / 1000,
  });
}
