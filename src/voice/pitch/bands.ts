import { BLOCK } from '../../audio/format';
import { convolve, lowpass, Ring } from './signal';

/** Samples that are kept: 170 ms. */
const KEPT = 8192;
/** The voice without its rumble is known this much later than the input. */
const VOICE_DELAY = 8 * BLOCK;
/** And its treble this much later again. */
const TREBLE_DELAY = 32;
const RUMBLE = lowpass(45, VOICE_DELAY);
const BODY = lowpass(3500, TREBLE_DELAY);
/** Rumble is so slow that one value per block will do. This many are kept. */
const BORDERS = 64;
const FADE = Float64Array.from(
  { length: BLOCK },
  (_, i) => 0.5 - 0.5 * Math.cos((Math.PI * i) / BLOCK),
);

/** Everything the pitch engine knows about the recording, in parts. */
export class Bands {
  /** Samples received so far. */
  received = 0;
  readonly input = new Ring(KEPT);
  /** The input without what is below 45 Hz. Hum would buzz if it were cut into grains. */
  readonly voice = new Ring(KEPT);
  /** What of the voice is above 3.5 kHz. */
  readonly treble = new Ring(KEPT);
  private readonly rumble = new Float64Array(BORDERS);

  push(block: Float32Array): void {
    const { input, voice, treble } = this;
    for (let i = 0; i < BLOCK; i++) {
      const size = Math.abs(block[i]!);
      // No NaN, and no denormal numbers: they are slow.
      input.set(this.received + i, size > 1e-15 && size < 1e3 ? block[i]! : 0);
    }
    this.received += BLOCK;

    const end = this.received - VOICE_DELAY;
    const border = (end / BLOCK) & (BORDERS - 1);
    this.rumble[border] = convolve(RUMBLE, input.data, input.at(end - VOICE_DELAY));
    for (let n = end - BLOCK; n < end; n++) voice.set(n, input.get(n) - this.rumbleAt(n));
    for (let n = end - BLOCK - TREBLE_DELAY; n < end - TREBLE_DELAY; n++) {
      treble.set(n, voice.get(n) - convolve(BODY, voice.data, voice.at(n - TREBLE_DELAY)));
    }
  }

  rumbleAt(n: number): number {
    const block = Math.floor(n / BLOCK);
    const from = this.rumble[block & (BORDERS - 1)]!;
    const to = this.rumble[(block + 1) & (BORDERS - 1)]!;
    return from + (to - from) * FADE[n - block * BLOCK]!;
  }

  reset(): void {
    this.received = 0;
    for (const ring of [this.input, this.voice, this.treble]) ring.reset();
    this.rumble.fill(0);
  }
}
