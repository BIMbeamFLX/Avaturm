import { describe, expect, it } from 'vitest';
import { BLOCK, SAMPLE_RATE } from '../../src/audio/format';
import { Mixer } from '../../src/audio/mixer';
import { VoiceChain } from '../../src/voice/chain';
import { FFT } from '../../src/voice/fft';
import { PitchShifter } from '../../src/voice/pitch/shifter';
import { NATURAL } from '../../src/voice/settings';
import { db, noise, peak, pitchOf, rms, vowel } from './signals';

const FORMANTS = [700, 1200, 2600];

/** The changed sound without the delay of the engine. */
function shift(x: Float32Array, pitch: number, formant: number, engine = new PitchShifter()) {
  const y = new Float32Array(Math.ceil((x.length + engine.latency) / BLOCK) * BLOCK);
  y.set(x);
  engine.set(pitch, formant);
  for (let i = 0; i < y.length; i += BLOCK) {
    engine.process(y.slice(i, i + BLOCK), y.subarray(i, i + BLOCK));
  }
  return y.slice(engine.latency, engine.latency + x.length);
}

/** Levels of bands a third of an octave wide, 250 Hz to 5 kHz, in dB against their mean. */
function timbre(x: Float32Array): number[] {
  const size = 4096;
  const fft = new FFT(size);
  const power = new Float64Array(14);
  for (let at = 0; at + size <= x.length; at += size / 2) {
    const re = Float64Array.from(
      { length: size },
      (_, i) => x[at + i]! * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size)),
    );
    const im = new Float64Array(size);
    fft.forward(re, im);
    for (let k = 1; k < size / 2; k++) {
      const band = Math.floor(3 * Math.log2((k * SAMPLE_RATE) / size / 250));
      if (band >= 0 && band < power.length) power[band]! += re[k]! ** 2 + im[k]! ** 2;
    }
  }
  const levels = [...power].map((v) => 10 * Math.log10(v));
  const mean = levels.reduce((s, v) => s + v, 0) / levels.length;
  return levels.map((v) => v - mean);
}

/** Mean difference of two timbres in dB. */
function distance(a: Float32Array, b: Float32Array): number {
  const other = timbre(b);
  return timbre(a).reduce((s, v, i) => s + Math.abs(v - other[i]!), 0) / other.length;
}

describe('PitchShifter', () => {
  it.each([
    [110, -7],
    [110, 7],
    [210, -12],
    [210, 5],
  ])('moves a voice of %i Hz by %i semitones and leaves its throat alone', (hz, pitch) => {
    const x = vowel(hz, 48000, FORMANTS);
    const y = shift(x, pitch, 0).slice(9600, 43200);
    const wanted = hz * 2 ** (pitch / 12);
    expect(pitchOf(y) / wanted).toBeCloseTo(1, 2);
    expect(distance(y, vowel(wanted, 33600, FORMANTS))).toBeLessThan(2.5);
    expect(Math.abs(db(rms(y) / rms(x, 9600, 43200)))).toBeLessThan(1.5);
  });

  it.each([-6, 5])('moves the throat by %i semitones and leaves the pitch alone', (formant) => {
    const x = vowel(130, 48000, FORMANTS);
    const y = shift(x, 0, formant).slice(9600, 43200);
    const wanted = vowel(
      130,
      33600,
      FORMANTS.map((f) => f * 2 ** (formant / 12)),
    );
    expect(pitchOf(y) / 130).toBeCloseTo(1, 2);
    expect(distance(y, wanted)).toBeLessThan(3);
    expect(distance(x, wanted)).toBeGreaterThan(5);
  });

  it.each([
    [250, 12, -12],
    [300, 12, -6],
  ])(
    'keeps a voice of %i Hz as loud at the far ends, %i and %i semitones',
    (hz, pitch, formant) => {
      const x = vowel(hz, 30000);
      expect(
        Math.abs(db(rms(shift(x, pitch, formant), 9600, 26000) / rms(x, 9600, 26000))),
      ).toBeLessThan(1);
    },
  );

  it.each([-9, 9])('leaves sounds without a voice where they are, at %i semitones', (pitch) => {
    const bursts = [7000, 15000, 21111];
    const x = new Float32Array(30000);
    for (const at of bursts) x.set(noise(1500, 0.4, at), at);
    const y = shift(x, pitch, 0);
    const loud = (from: number, to: number) => peak(y.slice(from, to)) > 0.1;
    for (const at of bursts) {
      // 2 ms at both ends.
      expect(loud(at - 1500, at - 96)).toBe(false);
      expect(loud(at, at + 96)).toBe(true);
      expect(loud(at + 1404, at + 1500)).toBe(true);
      expect(loud(at + 1596, at + 3000)).toBe(false);
    }
  });

  it('survives silence and numbers that are none', () => {
    expect(peak(shift(new Float32Array(20000), 7, -7))).toBe(0);
    const x = vowel(120, 40000);
    x.fill(Number.NaN, 9000, 9500);
    x.fill(Number.POSITIVE_INFINITY, 12000, 12100);
    const y = shift(x, 4, 2);
    expect(y.every(Number.isFinite)).toBe(true);
    expect(rms(y, 25000)).toBeGreaterThan(0.5 * rms(x, 25000));
  });

  it('is like new after a reset', () => {
    const x = vowel(150, 24000);
    const used = new PitchShifter();
    shift(noise(20000), 9, -9, used);
    used.reset();
    expect(shift(x, -4, -2, used)).toEqual(shift(x, -4, -2));
  });

  it.each([
    [-4, -2],
    [12, 0],
  ])(
    'sounds the same after a jump as in one go, from the next pause on, at %i and %i semitones',
    (pitch, formant) => {
      const x = vowel(143, 90000).map((v, i) => (i % 24000 < 18000 ? v : 0));
      const play = (from: number, frames: number) => {
        const mixer = new Mixer([new VoiceChain(new PitchShifter())]);
        mixer.set(0, { voice: { ...NATURAL, pitch, formant }, audible: true });
        const [start] = mixer.seek(from);
        mixer.queue(0).push({ start: start!, left: x.slice(start), right: x.slice(start) });
        mixer.queue(0).finish();
        const out = new Float32Array(frames);
        for (let at = 0; at < frames; ) {
          const left = out.subarray(at, at + BLOCK);
          if (mixer.process(left, new Float32Array(BLOCK))) at += BLOCK;
        }
        return out;
      };
      const whole = play(0, 76800);
      for (const jump of [70, 131]) {
        const from = 2 * BLOCK * jump;
        const part = play(from, 38400);
        const error = part.map((v, i) => Math.abs(v - whole[from + i]!));
        expect(peak(error.slice(24000))).toBeLessThan(1e-4);
      }
    },
  );
});
