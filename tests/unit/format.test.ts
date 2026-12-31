import { describe, expect, test } from 'vitest';
import { BLENDSHAPE_NAMES } from '../../src/track/blendshapes';
import {
  parseTrack,
  serializeFrames,
  type Track,
  TrackFormatError,
  trackFile,
} from '../../src/track/format';

const weights = () => BLENDSHAPE_NAMES.map((_, i) => i / 100);

const valid = (): Track => ({
  format: 'avaturm-track',
  version: 1,
  source: { name: 'anna.mp4', durationS: 0.1, width: 1920, height: 1080 },
  tracker: { name: 'test', version: '1', modelSha256: 'abc', delegate: 'GPU' },
  blendshapes: [...BLENDSHAPE_NAMES],
  frames: [
    { t: 0, w: weights(), q: [0, 0, 0, 1], p: [0, 0, -50] },
    { t: 0.033333, w: null },
    { t: 0.066667, w: weights(), q: [0, Math.SQRT1_2, 0, Math.SQRT1_2], p: [1, 2, -40] },
  ],
});

const written = ({ frames, ...head }: Track) => trackFile(head, [serializeFrames(frames)]).text();

describe('track format', () => {
  test('survives a round trip', async () => {
    expect(parseTrack(await written(valid()))).toEqual(valid());
  });

  test('is the same file however many stretches it was tracked in', async () => {
    const { frames, ...head } = valid();
    const stretches = [[], frames.slice(0, 1), [], frames.slice(1), []];
    const joined = trackFile(head, stretches.map(serializeFrames));
    expect(await joined.text()).toBe(await written(valid()));
  });

  test('accepts a track without frames', async () => {
    const track = { ...valid(), frames: [] };
    expect(parseTrack(await written(track))).toEqual(track);
  });

  test('accepts another blendshape order and count', async () => {
    const track = valid();
    track.blendshapes = ['jawOpen', 'browInnerUp'];
    track.frames = [{ t: 0, w: [0.5, 0], q: [0, 0, 0, 1], p: [0, 0, 0] }];
    expect(parseTrack(await written(track))).toEqual(track);
  });

  test('accepts uneven frame times', async () => {
    const track = valid();
    track.frames = [0, 0.01, 0.5, 0.52].map((t) => ({ t, w: null }));
    expect(parseTrack(await written(track)).frames.map((f) => f.t)).toEqual([0, 0.01, 0.5, 0.52]);
  });

  // Each case breaks one field and names the path the message must point at.
  const broken: [string, (t: any) => void, string][] = [
    ['another format', (t) => (t.format = 'x'), 'format:'],
    ['a newer version', (t) => (t.version = 2), 'version: expected 1, got 2'],
    ['no source', (t) => delete t.source, 'source:'],
    ['zero width', (t) => (t.source.width = 0), 'source.width:'],
    ['an unknown delegate', (t) => (t.tracker.delegate = 'TPU'), 'tracker.delegate:'],
    ['a duplicate name', (t) => (t.blendshapes[1] = t.blendshapes[0]), 'blendshapes: duplicate'],
    ['no frames', (t) => delete t.frames, 'frames:'],
    ['a missing weight', (t) => t.frames[2].w.pop(), 'frames[2].w: expected 51 values, got 50'],
    ['a weight above 1', (t) => (t.frames[0].w[3] = 1.2), 'frames[0].w[3]: expected 0..1'],
    ['a weight that is null', (t) => (t.frames[0].w[3] = null), 'frames[0].w[3]:'],
    ['no weights field', (t) => delete t.frames[1].w, 'frames[1].w:'],
    ['time going back', (t) => (t.frames[2].t = 0.01), 'frames[2].t:'],
    ['a repeated time', (t) => (t.frames[1].t = 0), 'frames[1].t:'],
    ['a negative time', (t) => (t.frames[0].t = -0.5), 'frames[0].t:'],
    ['a non-unit quaternion', (t) => (t.frames[0].q = [0, 0, 0, 2]), 'frames[0].q:'],
    ['a short position', (t) => (t.frames[0].p = [0, 0]), 'frames[0].p:'],
  ];
  test.each(broken)('rejects %s', (_, breakIt, path) => {
    const track = structuredClone(valid());
    breakIt(track);
    const parse = () => parseTrack(JSON.stringify(track));
    expect(parse).toThrow(TrackFormatError);
    expect(parse).toThrow(path);
  });

  test('rejects text that is not JSON', () => {
    expect(() => parseTrack('{"format":')).toThrow('file: not valid JSON');
  });
});
