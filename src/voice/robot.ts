import { SAMPLE_RATE } from '../audio/format';
import { FFT } from './fft';

const N = 1024;
/** Cepstrum bins kept: shorter than the period of any voice, so only the vowel shape survives. */
const LIFTER = 100;
/** Above this bin, 4.5 kHz, the original phases stay, so an "s" remains a hiss. */
const HISS_BIN = Math.round((4500 * N) / SAMPLE_RATE);

/**
 * Speaks with one fixed tone. Every frame is reduced to its spectral envelope and played back as
 * a single pulse; the pulses follow each other at the tone's period.
 */
export class Robot {
  static readonly LATENCY = N;

  private readonly fft = new FFT(N);
  private readonly window = Float64Array.from(
    { length: N },
    (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / N),
  );
  private readonly input = new Float32Array(N);
  private readonly output = new Float64Array(N);
  private readonly re = new Float64Array(N);
  private readonly im = new Float64Array(N);
  private readonly logRe = new Float64Array(N);
  private readonly logIm = new Float64Array(N);
  private at = 0;
  private untilPulse = 0;

  reset(): void {
    this.input.fill(0);
    this.output.fill(0);
    this.at = 0;
    this.untilPulse = 0;
  }

  /** In place, while the amount (0..1) moves from one value to the other. LATENCY samples late. */
  process(io: Float32Array, from: number, to: number, toneHz: number): void {
    const { input, output } = this;
    const active = from > 0 || to > 0;
    let wet = Math.sin((from * Math.PI) / 2);
    let dry = from >= 1 ? 0 : Math.cos((from * Math.PI) / 2);
    const wetStep = (Math.sin((to * Math.PI) / 2) - wet) / io.length;
    const dryStep = ((to >= 1 ? 0 : Math.cos((to * Math.PI) / 2)) - dry) / io.length;
    for (let i = 0; i < io.length; i++) {
      if (active && this.untilPulse-- <= 0) {
        const hop = Math.max(32, Math.round(SAMPLE_RATE / toneHz));
        this.pulse(hop);
        this.untilPulse = hop - 1;
      }
      const at = this.at;
      const delayed = input[at]!;
      input[at] = io[i]!;
      io[i] = active ? dry * delayed + wet * output[at]! : delayed;
      dry += dryStep;
      wet += wetStep;
      output[at] = 0;
      this.at = (at + 1) % N;
    }
  }

  /** Turn the last N input samples into one pulse, starting at the current position. */
  private pulse(hop: number): void {
    const { fft, window, input, output, re, im, logRe, logIm, at } = this;
    for (let i = 0; i < N; i++) {
      re[i] = input[(at + i) % N]! * window[i]!;
      im[i] = 0;
    }
    fft.forward(re, im);
    // Offset and rumble, up to 70 Hz, are not the voice. Nobody hears them, but as a tone they hum.
    let energyIn = 0;
    for (let k = 2; k < N - 1; k++) energyIn += (re[k]! ** 2 + im[k]! ** 2) / N;
    if (energyIn < 1e-12) return;
    const lowest = Math.hypot(re[2]!, im[2]!);
    for (const k of [0, 1, N - 1]) {
      re[k] = lowest;
      im[k] = 0;
    }

    for (let k = 0; k < N; k++) {
      logRe[k] = 0.5 * Math.log(re[k]! * re[k]! + im[k]! * im[k]! + 1e-12);
      logIm[k] = 0;
    }
    // Smooth the spectrum by dropping the fast ripple that the original melody leaves in it.
    fft.inverse(logRe, logIm);
    for (let q = 1; q < N; q++) {
      const distance = Math.min(q, N - q);
      const keep = distance >= LIFTER ? 0 : 0.5 + 0.5 * Math.cos((Math.PI * distance) / LIFTER);
      logRe[q] = logRe[q]! * keep;
      logIm[q] = 0;
    }
    fft.forward(logRe, logIm);
    for (let k = 0; k <= N / 2; k++) {
      if (k < HISS_BIN) {
        re[k] = Math.exp(logRe[k]!) * (k % 2 === 0 ? 1 : -1); // Phase of a pulse in mid-frame.
        im[k] = 0;
      }
      if (k > 0 && k < N / 2) {
        re[N - k] = re[k]!;
        im[N - k] = -im[k]!;
      }
    }
    fft.inverse(re, im);

    let energyOut = 0;
    for (let i = 0; i < N; i++) {
      re[i] = re[i]! * window[i]!;
      energyOut += re[i]! * re[i]!;
    }
    // Same loudness as the input: the window passes 3/8 of the power of a steady sound.
    const gain = Math.sqrt(((energyIn / (0.375 * N)) * hop) / (energyOut + 1e-12));
    for (let i = 0; i < N; i++) output[(at + i) % N] = output[(at + i) % N]! + gain * re[i]!;
  }
}
