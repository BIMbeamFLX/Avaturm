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

/** The timestamps of this many blocks must confirm a hole. A single one that is late is none. */
const WITNESSES = 10;
/** Sound may run this far from its timestamps before it is corrected. */
const TOLERANCE_SECONDS = 0.005;
/** Timestamps jitter, so only their trend over about fifty blocks counts. */
const TREND = 0.02;
/** Samples by which one block may be corrected. */
const MAX_STEPS = 8;

/**
 * Places decoded blocks on the timeline of their file.
 *
 * Browsers and phones stamp sound with the system clock but record it with the clock of the sound
 * card. The two drift apart, up to a third of a second per hour, and the lips would drift with
 * them. So the sound follows its timestamps: when it has run off, a few samples per block are left
 * out or doubled, where it is flattest and nobody can hear it. Where sound is missing, the rest
 * stays in its place.
 */
export async function* placeOnTimeline(
  blocks: AsyncIterable<DecodedBlock>,
): AsyncGenerator<PcmChunk> {
  let segment: Segment | null = null;
  for await (const [block, ...next] of withFollowing(blocks)) {
    if (segment && !segment.continuesWith(block, next)) {
      yield* onlyAudible(segment.end());
      segment = null;
    }
    segment ??= new Segment(block);
    yield* onlyAudible(segment.add(block));
  }
  if (segment) yield* onlyAudible(segment.end());
}

/** Every block together with those that come after it. */
async function* withFollowing(
  blocks: AsyncIterable<DecodedBlock>,
): AsyncGenerator<[DecodedBlock, ...DecodedBlock[]]> {
  const held: DecodedBlock[] = [];
  const first = (): [DecodedBlock, ...DecodedBlock[]] => [held.shift()!, ...held];
  for await (const block of blocks) {
    held.push(block);
    if (held.length > WITNESSES) yield first();
  }
  while (held.length > 0) yield first();
}

/** What lies before the start of the file is the run-up of the encoder and must not be heard. */
function* onlyAudible({ start, left, right }: PcmChunk): Generator<PcmChunk> {
  const cut = Math.max(0, -start);
  if (left.length <= cut) return;
  const l = left.subarray(cut);
  yield { start: start + cut, left: l, right: right === left ? l : right.subarray(cut) };
}

/** A stretch of sound without a hole. */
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

  /** False when sound is missing before this block, or when it is of another kind. */
  continuesWith(block: DecodedBlock, next: readonly DecodedBlock[]): boolean {
    if (block.sampleRate !== this.sampleRate) return false;
    if ((block.left === block.right) !== this.mono) return false;
    const most = Math.max(0.01 * this.sampleRate, block.left.length / 2);
    let taken = this.taken;
    return [block, ...next].some((b) => {
      const ahead = this.ahead(b, taken);
      taken += b.left.length;
      return Math.abs(ahead - this.trend) <= most;
    });
  }

  add(block: DecodedBlock): PcmChunk {
    this.trend += TREND * (this.ahead(block, this.taken) - this.trend);
    const tolerance = TOLERANCE_SECONDS * this.sampleRate;
    let { left, right } = block;
    for (let n = Math.min(MAX_STEPS, Math.floor(Math.abs(this.trend) / tolerance)); n > 0; n--) {
      const by = Math.sign(this.trend);
      const at = flattest(left, right);
      left = nudge(left, at, by);
      right = this.mono ? left : nudge(right, at, by);
      this.trend -= by;
    }
    this.taken += left.length;
    const l = this.leftResampler.process(left);
    return this.chunk(l, this.mono ? l : this.rightResampler.process(right));
  }

  end(): PcmChunk {
    const left = this.leftResampler.flush();
    return this.chunk(left, this.mono ? left : this.rightResampler.flush());
  }

  /** Frames by which the timestamp is ahead of the sound that came before. */
  private ahead({ timestamp }: DecodedBlock, taken: number): number {
    return (timestamp - this.begin) * this.sampleRate - taken;
  }

  private chunk(left: Float32Array, right: Float32Array): PcmChunk {
    const start = Math.round(this.begin * SAMPLE_RATE) + this.given;
    this.given += left.length;
    return { start, left, right };
  }
}

function flattest(left: Float32Array, right: Float32Array): number {
  let at = 0;
  let least = Infinity;
  for (let i = 0; i + 1 < left.length; i++) {
    const step = Math.abs(left[i + 1]! - left[i]!) + Math.abs(right[i + 1]! - right[i]!);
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
