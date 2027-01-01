import { FaceLandmarker } from '@mediapipe/tasks-vision';
import { beforeEach, expect, it, vi } from 'vitest';
import { BLENDSHAPE_NAMES } from '../../src/track/blendshapes';
import { parseTrack, TRACK_FORMAT, TRACK_VERSION, trackFile } from '../../src/track/format';
import type { FromWorker } from '../../src/track/messages';

/** The first picture lies before the start of the video. */
const TIMES = Array.from({ length: 3000 }, (_, i) => (i - 1) * 0.04);
/** Every fiftieth picture is a key frame. */
const KEY = 50;
/** A face whose points all lie in different places. */
const FACE = {
  faceLandmarks: [Array.from({ length: 478 }, (_, n) => ({ x: n / 1000, y: 1 - n / 500, z: 0 }))],
  faceBlendshapes: [
    { categories: BLENDSHAPE_NAMES.map((categoryName) => ({ categoryName, score: 0 })) },
  ],
  facialTransformationMatrixes: [{ data: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -50, 1] }],
};
const NOBODY = { faceLandmarks: [], faceBlendshapes: [], facialTransformationMatrixes: [] };
/** What the tracker was given to look at, in milliseconds, and what it sees. */
let looked: number[] = [];
let sight: object = NOBODY;
/** Pictures at which the decoder stops, and how often each of them still does. */
let broken = new Map<number, number>();
let trouble = 'EncodingError';
/** The graphics driver goes down when a decoder stops. */
let driverFails = false;
let stops = 0;
/** Waiting is over at once here. How long it would have taken: */
let waited: number[] = [];
vi.stubGlobal('setTimeout', (then: () => void, ms = 0) => {
  waited.push(ms);
  setImmediate(then);
});

vi.mock('mediabunny', () => {
  const indexAt = (t: number) => TIMES.findLastIndex((time) => time <= t + 1e-9);
  const keyAt = (i: number) =>
    i < 0 ? null : { i: i - (i % KEY), timestamp: TIMES[i - (i % KEY)] };
  return {
    ALL_FORMATS: [],
    BlobSource: class {},
    Input: class {
      getPrimaryVideoTrack = async () => ({
        getDisplayWidth: async () => 64,
        getDisplayHeight: async () => 36,
      });
      [Symbol.dispose]() {}
    },
    EncodedPacketSink: class {
      getKeyPacket = async (t: number) => keyAt(indexAt(t));
      getFirstKeyPacket = async () => keyAt(0);
      getNextKeyPacket = async ({ i }: { i: number }) =>
        i + KEY < TIMES.length ? keyAt(i + KEY) : null;
    },
    VideoSampleSink: class {
      async *samples(from: number, to: number) {
        const first = Math.max(0, indexAt(from));
        for (let i = keyAt(first)!.i; i < TIMES.length && TIMES[i]! < to; i++) {
          const left = broken.get(i) ?? 0;
          if (left > 0) {
            broken.set(i, left - 1);
            stops++;
            throw new DOMException('Decoding error.', trouble);
          }
          if (i >= first) yield { timestamp: TIMES[i], draw() {}, close() {} };
        }
      }
    },
  };
});
vi.mock('../../src/track/tracker', async (original) => ({
  ...(await original<object>()),
  createTracker: async () => ({
    landmarker: {
      detectForVideo(_: unknown, ms: number) {
        looked.push(ms);
        return sight;
      },
      close() {},
    },
    delegate: 'CPU',
    isBlind: () => driverFails && stops > 0,
  }),
}));

const worker = { onmessage: (_: { data: unknown }) => {}, postMessage: (_: FromWorker) => {} };
vi.stubGlobal('self', worker);
vi.stubGlobal(
  'OffscreenCanvas',
  class {
    getContext = () => ({});
  },
);
await import('../../src/track/worker');

