import type { PitchEngine } from './chain';

/** Placeholder until the engines have been compared. */
export function createEngine(): PitchEngine {
  const latency = 2048;
  const buffer = new Float32Array(latency);
  let at = 0;
  return {
    latency,
    warmup: latency,
    set() {},
    reset: () => void buffer.fill(0),
    process(input, output) {
      for (let i = 0; i < input.length; i++) {
        output[i] = buffer[at]!;
        buffer[at] = input[i]!;
        at = (at + 1) % latency;
      }
    },
  };
}
