import { BLOCK, SAMPLE_RATE } from '../audio/format';
import { Downmix } from './downmix';
import { Radio } from './radio';
import { Robot } from './robot';
import { Room } from './room';
import { NATURAL, VOICE_KEYS, VOICE_LIMITS, type VoiceKey, type VoiceSettings } from './settings';

/** Changes pitch and formants of one voice. One fixed latency, whatever the settings. */
export interface PitchEngine {
  readonly latency: number;
  /** Frames of input it needs after a reset before its output is right. */
  readonly warmup: number;
  set(pitch: number, formant: number): void;
  reset(): void;
  /** BLOCK frames each. */
  process(input: Float32Array, output: Float32Array): void;
}

/** Turning a knob from one end to the other takes 60 ms, so nothing clicks. */
const TURN_PER_BLOCK = BLOCK / (0.06 * SAMPLE_RATE);
const FADE_PER_BLOCK = BLOCK / (0.02 * SAMPLE_RATE);
const ROBOT_TONE_HZ = 110;
/** Pitch and formant are not here: they move together with the engine. */
const KNOBS = ['robot', 'radio', 'room', 'level'] as const;

class Delay {
  private readonly buffer: Float32Array;
  private at = 0;

  constructor(frames: number) {
    this.buffer = new Float32Array(frames);
  }

  reset(): void {
    this.buffer.fill(0);
  }

  process(io: Float32Array): void {
    const { buffer } = this;
    if (buffer.length === 0) return;
    for (let i = 0; i < io.length; i++) {
      const late = buffer[this.at]!;
      buffer[this.at] = io[i]!;
      io[i] = late;
      this.at = (this.at + 1) % buffer.length;
    }
  }
}

function toward(now: number, target: number, step: number): number {
  return now < target ? Math.min(target, now + step) : Math.max(target, now - step);
}

function turn(key: VoiceKey, now: number, target: number): number {
  const { min, max } = VOICE_LIMITS[key];
  return toward(now, target, TURN_PER_BLOCK * (max - min));
}

const gainOf = (db: number) => (db === 0 ? 1 : 10 ** (db / 20));

/**
 * One speaker's voice, stereo in, stereo out, always `latency` frames late. A natural voice passes
 * bit for bit; a changed one is mixed to mono first and only the room makes it stereo again.
 */
export class VoiceChain {
  readonly latency: number;
  readonly warmup: number;

  private target: VoiceSettings = { ...NATURAL };
  /** Where the knobs are at the end of this block, and where they were at its start. */
  private now: VoiceSettings = { ...NATURAL };
  private before: VoiceSettings = { ...NATURAL };
  /** 0: the original recording, 1: the changed voice. */
  private changed = 0;
  /** 0: around the pitch engine, 1: through it. */
  private shifted = 0;
  private engineReadyIn = 0;
  private engineRuns = false;
  /** Blocks since the last reset. */
  private blocks = 0;

  private readonly downmix = new Downmix();
  private readonly robot = new Robot();
  private readonly radio = new Radio();
  private readonly room = new Room();
  private readonly delayLeft: Delay;
  private readonly delayRight: Delay;
  private readonly aroundEngine: Delay;
  private readonly mono = new Float32Array(BLOCK);
  private readonly shiftedMono = new Float32Array(BLOCK);
  private readonly wetLeft = new Float32Array(BLOCK);
  private readonly wetRight = new Float32Array(BLOCK);

  constructor(private readonly engine: PitchEngine) {
    this.latency = engine.latency + Robot.LATENCY;
    this.warmup = engine.warmup + Robot.LATENCY;
    this.delayLeft = new Delay(this.latency);
    this.delayRight = new Delay(this.latency);
    this.aroundEngine = new Delay(engine.latency);
  }

  /** Glides to new settings. */
  set(voice: VoiceSettings): void {
    this.target = { ...voice };
  }

