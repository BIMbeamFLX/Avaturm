import { beforeEach, expect, test, vi } from 'vitest';
import { BLOCK, SAMPLE_RATE } from '../../src/audio/format';
import type { Feed, Status, ToFeeder, ToWorklet } from '../../src/audio/messages';
import { NATURAL } from '../../src/voice/settings';

/** What a browser gives an audio worklet. */
interface Processor {
  port: { onmessage: (e: { data: ToWorklet }) => void };
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}

const LENGTH = 2 * SAMPLE_RATE;
const sine = (frame: number) => 0.5 * Math.sin((2 * Math.PI * 200 * frame) / SAMPLE_RATE);
/** The largest step between two samples of that sine. */
const STEP = (0.5 * 2 * Math.PI * 200) / SAMPLE_RATE;

let create: new () => Processor;
const reports: Status[] = [];

beforeEach(async () => {
  reports.length = 0;
  vi.resetModules();
  vi.stubGlobal('currentFrame', 0);
  vi.stubGlobal(
    'AudioWorkletProcessor',
    class {
      port = { postMessage: (status: Status) => void reports.push(status) };
    },
  );
  vi.stubGlobal('registerProcessor', (_: string, type: typeof create) => {
    create = type;
  });
  await import('../../src/audio/mixer-worklet');
});

/** Play a sine whose feeder delivers 100 ms per call, in the blocks that `delivers` names. */
function play(delivers: (block: number) => boolean): { sound: number[]; states: string[] } {
  const processor = new create();
  const send = (data: ToWorklet) => processor.port.onmessage({ data });
  let next = Infinity;
  const feed = {
    onmessage: (_: { data: Feed }) => {},
    postMessage: (message: ToFeeder) => {
      if (message.type === 'start') next = message.at[0]!;
    },
  };
  send({ type: 'open', speakers: 1, feed: feed as unknown as MessagePort });
  send({ type: 'seek', epoch: 1, position: 0, offsets: [0], length: LENGTH });
  send({ type: 'play', on: true });

  const sound: number[] = [];
  const states: string[] = [];
  for (let block = 0; block < 600; block++) {
    const [left, right] = [new Float32Array(BLOCK), new Float32Array(BLOCK)];
    processor.process([], [[left, right]]);
    sound.push(...left);
    states.push(reports.at(-1)!.state);
    if (!delivers(block) || next >= LENGTH) continue;
    const pcm = Float32Array.from({ length: 4800 }, (_, i) => sine(next + i));
    feed.onmessage({ data: { epoch: 1, index: 0, chunk: { start: next, left: pcm, right: pcm } } });
    next += pcm.length;
  }
  return { sound, states };
}

const largestStep = (sound: readonly number[]) =>
  sound.reduce((most, x, i) => Math.max(most, Math.abs(x - (sound[i - 1] ?? 0))), 0);

test('a feeder that falters after a jump is not heard', () => {
  const { sound, states } = play((block) => block < 1 || block > 25);
  const from = states.indexOf('playing');
  expect(states.slice(from, from + 300).every((state) => state === 'playing')).toBe(true);
  expect(largestStep(sound)).toBeLessThan(1.2 * STEP);
});

test('when sound runs out, it fades and comes back without a click', () => {
  const { sound, states } = play((block) => block < 8 || block > 300);
  expect(states.join(' ')).toMatch(/playing waiting.* playing/);
  expect(largestStep(sound)).toBeLessThan(1.5 * STEP);
});

test.each([1, 2, 3, 4, 5])('a jump back %i blocks before the end plays on', (before) => {
  const processor = new create();
  const send = (data: ToWorklet) => processor.port.onmessage({ data });
  const next = () => processor.process([], [[new Float32Array(BLOCK), new Float32Array(BLOCK)]]);
  const silence = new Float32Array(LENGTH);
  const feed = {
    onmessage: (_: { data: Feed }) => {},
    postMessage(message: ToFeeder) {
      if (message.type !== 'start') return;
      const all = { start: 0, left: silence, right: silence };
      feed.onmessage({ data: { epoch: message.epoch, index: 0, chunk: all } });
      feed.onmessage({ data: { epoch: message.epoch, index: 0 } });
    },
  };
  const jump = (epoch: number, position: number) =>
    send({ type: 'seek', epoch, position, offsets: [0], length: LENGTH });
  send({ type: 'open', speakers: 1, feed: feed as unknown as MessagePort });
  send({ type: 'play', on: true });
  jump(1, LENGTH - 10 * BLOCK);
  while (reports.at(-1)?.state !== 'playing') next();
  for (let block = 1; block < 10 - before; block++) next();
  jump(2, 0);
  for (let block = 0; block < 100; block++) next();
  expect(reports.at(-1)).toMatchObject({ epoch: 2, state: 'playing' });
});

/** Play a wave, and after some blocks replace its file by one that can be muted. */
function replace(blocks: number, audible: boolean): number[] {
  const processor = new create();
  const send = (data: ToWorklet) => processor.port.onmessage({ data });
  const all = Float32Array.from({ length: LENGTH }, (_, i) => sine(i));
  const open = (epoch: number, audible: boolean) => {
    const feed = {
      onmessage: (_: { data: Feed }) => {},
      close() {},
      postMessage(message: ToFeeder) {
        if (message.type !== 'start') return;
        const chunk = { start: 0, left: all, right: all };
        feed.onmessage({ data: { epoch, index: 0, chunk } });
      },
    };
    send({ type: 'open', speakers: 1, feed: feed as unknown as MessagePort });
    // The file of a second speaker is still to come. An error would silence a browser for good.
    const channel = { voice: NATURAL, audible };
    send({ type: 'channels', channels: [channel, channel] });
    send({ type: 'seek', epoch, position: 0, offsets: [0], length: LENGTH });
  };
  const sound: number[] = [];
  const next = () => {
    const [left, right] = [new Float32Array(BLOCK), new Float32Array(BLOCK)];
    processor.process([], [[left, right]]);
    sound.push(...left);
  };
  open(1, true);
  send({ type: 'play', on: true });
  while (reports.at(-1)?.state !== 'playing') next();
  for (let i = 0; i < 20 + blocks; i++) next();
  open(2, audible);
  for (let i = 0; i < 200; i++) next();
  expect(reports.at(-1)).toMatchObject({ epoch: 2, state: 'playing' });
  return sound;
}

test.each([0, 1, 2, 3, 4, 5, 6, 7])('new files do not click, %i blocks into a wave', (blocks) => {
  expect(largestStep(replace(blocks, true))).toBeLessThan(1.2 * STEP);
});

test('what is said after new files have been opened counts for them', () => {
  const sound = replace(0, false);
  expect(sound.slice(0, -100 * BLOCK).some((x) => x !== 0)).toBe(true);
  expect(sound.slice(-100 * BLOCK).every((x) => x === 0)).toBe(true);
});
