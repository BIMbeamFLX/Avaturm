import { describe, expect, it } from 'vitest';
import { BLOCK, SAMPLE_RATE } from '../../src/audio/format';
import { VoiceChain } from '../../src/voice/chain';
import { Downmix } from '../../src/voice/downmix';
import { FFT } from '../../src/voice/fft';
import { Biquad, Radio } from '../../src/voice/radio';
import { Robot } from '../../src/voice/robot';
import { Room } from '../../src/voice/room';
import {
  NATURAL,
  PRESET_NAMES,
  presetOf,
  VOICE_KEYS,
  VOICE_LIMITS,
  VOICE_PRESETS,
  type VoiceSettings,
} from '../../src/voice/settings';
import { db, fakeEngine, noise, peak, rms, sine, steepest, toneLevel, vowel } from './signals';

/** The pitch engine halves the level here, so that its use is visible. */
const LATENCY = 777;

type Change = { at: number; voice: Partial<VoiceSettings> };

function run(
  x: Float32Array,
  voice: Partial<VoiceSettings>,
  changes: Change[] = [],
  rightSide = -0.5,
) {
  const chain = new VoiceChain(fakeEngine(LATENCY, 0.5));
  chain.set({ ...NATURAL, ...voice });
  chain.reset();
  const left = x.slice();
  const right = x.map((v) => rightSide * v);
  const pending = [...changes];
  for (let i = 0; i + BLOCK <= x.length; i += BLOCK) {
    while (pending[0] && pending[0].at <= i) chain.set({ ...NATURAL, ...pending.shift()!.voice });
    chain.process(left.subarray(i, i + BLOCK), right.subarray(i, i + BLOCK));
  }
  return { left, right, latency: chain.latency };
}

describe('settings', () => {
  it('recognises every preset, whatever the level', () => {
    for (const name of PRESET_NAMES) {
      expect(presetOf({ ...VOICE_PRESETS[name] })).toBe(name);
      expect(presetOf({ ...VOICE_PRESETS[name], level: -7 })).toBe(name);
    }
    expect(presetOf({ ...NATURAL, pitch: 1 })).toBeNull();
  });

  it('keeps presets inside the limits', () => {
    for (const preset of Object.values(VOICE_PRESETS)) {
      for (const key of VOICE_KEYS) {
        expect(preset[key]).toBeGreaterThanOrEqual(VOICE_LIMITS[key].min);
        expect(preset[key]).toBeLessThanOrEqual(VOICE_LIMITS[key].max);
      }
    }
  });
});

describe('FFT', () => {
  it('finds a tone and comes back to the input', () => {
    const fft = new FFT(256);
    const x = Float64Array.from({ length: 256 }, (_, i) => Math.cos((2 * Math.PI * 9 * i) / 256));
    const re = x.slice();
    const im = new Float64Array(256);
    fft.forward(re, im);
    expect(re[9]).toBeCloseTo(128, 9);
    expect(re[247]).toBeCloseTo(128, 9);
    expect(Math.hypot(re[10]!, im[10]!)).toBeCloseTo(0, 9);
    fft.inverse(re, im);
    for (let i = 0; i < 256; i++) expect(re[i]).toBeCloseTo(x[i]!, 12);
  });

  it('refuses sizes it cannot do', () => {
    expect(() => new FFT(1000)).toThrow(/power of 2/);
  });
});

describe('Robot', () => {
  const speak = (x: Float32Array, amount = 1, tone = 110) => {
    const robot = new Robot();
    const y = x.slice();
    for (let i = 0; i + BLOCK <= y.length; i += BLOCK) {
      robot.process(y.subarray(i, i + BLOCK), amount, amount, tone);
    }
    return y;
  };

  it('replaces the melody with its own tone and keeps the vowel', () => {
    const x = vowel(170, 48000);
    const y = speak(x);
    // The tone and its overtones, not the original ones.
    expect(db(toneLevel(y, 660, 12000, 44000) / toneLevel(y, 680, 12000, 44000))).toBeGreaterThan(
      20,
    );
    // Loud near the resonance at 700 Hz, quiet between the resonances.
    expect(db(toneLevel(y, 660, 12000, 44000) / toneLevel(y, 1980, 12000, 44000))).toBeGreaterThan(
      12,
    );
    expect(Math.abs(db(rms(y, 12000, 44000) / rms(x, 12000, 44000)))).toBeLessThan(2);
  });

  it('keeps the level of a hiss', () => {
    const x = noise(48000, 0.1);
    expect(Math.abs(db(rms(speak(x), 12000, 44000) / rms(x, 12000, 44000)))).toBeLessThan(2);
  });

  it('is only a delay when it is off', () => {
    const x = noise(12800);
    expect(speak(x, 0).slice(Robot.LATENCY)).toEqual(x.slice(0, -Robot.LATENCY));
  });

  it('is silent when nobody speaks', () => {
    expect(peak(speak(new Float32Array(12800)))).toBe(0);
  });

  it('makes no tone of an offset or of rumble, which nobody hears', () => {
    const x = sine(20, 48000, 0.01).map((v) => v + 0.01);
    expect(db(rms(speak(x), 12000))).toBeLessThan(-60);
  });
});