  /** Forget all sound and jump to the current settings. */
  reset(): void {
    const { target } = this;
    this.now = { ...target };
    this.changed = this.wantsChange() ? 1 : 0;
    this.shifted = this.wantsShift() ? 1 : 0;
    this.engineRuns = this.shifted > 0;
    this.engineReadyIn = 0;
    this.blocks = 0;
    this.engine.reset();
    this.engine.set(target.pitch, target.formant);
    for (const part of [this.downmix, this.robot, this.radio, this.room]) part.reset();
    for (const delay of [this.delayLeft, this.delayRight, this.aroundEngine]) delay.reset();
  }

  /** In place, BLOCK frames. */
  process(left: Float32Array, right: Float32Array): void {
    const { mono, wetLeft, wetRight, now, before, target } = this;
    this.downmix.process(left, right, mono);
    this.delayLeft.process(left);
    this.delayRight.process(right);

    for (const key of VOICE_KEYS) before[key] = now[key];
    for (const key of KNOBS) now[key] = turn(key, now[key], target[key]);
    const settled = now.robot === 0 && now.radio === 0 && now.room === 0 && this.shifted === 0;
    const changedBefore = this.changed;
    // Fade back to the recording only once every effect has faded out.
    this.changed = toward(this.changed, this.wantsChange() || !settled ? 1 : 0, FADE_PER_BLOCK);

    this.shift(mono);
    // The delays inside keep running while the voice is natural, so switching never clicks.
    this.robot.process(mono, before.robot, now.robot, ROBOT_TONE_HZ * 2 ** (now.pitch / 12));
    if (changedBefore > 0 || this.changed > 0) {
      this.radio.process(mono, before.radio, now.radio);
      this.room.process(mono, wetLeft, wetRight, before.room, now.room);
      this.crossfade(left, wetLeft, changedBefore, this.changed);
      this.crossfade(right, wetRight, changedBefore, this.changed);
    }

    if (before.level !== 0 || now.level !== 0) {
      const gainBefore = gainOf(before.level);
      const step = (gainOf(now.level) - gainBefore) / BLOCK;
      for (let i = 0; i < BLOCK; i++) {
        const g = gainBefore + step * (i + 1);
        left[i] = left[i]! * g;
        right[i] = right[i]! * g;
      }
    }
  }

  private wantsShift(): boolean {
    return this.target.pitch !== 0 || this.target.formant !== 0;
  }

  private wantsChange(): boolean {
    const { robot, radio, room } = this.target;
    return this.wantsShift() || robot > 0 || radio > 0 || room > 0;
  }

  /** The pitch engine, which only runs while it is needed. */
  private shift(mono: Float32Array): void {
    const { engine, shiftedMono, now, target } = this;
    const wanted = this.wantsShift();
    // The engine works in steps of two blocks. It keeps in step with an export, so that both
    // sound the same.
    const inStep = this.blocks++ % 2 === 0;
    if (wanted && !this.engineRuns && inStep) {
      this.engineRuns = true;
      this.engineReadyIn = Math.ceil(engine.warmup / BLOCK);
      engine.reset();
      now.pitch = target.pitch;
      now.formant = target.formant;
      engine.set(now.pitch, now.formant);
    } else if (wanted && (now.pitch !== target.pitch || now.formant !== target.formant)) {
      now.pitch = turn('pitch', now.pitch, target.pitch);
      now.formant = turn('formant', now.formant, target.formant);
      engine.set(now.pitch, now.formant);
    }

    const before = this.shifted;
    if (this.engineRuns) {
      engine.process(mono, shiftedMono);
      if (this.engineReadyIn > 0) this.engineReadyIn--;
      else this.shifted = toward(this.shifted, wanted ? 1 : 0, FADE_PER_BLOCK);
    }
    this.aroundEngine.process(mono);
    if (!this.engineRuns) {
      now.pitch = target.pitch;
      return;
    }
    this.crossfade(mono, shiftedMono, before, this.shifted);
    if (!wanted && this.shifted === 0) this.engineRuns = false;
  }

  private crossfade(io: Float32Array, wet: Float32Array, from: number, to: number): void {
    if (from === 0 && to === 0) return;
    const step = (to - from) / BLOCK;
    for (let i = 0; i < BLOCK; i++) {
      const w = from + step * (i + 1);
      io[i] = w === 1 ? wet[i]! : io[i]! + w * (wet[i]! - io[i]!);
    }
  }
}