/** Track one stretch. */
function track(from: number, to: number): Promise<{ lines: Blob; sent: FromWorker[] }> {
  const sent: FromWorker[] = [];
  return new Promise((resolve, reject) => {
    worker.postMessage = (message) => {
      sent.push(message);
      if (message.type === 'done') resolve({ lines: message.lines, sent });
      if (message.type === 'error') reject(new Error(message.message));
    };
    worker.onmessage({ data: { type: 'start', file: new Blob(), from, to } });
  });
}

async function times(...stretches: [number, number][]): Promise<number[]> {
  const lines: Blob[] = [];
  for (const [from, to] of stretches) lines.push((await track(from, to)).lines);
  const head = {
    format: TRACK_FORMAT,
    version: TRACK_VERSION,
    source: { name: 'a.webm', durationS: 120, width: 64, height: 36 },
    tracker: { name: 't', version: '1', modelSha256: 'x', delegate: 'CPU' },
    blendshapes: [],
  } as const;
  const file = trackFile({ ...head, blendshapes: [] }, lines);
  return parseTrack(await file.text()).frames.map((frame) => frame.t);
}

const rounded = (pictures: readonly number[]) => pictures.map((t) => Number(t.toFixed(6)));

beforeEach(() => {
  [looked, sight, broken, trouble, waited] = [[], NOBODY, new Map(), 'EncodingError', []];
  [driverFails, stops] = [false, 0];
});

it('gives every picture to exactly one stretch', async () => {
  expect(await times([0, 60], [60, Infinity])).toEqual(rounded(TIMES.slice(1)));
});

it('starts a second before a stretch, so that the tracker has settled', async () => {
  await track(60, 61);
  expect(looked[0]).toBeCloseTo(59_000, 6);
});

it('joins the right points of the face', async () => {
  sight = FACE;
  const { sent } = await track(0, 0.1);
  const { lines } = sent.find((m) => m.type === 'info')!;
  const { points } = sent.find((m) => m.type === 'frames')!.batch;
  const at = (i: number) => [points[2 * i]! / 65535, points[2 * i + 1]! / 65535];
  const wanted = [
    ...FaceLandmarker.FACE_LANDMARKS_CONTOURS,
    ...FaceLandmarker.FACE_LANDMARKS_LEFT_IRIS,
    ...FaceLandmarker.FACE_LANDMARKS_RIGHT_IRIS,
  ].flatMap(({ start, end }) => [start, end]);
  expect(lines).toHaveLength(wanted.length);
  wanted.forEach((n, i) => {
    const { x, y } = FACE.faceLandmarks[0]![n]!;
    expect(at(lines[i]!)).toEqual([expect.closeTo(x, 3), expect.closeTo(Math.max(0, y), 3)]);
  });
});

it.each(['EncodingError', 'DataError'])('goes on behind damage that ends in a %s', async (name) => {
  trouble = name;
  for (const i of [0, 130, 131, 2999]) broken.set(i, Infinity);
  const good = (i: number) => i >= 50 && (i < 130 || i >= 150) && i < 2999;
  const expected = rounded(TIMES.filter((_, i) => good(i)));
  expect(await times([0, 60], [60, Infinity])).toEqual(expected);
  // The tracker never looks back.
  expect(looked.filter((ms) => ms < 59_000)).toEqual(
    looked.filter((ms) => ms < 59_000).toSorted((a, b) => a - b),
  );
});

it('loses nothing when the decoder has only crashed, and gives it time to come back', async () => {
  broken.set(130, 1);
  broken.set(700, 1);
  expect(await times([0, 60])).toEqual(rounded(TIMES.slice(1, 1501)));
  expect(waited.filter((ms) => ms >= 1000)).toEqual([3000, 3000]);
});

it('does not take a stretch for done whose end went down with the graphics driver', async () => {
  driverFails = true;
  for (let i = 1400; i < 1600; i++) broken.set(i, Infinity);
  await expect(track(0, 60)).rejects.toThrow('graphics driver');
});

it('does not take other troubles for damage', async () => {
  trouble = 'NotSupportedError';
  broken.set(130, 1);
  await expect(track(0, 60)).rejects.toThrow('Decoding error.');
});
