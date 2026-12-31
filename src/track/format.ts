import type { Quat, Vec3 } from './pose';

export const TRACK_FORMAT = 'avaturm-track';
export const TRACK_VERSION = 1;

export interface TrackedFrame {
  /** Presentation time in the source video, in seconds. */
  t: number;
  /** Weights 0..1, in the order of `Track.blendshapes`. */
  w: number[];
  /** Head rotation, unit quaternion x, y, z, w. */
  q: Quat;
  /** Head position in MediaPipe's metric space. */
  p: Vec3;
}

/** A frame without a detected face. */
export interface EmptyFrame {
  t: number;
  w: null;
}

export type TrackFrame = TrackedFrame | EmptyFrame;

export interface Track {
  format: typeof TRACK_FORMAT;
  version: typeof TRACK_VERSION;
  source: { name: string; durationS: number; width: number; height: number };
  tracker: { name: string; version: string; modelSha256: string; delegate: 'GPU' | 'CPU' };
  blendshapes: string[];
  frames: TrackFrame[];
}

/** Raised when a file is not a valid track. The message names the offending field. */
export class TrackFormatError extends Error {
  override name = 'TrackFormatError';
}

function fail(path: string, problem: string): never {
  throw new TrackFormatError(`${path}: ${problem}`);
}

function object(v: unknown, path: string): Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) fail(path, 'expected an object');
  return v as Record<string, unknown>;
}

function string(v: unknown, path: string): string {
  if (typeof v !== 'string' || v === '') fail(path, 'expected a non-empty string');
  return v;
}

function number(v: unknown, path: string, min = -Infinity): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) fail(path, 'expected a finite number');
  if (v < min) fail(path, `expected at least ${min}, got ${v}`);
  return v;
}

function numbers(v: unknown, length: number, path: string): number[] {
  if (!Array.isArray(v)) fail(path, 'expected an array');
  if (v.length !== length) fail(path, `expected ${length} values, got ${v.length}`);
  v.forEach((x, i) => number(x, `${path}[${i}]`));
  return v as number[];
}

function frame(v: unknown, weightCount: number, previousT: number, path: string): TrackFrame {
  const f = object(v, path);
  const t = number(f.t, `${path}.t`, 0);
  if (t <= previousT) fail(`${path}.t`, `expected more than ${previousT}, got ${t}`);
  if (f.w === null) return { t, w: null };
  const w = numbers(f.w, weightCount, `${path}.w`);
  const outside = w.findIndex((x) => x < 0 || x > 1);
  if (outside >= 0) fail(`${path}.w[${outside}]`, `expected 0..1, got ${w[outside]}`);
  const q = numbers(f.q, 4, `${path}.q`) as Quat;
  if (Math.abs(Math.hypot(...q) - 1) > 1e-3) fail(`${path}.q`, 'expected a unit quaternion');
  return { t, w, q, p: numbers(f.p, 3, `${path}.p`) as Vec3 };
}

/** Parse and validate a track file. Throws TrackFormatError on the first problem. */
export function parseTrack(json: string): Track {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new TrackFormatError('file: not valid JSON');
  }
  const o = object(raw, 'file');
  if (o.format !== TRACK_FORMAT) fail('format', `expected "${TRACK_FORMAT}"`);
  if (o.version !== TRACK_VERSION) {
    fail('version', `expected ${TRACK_VERSION}, got ${String(o.version)}`);
  }

  const s = object(o.source, 'source');
  const source = {
    name: string(s.name, 'source.name'),
    durationS: number(s.durationS, 'source.durationS', 0),
    width: number(s.width, 'source.width', 1),
    height: number(s.height, 'source.height', 1),
  };

  const k = object(o.tracker, 'tracker');
  if (k.delegate !== 'GPU' && k.delegate !== 'CPU') {
    fail('tracker.delegate', 'expected "GPU" or "CPU"');
  }
  const tracker = {
    name: string(k.name, 'tracker.name'),
    version: string(k.version, 'tracker.version'),
    modelSha256: string(k.modelSha256, 'tracker.modelSha256'),
    delegate: k.delegate as 'GPU' | 'CPU',
  };

  if (!Array.isArray(o.blendshapes)) fail('blendshapes', 'expected an array');
  const blendshapes = o.blendshapes.map((n, i) => string(n, `blendshapes[${i}]`));
  if (new Set(blendshapes).size !== blendshapes.length) fail('blendshapes', 'duplicate name');

  if (!Array.isArray(o.frames)) fail('frames', 'expected an array');
  let previousT = -1;
  const frames = o.frames.map((f, i) => {
    const parsed = frame(f, blendshapes.length, previousT, `frames[${i}]`);
    previousT = parsed.t;
    return parsed;
  });

  return { format: TRACK_FORMAT, version: TRACK_VERSION, source, tracker, blendshapes, frames };
}

/** Frames as they stand in the file, one per line. */
export function serializeFrames(frames: readonly TrackFrame[]): string {
  return frames.map((f) => JSON.stringify(f)).join(',\n');
}

/** A track file made of serialized stretches of frames, in order: plain JSON that diffs well. */
export function trackFile(
  head: Omit<Track, 'frames'>,
  stretches: readonly (string | Blob)[],
): Blob {
  const lines = stretches
    .filter((s) => (typeof s === 'string' ? s.length : s.size) > 0)
    .flatMap((s, i) => (i === 0 ? [s] : [',\n', s]));
  const start = `${JSON.stringify(head).slice(0, -1)},"frames":[\n`;
  return new Blob([start, ...lines, '\n]}\n'], { type: 'application/json' });
}
