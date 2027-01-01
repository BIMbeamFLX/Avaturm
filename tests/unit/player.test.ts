import { expect, it, vi } from 'vitest';
import type { ToWorklet } from '../../src/audio/messages';

vi.mock('../../src/audio/mixer-worklet.ts?worker&url', () => ({ default: '' }));
const sent: ToWorklet[] = [];
const awake = Promise.withResolvers<void>();
const node = { connect: () => node, port: { postMessage: (m: ToWorklet) => sent.push(m) } };
vi.stubGlobal('Worker', class {});
vi.stubGlobal('GainNode', function () {
  return node;
});
vi.stubGlobal('AudioWorkletNode', function () {
  return node;
});
vi.stubGlobal(
  'AudioContext',
  class {
    audioWorklet = { addModule: async () => {} };
    resume = () => awake.promise;
  },
);
const { Player } = await import('../../src/audio/player');

it('lets a Pause have the last word while the sound card still wakes up', async () => {
  const player = await Player.create();
  const playing = player.play();
  player.pause();
  awake.resolve();
  await playing;
  expect(sent).toEqual([
    { type: 'play', on: true },
    { type: 'play', on: false },
  ]);
});
