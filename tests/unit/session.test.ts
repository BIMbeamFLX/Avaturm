import { beforeEach, expect, it, vi } from 'vitest';
import type { Speaker } from '../../src/studio/speaker';

const player = vi.hoisted(() => ({
  time: 0,
  open: vi.fn(async () => {}),
  channels: vi.fn(),
  seek: vi.fn(),
  play: vi.fn(async () => {}),
  pause: vi.fn(),
  setVolume: vi.fn(),
}));
const openSpeaker = vi.hoisted(() => vi.fn());
vi.mock('../../src/audio/player', () => ({ Player: { create: async () => player } }));
vi.mock('../../src/studio/speaker', () => ({ Speaker: { open: openSpeaker } }));

const { Session } = await import('../../src/studio/session');

const file = (name: string) => new File([], name);
const speaker = () =>
  ({
    offset: 0,
    duration: 10,
    hasSound: true,
    tracking: { begun: Number.POSITIVE_INFINITY },
    seek() {},
  }) as unknown as Speaker;

beforeEach(() => vi.clearAllMocks());

it('plays when Play is pressed before all files are open', async () => {
  const session = new Session();
  const second = Promise.withResolvers<Speaker>();
  openSpeaker.mockResolvedValueOnce(speaker()).mockReturnValueOnce(second.promise);
  const added = session.add([file('anna.mp4'), file('jonas.mp4')]);
  await vi.waitFor(() => expect(session.speakers).toHaveLength(1));
  await session.togglePlay();
  expect(player.play).not.toHaveBeenCalled();

  second.resolve(speaker());
  await added;
  await vi.waitFor(() => expect(player.play).toHaveBeenCalled());
});

it('keeps a jump that was made before the sound was ready', async () => {
  const session = new Session();
  openSpeaker.mockResolvedValueOnce(speaker());
  await session.add([file('anna.mp4')]);
  session.seek(5);
  await vi.waitFor(() => expect(player.seek).toHaveBeenCalled());
  expect(player.seek).toHaveBeenLastCalledWith(5, [0], 10);
});

it('stays quiet when more files arrive while nothing plays', async () => {
  const session = new Session();
  openSpeaker.mockResolvedValue(speaker());
  await session.add([file('anna.mp4')]);
  await session.add([file('jonas.mp4')]);
  await vi.waitFor(() => expect(player.seek).toHaveBeenCalledTimes(2));
  expect(player.play).not.toHaveBeenCalled();
});
