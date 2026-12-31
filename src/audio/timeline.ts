import { SAMPLE_RATE } from './format';
import { Resampler } from './resampler';

/** Sound as it leaves the decoder. For mono, both sides are the same array. */
export interface DecodedBlock {
  /** Seconds since the start of the file, as the container says. */
  timestamp: number;
  sampleRate: number;
  left: Float32Array;
  right: Float32Array;
}

/** Sound at 48 kHz, placed by its frame in the file. For mono, both sides are the same array. */
export interface PcmChunk {
  start: number;
  left: Float32Array;
  right: Float32Array;
}

/** A larger jump in the timestamps is a hole in the recording, not an inaccurate clock. */
const HOLE_SECONDS = 0.1;
/** Sound may run this far from its timestamps before it is corrected. */
const TOLERANCE_SECONDS = 0.005;
/** Timestamps jitter, so only their trend over about fifty blocks counts. */
const TREND = 0.02;

/**
 * Places decoded blocks on the timeline of their file.
 *
 * Browsers and phones stamp sound with the system clock but record it with the clock of the sound
 * card. The two drift apart, up to a third of a second per hour, and the lips would drift with
 * them. So the sound follows its timestamps: when it has run off, one sample is left out or
 * doubled per block, where it is flattest and nobody can hear it.
 */
export async function* placeOnTimeline(
  blocks: AsyncIterable<DecodedBlock>,
): AsyncGenerator<PcmChunk> {
  let segment: Segment | null = null;
  for await (const block of blocks) {
    if (segment && !segment.continuesWith(block)) {
      yield* onlyAudible(segment.end());
      segment = null;
    }
    segment ??= new Segment(block);
    yield* onlyAudible(segment.add(block));
  }
  if (segment) yield* onlyAudible(segment.end());
}

/** What lies before the start of the file is the run-up of the encoder and must not be heard. */
function* onlyAudible({ start, left, right }: PcmChunk): Generator<PcmChunk> {
  const cut = Math.max(0, -start);
  if (left.length <= cut) return;
  const l = left.subarray(cut);
  yield { start: start + cut, left: l, right: right === left ? l : right.subarray(cut) };
}

/** Sound without a hole. */
class Segment {
  private readonly sampleRate: number;
  private readonly mono: boolean;
  private readonly begin: number;
  private readonly leftResampler: Resampler;
  private readonly rightResampler: Resampler;
  /** Input frames so far, and output frames so far. */
  private taken = 0;
  private given = 0;
  /** Input frames by which the timestamps are ahead of the sound, smoothed. */
  private trend = 0;

  constructor(first: DecodedBlock) {
    this.sampleRate = first.sampleRate;
    this.mono = first.left === first.right;
    this.begin = first.timestamp;
    this.leftResampler = new Resampler(first.sampleRate, SAMPLE_RATE);
    this.rightResampler = new Resampler(first.sampleRate, SAMPLE_RATE);
  }

  continuesWith(block: DecodedBlock): boolean {
    return (
      block.sampleRate === this.sampleRate &&
      (block.left === block.right) === this.mono &&
      Math.abs(this.ahead(block)) <= HOLE_SECONDS * this.sampleRate
    );
  }

  add(block: DecodedBlock): PcmChunk {
    this.trend += TREND * (this.ahead(block) - this.trend);
    const correction =
      Math.abs(this.trend) > TOLERANCE_SECONDS * this.sampleRate ? Math.sign(this.trend) : 0;
    this.trend -= correction;
    const at = correction === 0 ? 0 : flattest(block.left);
    const left = nudge(block.left, at, correction);
    const right = this.mono ? left : nudge(block.right, at, correction);
    this.taken += left.length;
    const l = this.leftResampler.process(left);
    return this.chunk(l, this.mono ? l : this.rightResampler.process(right));
  }

  end(): PcmChunk {
    const left = this.leftResampler.flush();
    return this.chunk(left, this.mono ? left : this.rightResampler.flush());
  }

  private ahead(block: DecodedBlock): number {
    return (block.timestamp - this.begin) * this.sampleRate - this.taken;
  }

  private chunk(left: Float32Array, right: Float32Array): PcmChunk {
    const start = Math.round(this.begin * SAMPLE_RATE) + this.given;
    this.given += left.length;
    return { start, left, right };
  }
}

function flattest(x: Float32Array): number {
  let at = 0;
  let least = Infinity;
  for (let i = 0; i + 1 < x.length; i++) {
    const step = Math.abs(x[i + 1]! - x[i]!);
    if (step < least) {
      least = step;
      at = i;
    }
  }
  return at;
}

/** Leave out (-1) or double (+1) the sample at an index. */
function nudge(x: Float32Array, at: number, by: number): Float32Array {
  if (by === 0 || x.length < 2) return x;
  const y = new Float32Array(x.length + by);
  y.set(x.subarray(0, at + 1));
  y.set(x.subarray(at + 1 - by), at + 1);
  return y;
}
