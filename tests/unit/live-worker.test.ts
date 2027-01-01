import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FromWorker } from '../../src/live/messages';
import { BLENDSHAPE_NAMES } from '../../src/track/blendshapes';
import { OUTLINE_SIZE } from '../../src/track/outline';

const FACE = {
  faceLandmarks: [Array.from({ length: 478 }, (_, n) => ({ x: n / 1000, y: 1 - n / 500, z: 0 }))],
  faceBlendshapes: [
    {
      categories: BLENDSHAPE_NAMES.map((categoryName) => ({
        categoryName,
        score: categoryName === 'jawOpen' ? 0.5 : 0,
      })),
    },
  ],
  facialTransformationMatrixes: [{ data: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -50, 1] }],
};
const NOBODY = { faceLandmarks: [], faceBlendshapes: [], facialTransformationMatrixes: [] };
let sight: object = FACE;
let blind = false;
let runsOn = '';
/** What the tracker was given: the size of the picture and its time in milliseconds. */
const looked: [number, number, number][] = [];

vi.mock('../../src/track/tracker', async (original) => ({
  ...(await original<object>()),
  createTracker: async (modelUrl: string, delegate: string) => {
    if (modelUrl === 'missing') throw new Error('No model.');
    runsOn = delegate;
    return {
      landmarker: {
        detectForVideo({ width, height }: { width: number; height: number }, ms: number) {
          looked.push([width, height, ms]);
          return sight;
        },
      },
      isBlind: () => blind,
    };
  },
}));

const said: FromWorker[] = [];
const worker = {
  onmessage: async (_: { data: unknown }) => {},
  postMessage: (message: FromWorker) => said.push(message),
};
vi.stubGlobal('self', worker);
const drawn: unknown[][] = [];
vi.stubGlobal(
  'OffscreenCanvas',
  class {
    constructor(
      public width: number,
      public height: number,
    ) {}
    getContext = () => ({ drawImage: (...all: unknown[]) => drawn.push(all) });
  },
);
await import('../../src/live/live-worker');

/** Seconds. The worker lives through all tests, and for it the time must go on. */
let clock = 0;
const look = async (displayWidth: number, displayHeight: number, t = ++clock) => {
  const picture = { displayWidth, displayHeight, close: vi.fn() };
  await worker.onmessage({ data: { type: 'look', picture, t } });
  return picture;
};

describe('live worker', () => {
  beforeEach(async () => {
    sight = FACE;
    blind = false;
    await worker.onmessage({ data: { type: 'start', modelUrl: 'model', delegate: 'CPU' } });
    for (const list of [said, looked, drawn]) list.length = 0;
  });

  it('says when it is ready, and why it is not', async () => {
    await worker.onmessage({ data: { type: 'start', modelUrl: 'model', delegate: 'GPU' } });
    expect(runsOn).toBe('GPU');
    await worker.onmessage({ data: { type: 'start', modelUrl: 'missing', delegate: 'CPU' } });
    expect(said).toEqual([
      { type: 'ready', lines: expect.any(Uint16Array) },
      { type: 'error', message: 'No model.' },
    ]);
  });

  it.each([
    [1280, 720, 640, 360],
    [640, 480, 640, 480],
    [1080, 1920, 360, 640],
    [320, 240, 320, 240],
  ])('looks at a picture of %i x %i in %i x %i', async (width, height, w, h) => {
    const picture = await look(width, height);
    expect(looked).toEqual([[w, h, 1000 * clock]]);
    expect(drawn).toEqual([[picture, 0, 0, w, h]]);
    expect(picture.close).toHaveBeenCalledOnce();
  });

  it('gives the tracker a time that rises, whatever the pictures say', async () => {
    const t = ++clock;
    for (const time of [t, t, t - 0.1]) await look(1280, 720, time);
    expect(looked.map(([, , ms]) => ms - 1000 * t)).toEqual([0, 1, 2]);
    expect(said.map((m) => m.type === 'face' && m.frame.t)).toEqual([t, t, t - 0.1]);
  });

  it('sends weights, pose and outline of a face', async () => {
    await look(1280, 720);
    expect(said).toMatchObject([{ type: 'face', frame: { t: clock, p: [0, 0, -50] } }]);
    const { frame, points } = said[0] as FromWorker & { type: 'face' };
    expect(frame.w![BLENDSHAPE_NAMES.indexOf('jawOpen')]).toBe(0.5);
    expect(points).toHaveLength(OUTLINE_SIZE);
  });

  it('sends nobody, too', async () => {
    sight = NOBODY;
    await look(1280, 720);
    expect(said).toEqual([{ type: 'face', frame: { t: clock, w: null }, points: null }]);
  });

  it('reports a tracker that sees nothing any more', async () => {
    blind = true;
    await look(1280, 720);
    expect(said).toEqual([{ type: 'error', message: 'The browser lost its graphics driver.' }]);
  });
});