describe('Radio', () => {
  const level = (hz: number, amount: number) => {
    const radio = new Radio();
    const y = sine(hz, 48000, 0.05);
    for (let i = 0; i + BLOCK <= y.length; i += BLOCK)
      radio.process(y.subarray(i, i + BLOCK), amount, amount);
    return db(toneLevel(y, hz, 24000, 48000) / 0.05);
  };

  it('keeps the middle and cuts bass and treble', () => {
    expect(level(1000, 1)).toBeGreaterThan(-3);
    expect(level(100, 1) - level(1000, 1)).toBeLessThan(-30);
    expect(level(9000, 1) - level(1000, 1)).toBeLessThan(-25);
  });

  it('does nothing at zero', () => {
    const x = noise(1280);
    const y = x.slice();
    new Radio().process(y, 0, 0);
    expect(y).toEqual(x);
  });

  it('does not go on counting tiny numbers in silence', () => {
    const filter = new Biquad();
    filter.set('lowpass', 3200, 1.3);
    filter.next(1);
    for (let i = 0; i < SAMPLE_RATE; i++) {
      filter.next(0);
      if (i % BLOCK === 0) filter.settle();
    }
    expect(filter.next(0)).toBe(0);
  });

  it('stays inside full scale even when shouted at', () => {
    const y = noise(48000, 1);
    const radio = new Radio();
    for (let i = 0; i + BLOCK <= y.length; i += BLOCK)
      radio.process(y.subarray(i, i + BLOCK), 1, 1);
    expect(peak(y)).toBeLessThan(1);
  });
});

describe('Room', () => {
  const echo = (amount: number, seconds: number) => {
    const room = new Room();
    const frames = Math.ceil((seconds * SAMPLE_RATE) / BLOCK) * BLOCK;
    const left = new Float32Array(frames);
    const right = new Float32Array(frames);
    const x = new Float32Array(BLOCK);
    x[0] = 1;
    for (let i = 0; i < frames; i += BLOCK) {
      room.process(x, left.subarray(i, i + BLOCK), right.subarray(i, i + BLOCK), amount, amount);
      x.fill(0);
    }
    return { left, right };
  };

  it.each([0.1, 0.5, 1])('fades by 60 dB in the time that belongs to amount %f', (amount) => {
    const seconds = 0.35 + 4 * amount * amount;
    const { left } = echo(amount, 1.4 * seconds + 0.2);
    const at = (s: number) => {
      const from = Math.round(s * SAMPLE_RATE);
      return rms(left, from, from + 4800);
    };
    const fall = db(at(0.2 + seconds) / at(0.2));
    expect(fall).toBeLessThan(-50);
    expect(fall).toBeGreaterThan(-90);
  });

  it('sounds different on both sides', () => {
    const { left, right } = echo(0.8, 1);
    let same = 0;
    for (let i = 4800; i < left.length; i++) same += left[i]! * right[i]!;
    const n = left.length - 4800;
    expect(Math.abs(same / n / (rms(left, 4800) * rms(right, 4800)))).toBeLessThan(0.2);
  });

  it('leaves the direct sound alone', () => {
    const { left } = echo(0.8, 0.1);
    expect(left[0]).toBe(1);
    expect(peak(left.slice(1, 900))).toBe(0);
  });
});

describe('Downmix', () => {
  it.each([1, 1.5, 2])('leaves two microphones alone that are %d ms apart', (ms) => {
    const late = Math.round((ms * SAMPLE_RATE) / 1000);
    for (const formants of [
      [700, 1200, 2600],
      [450, 2000, 2700],
      [300, 2300, 3000],
    ]) {
      const left = vowel(160, 48000, formants);
      const right = left.map((_, i) => left[i - late] ?? 0);
      const downmix = new Downmix();
      const mono = new Float32Array(left.length);
      for (let i = 0; i < left.length; i += BLOCK) {
        const block = (x: Float32Array) => x.subarray(i, i + BLOCK);
        downmix.process(block(left), block(right), block(mono));
      }
      expect(peak(mono.map((v, i) => v - (left[i]! + right[i]!) / 2))).toBeLessThan(1e-6);
    }
  });

  it('turns the right side over as long as it is upside down', () => {
    const left = vowel(130, 96000);
    const right = left.map((v, i) => (i < 48000 ? -v : v));
    const downmix = new Downmix();
    const mono = new Float32Array(left.length);
    for (let i = 0; i < left.length; i += BLOCK) {
      const block = (x: Float32Array) => x.subarray(i, i + BLOCK);
      downmix.process(block(left), block(right), block(mono));
    }
    for (const second of [0, 1]) {
      const [from, to] = [(second + 0.8) * SAMPLE_RATE, (second + 1) * SAMPLE_RATE];
      expect(mono.slice(from, to)).toEqual(left.slice(from, to));
    }
  });
});

