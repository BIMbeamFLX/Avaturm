import { FaceLandmarker, type NormalizedLandmark } from '@mediapipe/tasks-vision';
import {
  ALL_FORMATS,
  BlobSource,
  type EncodedPacket,
  EncodedPacketSink,
  Input,
  type InputVideoTrack,
  type VideoSample,
} from 'mediabunny';
import { onlyDamage, packetBehind } from '../file/packets';
import { openPictures } from '../file/pictures';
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
/** Time for a graphics driver to come back before the decoder is tried again. */
const CRASH_PAUSE_MS = 3000;

/** The outline is drawn from these points only; the full mesh would be four times as much. */
const LINES = [
  ...FaceLandmarker.FACE_LANDMARKS_CONTOURS,
  ...FaceLandmarker.FACE_LANDMARKS_LEFT_IRIS,
  ...FaceLandmarker.FACE_LANDMARKS_RIGHT_IRIS,
];
const OUTLINE = [...new Set(LINES.flatMap(({ start, end }) => [start, end]))];

const post = (message: FromWorker, transfer: Transferable[] = []) =>
  self.postMessage(message, { transfer });

let pictureWanted = false;

self.onmessage = ({ data }: MessageEvent<ToWorker>) => {
  if (data.type === 'look') {
    pictureWanted = true;
    return;
  }
  run(data).catch((e: unknown) => {
    post({ type: 'error', message: e instanceof Error ? e.message : String(e) });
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
  post({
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
  // Through a transparent picture, the one before it would show.
  context.globalCompositeOperation = 'copy';

  const checkDriver = () => {
    if (isBlind()) throw new Error('The browser lost its graphics driver.');
  };

  const frames: TrackFrame[] = [];
  const outlines: (NormalizedLandmark[] | undefined)[] = [];
  let lastT = -1;
  let lastReport = 0;
  const report = () => {
    const batch = pack(frames.slice(frames.length - outlines.length), outlines);
    outlines.length = 0;
    post(
      { type: 'frames', batch },
      Object.values(batch).map((values) => values.buffer),
    );
  };

  for await (const sample of picturesOf(video, Math.max(0, from - RUN_UP), to)) {
    const t = sample.timestamp;
    if (t < 0 || t <= lastT) {
      sample.close();
      continue;
    }
    lastT = t;
    sample.draw(context, 0, 0, width, height);
    sample.close();

    const result = landmarker.detectForVideo(canvas, t * 1000);
    checkDriver();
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
      post({ type: 'picture', image, t }, [image]);
    }
    // Let messages in; detection itself never yields.
    await new Promise((resolve) => setTimeout(resolve));
  }
  // Decoders that went down with the driver have left a hole.
  checkDriver();
  landmarker.close();
  report();
  post({ type: 'done', lines: new Blob([serializeFrames(frames)]) });
}

/**
 * The pictures of a stretch. Where the file is damaged, those up to the next key frame are missing.
 * Some may come twice.
 */
async function* picturesOf(
  video: InputVideoTrack,
  from: number,
  to: number,
): AsyncGenerator<VideoSample> {
  let start = from;
  let last = from;
  let failedAt = -Infinity;
  while (start < to) {
    try {
      for await (const sample of (await openPictures(video)).samples(start, to)) {
        last = sample.timestamp;
        yield sample;
      }
    } catch (e) {
      const { name } = e as Error;
      // A damaged key frame is no key frame any more. Decoders call that a DataError.
      if (name === 'EncodingError' || name === 'DataError') {
        // Decoders crash, too. Only a place that fails twice is damaged.
        const crashed = last - failedAt >= 1;
        failedAt = last;
        if (crashed) {
          start = last;
          await new Promise((resolve) => setTimeout(resolve, CRASH_PAUSE_MS));
          continue;
        }
      } else if (await video.canDecode()) onlyDamage(e);
      else throw e;
    }
    // In some damaged files the pictures only seem to end.
    start = await nextKeyFrame(video, Math.max(start, last));
  }
}

/** When the first key frame behind a moment is shown, or never. */
async function nextKeyFrame(video: InputVideoTrack, time: number): Promise<number> {
  const packets = new EncodedPacketSink(video);
  const checked = { verifyKeyPackets: true };
  let next: EncodedPacket | null = null;
  try {
    const key =
      (await packets.getKeyPacket(time, checked)) ?? (await packets.getFirstKeyPacket(checked));
    next = key && (await packets.getNextKeyPacket(key, checked));
  } catch (e) {
    onlyDamage(e);
  }
  // Where the file is damaged, its reader may not get there. Or times begin anew in the middle.
  if (!next || next.timestamp <= time) next = await packetBehind(packets, time);
  // Files mark some pictures as key frames at which a browser cannot start.
  while (next && (await video.determinePacketType(next)) === 'delta') {
    next = await packetBehind(packets, next.timestamp);
  }
  return next?.timestamp ?? Infinity;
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
