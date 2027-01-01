import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SpeakerClock } from '../../src/audio/speaker-clock';

const LATENCY = 0.05;
let now = 0;

beforeEach(() => {
  now = 5;
  vi.spyOn(performance, 'now').mockImplementation(() => now * 1000);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Time moves in steps of 10 ms, as browsers report it. The context started at second 5. */
const steps = () => Math.floor((now - 5) * 100) / 100;

const chromium = {
  get currentTime() {
    return steps();
  },
  outputLatency: LATENCY,
  getOutputTimestamp: () => ({ contextTime: steps() - LATENCY, performanceTime: now * 1000 }),
};

/** Firefox moves both stamps by the latency. */
const firefox = {
  get currentTime() {
    return steps();
  },
  outputLatency: LATENCY,
  getOutputTimestamp: () => ({
    contextTime: steps() - LATENCY,
    performanceTime: (now - LATENCY) * 1000,
  }),
};

describe('SpeakerClock', () => {
  it.each([
    ['Chromium', chromium],
    ['Firefox', firefox],
  ])('runs evenly and allows for the latency in %s', (_, context) => {
    const clock = new SpeakerClock(context);
    let last = clock.read();
    for (let frame = 0; frame < 600; frame++) {
      now += 1 / 60;
      const time = clock.read();
      const passed = time - last;
      last = time;
      if (frame < 120) continue;
      expect(Math.abs(passed - 1 / 60)).toBeLessThan(0.0005);
      expect(Math.abs(time - (now - 5 - LATENCY))).toBeLessThan(0.011);
    }
  });

  it('stands still until the first sound comes out', () => {
    const clock = new SpeakerClock({
      currentTime: 0.02,
      outputLatency: 0,
      getOutputTimestamp: () => ({ contextTime: 0, performanceTime: 0 }),
    });
    expect(clock.read()).toBe(0);
    now += 0.1;
    expect(clock.read()).toBe(0);
  });

  it.each([
    ['Linux x86_64', 163, 0.04, 0],
    ['Linux x86_64', 164, LATENCY, 2],
    ['Win32', 163, LATENCY, 2],
  ])(
    'on %s, Firefox %i is asked for its latency only if it can stand it',
    async (platform, version, latency, questions) => {
      vi.resetModules();
      vi.stubGlobal('navigator', { platform, userAgent: `Gecko/20100101 Firefox/${version}.0` });
      const { SpeakerClock } = await import('../../src/audio/speaker-clock');
      let asked = 0;
      const clock = new SpeakerClock({
        get currentTime() {
          return now - 4;
        },
        get outputLatency() {
          asked++;
          return LATENCY;
        },
        getOutputTimestamp() {
          asked++;
          return { contextTime: now - 4 - LATENCY, performanceTime: (now - LATENCY) * 1000 };
        },
      });
      expect(clock.read()).toBeCloseTo(1 - latency, 6);
      expect(asked).toBe(questions);
    },
  );

  it('follows at once when the device jumps', () => {
    let shift = 0;
    const clock = new SpeakerClock({
      get currentTime() {
        return now - 5 - shift;
      },
      outputLatency: LATENCY,
      getOutputTimestamp: () => ({
        contextTime: now - 5 - shift - LATENCY,
        performanceTime: now * 1000,
      }),
    });
    for (let i = 0; i < 100; i++) {
      now += 1 / 60;
      clock.read();
    }
    shift = 0.7;
    now += 1 / 60;
    expect(clock.read()).toBeCloseTo(now - 5 - 0.7 - LATENCY, 6);
  });
});