describe('VoiceChain', () => {
  it('passes a natural voice bit for bit, both sides, only later', () => {
    const x = noise(38400);
    const { left, right, latency } = run(x, {});
    expect(left.slice(latency)).toEqual(x.slice(0, -latency));
    expect(right.slice(latency)).toEqual(x.map((v) => -0.5 * v).slice(0, -latency));
  });

  it.each([
    ['pitch', { pitch: 5 }],
    ['radio', { radio: 0.02 }],
    ['room', { room: 0.5 }],
  ] as [string, Partial<VoiceSettings>][])('keeps the same latency with %s', (_, voice) => {
    const x = new Float32Array(12800);
    x[3000] = 1;
    const { left, latency } = run(x, voice);
    const first = left.findIndex((v) => Math.abs(v) > 0.02);
    expect(first - 3000 - latency).toBeGreaterThanOrEqual(0);
    expect(first - 3000 - latency).toBeLessThan(3);
  });

  it('changes the level by the decibels asked for', () => {
    const x = sine(300, 38400, 0.2);
    for (const level of [-24, -6, 12]) {
      const { left } = run(x, { level });
      expect(db(rms(left, 9600) / rms(x, 9600))).toBeCloseTo(level, 1);
    }
  });

  it.each([
    ['pitch', { pitch: 4 }],
    ['level', { level: -12 }],
    ['robot', { robot: 1 }],
    ['radio', { radio: 1 }],
    ['room', { room: 0.6 }],
    ['everything', { pitch: -9, formant: 5, robot: 0.4, radio: 1, room: 1, level: -9 }],
  ] as [string, Partial<VoiceSettings>][])('switches %s on and off without a click', (_, voice) => {
    // A low, soft tone: whatever is steeper than the settled sound was added by the switch.
    const x = sine(150, 96000, 0.2);
    const { left } = run(x, {}, [
      { at: 19200, voice },
      { at: 67200, voice: {} },
    ]);
    const settled = Math.max(steepest(x), steepest(left, 48000, 67200));
    expect(steepest(left)).toBeLessThan(1.35 * settled);
  });

  it('does not play what was left in the room when it was switched off', () => {
    const x = noise(144000, 0.4);
    x.fill(0, 48000);
    const { left, latency } = run(x, { room: 1 }, [
      { at: 48000, voice: {} },
      { at: 96000, voice: { room: 1 } },
    ]);
    expect(peak(left.slice(96000 - latency))).toBeLessThan(1e-9);
  });

  it('is bit-exact again after every effect has been switched off', () => {
    const x = noise(480000, 0.3);
    const { left, latency } = run(x, { pitch: 5, robot: 0.5, radio: 1, room: 0.3, level: -3 }, [
      { at: 24000, voice: {} },
    ]);
    const from = 96000;
    expect(left.slice(from)).toEqual(x.slice(from - latency, -latency));
  });

  it('hears a recording whose right side is upside down', () => {
    const x = vowel(130, 38400);
    const level = (rightSide: number) => rms(run(x, { radio: 1 }, [], rightSide).left, 9600);
    expect(db(level(-1) / level(1))).toBeCloseTo(0, 1);
    expect(db(level(-0.7) / level(0.7))).toBeCloseTo(0, 1);
  });

  it('starts the pitch engine in step with an export, whenever a voice is chosen', () => {
    for (const choice of [200, 201]) {
      const engine = fakeEngine(LATENCY);
      const resets: number[] = [];
      let block = 0;
      engine.reset = () => resets.push(block);
      const chain = new VoiceChain(engine);
      chain.reset();
      for (; block < 300; block++) {
        if (block === choice) chain.set({ ...NATURAL, pitch: 5 });
        chain.process(new Float32Array(BLOCK), new Float32Array(BLOCK));
      }
      expect(resets).toHaveLength(2);
      expect(resets[1]! % 2).toBe(0);
    }
  });

  it('never produces a broken sample, whatever the settings', () => {
    const x = noise(24000, 1);
    for (const name of PRESET_NAMES) {
      const { left, right } = run(x, { ...VOICE_PRESETS[name], level: 12 });
      expect(left.every(Number.isFinite) && right.every(Number.isFinite)).toBe(true);
    }
  });
});
