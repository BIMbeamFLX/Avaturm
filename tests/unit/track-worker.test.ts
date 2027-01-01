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
/** Pictures at which the decoder or the reader of the file stops, and how often each still does. */
let broken = new Map<number, number>();
let trouble = 'EncodingError';
/** A picture that the file calls a key frame, although nobody can start there. */
let falseKey = -1;
/** The times of the file begin anew behind each key frame. */
let beginsAnew = false;
/** The browser has a decoder for the video. */
let canDecode = true;
/** Whether everything seems to end at a picture. */
const stopsAt = (i: number) => {
  const left = broken.get(i) ?? 0;
  if (left === 0) return false;
  broken.set(i, left - 1);
  stops++;
  if (trouble === 'the end') return true;
  throw new DOMException('Decoding error.', trouble);
};
/** The graphics driver goes down when a decoder stops. */
let driverFails = false;
let stops = 0;
/** The webcam may be on. Then a tracker has to wait for its turn, and this is how often one did. */
let turn = Promise.resolve();
let asked = 0;
/** Waiting is over at once here. How long it would have taken: */
let waited: number[] = [];
vi.stubGlobal('setTimeout', (then: () => void, ms = 0) => {
  waited.push(ms);
  setImmediate(then);
});

vi.stubGlobal('VideoDecoder', { isConfigSupported: async () => ({ supported: true }) });

vi.mock('mediabunny', () => {
  const indexAt = (t: number) => TIMES.findLastIndex((time) => time <= t + 1e-9);
  const keyAt = (i: number) =>
    i < 0 ? null : { timestamp: TIMES[i - (i % KEY)], sequenceNumber: i - (i % KEY) };
  return {
    ALL_FORMATS: [],
    BlobSource: class {},
    Input: class {
      getPrimaryVideoTrack = async () => ({
        getDisplayWidth: async () => 64,
        getDisplayHeight: async () => 36,
        determinePacketType: async ({ sequenceNumber }: { sequenceNumber: number }) =>
          sequenceNumber === falseKey ? 'delta' : 'key',
        canDecode: async () => canDecode,
        getDecoderConfig: async () => ({}),
      });
      [Symbol.dispose]() {}
    },
    EncodedPacketSink: class {
      getKeyPacket = async (t: number) => keyAt(indexAt(t));
      getFirstKeyPacket = async () => keyAt(0);
      getNextKeyPacket = async ({ sequenceNumber }: { sequenceNumber: number }) => {
        if (beginsAnew) return keyAt(0);
        const next = sequenceNumber + KEY;
        // The reader has to get there first.
        if (trouble === 'Error' || trouble === 'the end') {
          for (let i = sequenceNumber + 1; i < next; i++) if (stopsAt(i)) return null;
        }
        return next < TIMES.length ? keyAt(next) : null;
      };
      getPacket = async () => ({ timestamp: TIMES.at(-1) });
    },
    VideoSampleSink: class {
      async *samples(from: number, to: number) {
        const first = Math.max(0, indexAt(from));
        for (let i = first - (first % KEY); i < TIMES.length && TIMES[i]! < to; i++) {
          if (stopsAt(i)) return;
          if (i >= first) yield { timestamp: TIMES[i], draw() {}, close() {} };
        }
      }
    },
  };
});
vi.mock('../../src/track/turns', () => ({
  inTurn: async (work: () => unknown) => {
    asked++;
    await turn;
    return work();
  },
}));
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
  [driverFails, stops, falseKey, beginsAnew, canDecode] = [false, 0, -1, false, true];
  asked = 0;
});

it('gives every picture to exactly one stretch', async () => {
  expect(await times([0, 60], [60, Infinity])).toEqual(rounded(TIMES.slice(1)));
});

it('starts a second before a stretch, so that the tracker has settled', async () => {
  await track(60, 61);
  expect(looked[0]).toBeCloseTo(59_000, 6);
});

it('looks at a picture only when it is its turn', async () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  turn = promise;
  const tracked = track(0, 1);
  await vi.waitFor(() => expect(asked).toBe(1));
  expect(looked).toEqual([]);
  resolve();
  await tracked;
  expect([asked, looked.length]).toEqual([25, 25]);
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

it.each(['EncodingError', 'DataError', 'Error', 'the end'])(
  'goes on behind damage that shows as %s',
  async (name) => {
    trouble = name;
    for (const i of [0, 130, 131, 2999]) broken.set(i, Infinity);
    const good = (i: number) => i >= 50 && (i < 130 || i >= 150) && i < 2999;
    const expected = rounded(TIMES.filter((_, i) => good(i)));
    expect(await times([0, 60], [60, Infinity])).toEqual(expected);
    // The tracker never looks back.
    expect(looked.filter((ms) => ms < 59_000)).toEqual(
      looked.filter((ms) => ms < 59_000).toSorted((a, b) => a - b),
    );
  },
);

it('does not go round in circles when the times of a file begin anew', async () => {
  beginsAnew = true;
  broken.set(130, Infinity);
  const expected = TIMES.filter((_, i) => i >= 1 && i < 1501 && (i < 130 || i >= 150));
  expect(await times([0, 60])).toEqual(rounded(expected));
});

it('goes on at a true key frame only', async () => {
  trouble = 'Error';
  broken.set(130, Infinity);
  falseKey = 150;
  const expected = TIMES.filter((_, i) => i >= 1 && i < 1501 && (i < 130 || i >= 200));
  expect(await times([0, 60])).toEqual(rounded(expected));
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
  broken.set(130, 2);
  trouble = 'NotSupportedError';
  await expect(track(0, 60)).rejects.toThrow('Decoding error.');
  trouble = 'Error';
  canDecode = false;
  await expect(track(0, 60)).rejects.toThrow('Decoding error.');
});
