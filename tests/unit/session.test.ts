import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Status } from '../../src/audio/messages';
import type { ChannelSettings } from '../../src/audio/mixer';
import { looks, TEST_LOOK } from '../../src/avatar/looks';
import type { Speaker } from '../../src/studio/speaker';
import { NATURAL } from '../../src/voice/settings';

const player = vi.hoisted(() => ({
  time: 0,
  onstatus: (_: Status) => {},
  ongone: (_: number) => {},
  open: vi.fn(async () => {}),
  channels: vi.fn((_: ChannelSettings[]) => {}),
  seek: vi.fn(),
  play: vi.fn(async () => {}),
  pause: vi.fn(),
  setVolume: vi.fn(),
}));
const openSpeaker = vi.hoisted(() => vi.fn());
const exportEpisode = vi.hoisted(() => vi.fn());
const download = vi.hoisted(() => vi.fn());
vi.mock('../../src/audio/player', () => ({ Player: { create: async () => player } }));
vi.mock('../../src/studio/speaker', () => ({ Speaker: { open: openSpeaker } }));
vi.mock('../../src/studio/save', () => ({
  exportEpisode,
  download,
  fileName: (name: string, ending: string) => name + ending,
}));

vi.stubGlobal('document', { baseURI: 'https://studio.test/app/' });

const { Session } = await import('../../src/studio/session');

const speaker = (file: File) =>
  ({
    file,
    recording: file,
    name: file.name,
    offset: 0,
    duration: 10,
    hasSound: true,
    muted: false,
    solo: false,
    voice: { ...NATURAL },
    tracking: {
      step: 'running',
      progress: 0,
      saved: false,
      begun: Number.POSITIVE_INFINITY,
      track: { moves: [file.name] },
    },
    puppet: {
      look: TEST_LOOK,
      colour: '#ffb14e',
      problem: '',
      ready: false,
      open: vi.fn(async () => {}),
      load: vi.fn(async () => {}),
    },
    act: vi.fn(),
    seek: vi.fn(),
    tick: vi.fn(),
    close() {},
  }) as unknown as Speaker;
const anna = new File([], 'anna.mp4');
const jonas = new File([], 'jonas.mp4');
const robot = { name: 'robot', source: new Blob() };

let session: InstanceType<typeof Session>;
let messages: string[];

beforeEach(() => {
  vi.clearAllMocks();
  player.time = 0;
  openSpeaker.mockImplementation(async (file: File) => speaker(file));
  exportEpisode.mockImplementation(async (_episode, _title, _signal, onprogress) => {
    onprogress(0);
    return false;
  });
  session = new Session();
  messages = [];
  session.onmessage = (text) => messages.push(text);
});

describe('opening files', () => {
  it('plays when Play is pressed before all of them are there', async () => {
    const second = Promise.withResolvers<Speaker>();
    openSpeaker.mockResolvedValueOnce(speaker(anna)).mockReturnValueOnce(second.promise);
    const added = session.add([anna, jonas]);
    await vi.waitFor(() => expect(session.speakers).toHaveLength(1));
    await session.togglePlay();
    expect(player.play).not.toHaveBeenCalled();

    const late = speaker(jonas);
    second.resolve(late);
    await added;
    // Its pictures go with the playhead at once, not with the tracker any more.
    expect(late.seek).toHaveBeenCalled();
    await vi.waitFor(() => expect(player.play).toHaveBeenCalled());
  });

  it('keeps a jump that was made before the sound was ready', async () => {
    await session.add([anna]);
    session.seek(5);
    await vi.waitFor(() => expect(player.seek).toHaveBeenCalled());
    expect(player.seek).toHaveBeenLastCalledWith(5, [0], 10);
  });

  it('stays quiet when more of them arrive while nothing plays', async () => {
    await session.add([anna]);
    await session.add([jonas]);
    await vi.waitFor(() => expect(player.seek).toHaveBeenCalledTimes(2));
    expect(player.play).not.toHaveBeenCalled();
  });

  it('names the file that is being opened', async () => {
    const first = Promise.withResolvers<Speaker>();
    openSpeaker.mockReturnValueOnce(first.promise);
    const seen: (string | null)[] = [];
    session.onchange = () => seen.push(session.opening);
    const added = session.add([anna, jonas]);
    await vi.waitFor(() => expect(session.opening).toBe('anna.mp4'));
    first.reject(new Error('It is not a video.'));
    await added;
    expect(seen).toEqual(['anna.mp4', 'jonas.mp4', null]);
    expect(messages).toEqual(['anna.mp4 was not added. It is not a video.']);
  });

  it('takes nobody twice when the files are dropped again', async () => {
    await session.add([anna]);
    await session.add([anna, jonas]);
    expect(session.speakers.map((s) => s.name)).toEqual(['anna.mp4', 'jonas.mp4']);
    expect(messages).toEqual(['anna.mp4 is on the table already.']);
  });

  it('names a file that cannot be read any more, and one that has gaps', async () => {
    await session.add([anna, jonas]);
    await vi.waitFor(() => expect(player.seek).toHaveBeenCalled());
    player.ongone(1);
    session.speakers[0]!.onhole(3.14159);
    session.speakers[0]!.ongone();
    expect(messages).toEqual([
      'jonas.mp4 cannot be read right now. If it was moved, remove it and add it again.',
      'anna.mp4 has gaps. 3.1 s of its sound are missing.',
      'anna.mp4 cannot be read right now. If it was moved, remove it and add it again.',
    ]);
  });
});

it('shows at once that it plays, even if the sound card still has to wake up', async () => {
  await session.add([anna]);
  await vi.waitFor(() => expect(player.seek).toHaveBeenCalled());
  const awake = Promise.withResolvers<void>();
  player.play.mockReturnValueOnce(awake.promise);
  const seen: boolean[] = [];
  session.onchange = () => seen.push(session.playing);
  const pressed = session.togglePlay();
  expect(seen).toEqual([true]);
  awake.resolve();
  await pressed;
});

describe('avatars', () => {
  it('shows them for all speakers, and for those who come later', async () => {
    await session.add([anna]);
    session.showAvatars(true);
    player.time = 3;
    await session.add([jonas]);
    for (const { act, puppet } of session.speakers) {
      expect(act).toHaveBeenLastCalledWith(true, expect.any(Number));
      expect(puppet.open).toHaveBeenCalled();
    }
    session.showAvatars(false);
    for (const { act } of session.speakers) expect(act).toHaveBeenLastCalledWith(false, 3);
  });

  it('lets the video go on until the avatar is there', async () => {
    await session.add([anna]);
    const [{ act, puppet }] = session.speakers as [Speaker];
    const there = Promise.withResolvers<void>();
    vi.mocked(puppet.open).mockReturnValue(there.promise);
    session.showAvatars(true);
    expect(act).not.toHaveBeenCalledWith(true, expect.anything());
    there.resolve();
    await vi.waitFor(() => expect(act).toHaveBeenLastCalledWith(true, 0));
  });

  it('goes back to the videos when they cannot be shown', async () => {
    await session.add([anna]);
    const [{ act, puppet }] = session.speakers as [Speaker];
    vi.mocked(puppet.open).mockRejectedValue(new Error('No WebGL.'));
    session.showAvatars(true);
    await vi.waitFor(() => expect(session.avatars).toBe(false));
    expect(act).toHaveBeenLastCalledWith(false, 0);
    expect(messages).toEqual(['The avatars cannot be shown. No WebGL.']);
  });

  it('shows the one that has been loaded, or tells its speaker what is wrong', async () => {
    await session.add([anna]);
    const [who] = session.speakers as [Speaker];
    vi.mocked(who.puppet.load).mockRejectedValueOnce(new Error('The bone Head is missing.'));
    await session.dress(who, robot);
    expect(who.puppet.problem).toBe('robot cannot be used. The bone Head is missing.');
    expect(session.avatars).toBe(false);
    expect(looks).not.toContain(robot);

    await session.dress(who, robot);
    expect(who.puppet.load).toHaveBeenLastCalledWith(robot);
    expect(who.puppet.problem).toBe('');
    expect(session.avatars).toBe(true);
    // Now the others can have it, too.
    expect(looks).toContain(robot);
  });

  it('leaves the videos alone when somebody decides for them while a file is loaded', async () => {
    await session.add([anna, jonas]);
    const [first, second] = session.speakers as [Speaker, Speaker];
    const load = async ({ puppet }: Speaker, meanwhile: () => void) => {
      const loaded = Promise.withResolvers<void>();
      vi.mocked(puppet.load).mockReturnValueOnce(loaded.promise);
      const dressed = session.dress(first, robot);
      meanwhile();
      loaded.resolve();
      await dressed;
    };
    session.showAvatars(true);
    await load(first, () => session.showAvatars(false));
    expect(session.avatars).toBe(false);
    await load(first, () => session.remove(first));
    expect(session.avatars).toBe(false);
    expect(second.act).not.toHaveBeenLastCalledWith(true, expect.anything());
  });
});

describe('two speakers', () => {
  let first: Speaker;
  let second: Speaker;
  const heard = () => player.channels.mock.lastCall![0];
  const set = ({ tracking }: Speaker, state: object) => Object.assign(tracking, state);

  beforeEach(async () => {
    await session.add([anna, jonas]);
    [first, second] = session.speakers as [Speaker, Speaker];
    await vi.waitFor(() => expect(player.seek).toHaveBeenCalled());
  });

  it('lets only solo speakers be heard, even muted ones', () => {
    const audible = () => heard().map((channel) => channel.audible);
    session.setMuted(second, true);
    expect(audible()).toEqual([true, false]);
    session.setSolo(second, true);
    expect(audible()).toEqual([false, true]);
    session.setSolo(second, false);
    expect(audible()).toEqual([true, false]);
  });

  it('plays the original at its level while the button is held', () => {
    session.setVoice(first, { pitch: -4, level: -6 });
    session.bypass(first);
    expect(heard()[0]!.voice).toEqual({ ...NATURAL, level: -6 });
    session.bypass(null);
    expect(heard()[0]!.voice).toEqual({ ...NATURAL, pitch: -4, level: -6 });
  });

  it('gets a voice ready that is chosen in the pause', async () => {
    session.seek(4);
    player.time = 4;
    player.seek.mockClear();
    session.setVoice(first, { pitch: -4 });
    expect(player.seek).toHaveBeenCalledExactlyOnceWith(4, [0, 0], 10);
    await session.togglePlay();
    session.setVoice(first, { pitch: -5 });
    expect(player.seek).toHaveBeenCalledTimes(1);
  });

  it('goes on moving the pictures until the last sound is heard', async () => {
    await session.togglePlay();
    await session.togglePlay();
    player.time = 3.1;
    session.tick();
    expect(first.tick).toHaveBeenLastCalledWith(3.1);
  });

  it('goes on playing after a jump, even if the player has just reached the end', async () => {
    await session.togglePlay();
    player.play.mockClear();
    session.seek(3);
    expect(player.play).toHaveBeenCalled();
  });

  it('stops the player, too, when it takes the episode for over', async () => {
    await session.togglePlay();
    const peaks = { channels: [], master: 0 };
    player.onstatus({ epoch: 1, state: 'paused', position: 480_000, at: 0, peaks });
    expect(session.playing).toBe(false);
    expect(player.pause).toHaveBeenCalled();
  });

  it('leaves failed speakers out of the progress', () => {
    set(first, { step: 'failed', progress: 0.1 });
    set(second, { progress: 0.5 });
    expect(session.tracked).toBe(0.5);
    set(second, { step: 'done', progress: 1 });
    expect(session.tracked).toBeNull();
  });

  it('warns before work is lost, and only then', async () => {
    expect(session.unsaved).toBe(true);
    set(first, { step: 'failed' });
    set(second, { step: 'done' });
    expect(session.unsaved).toBe(true);
    set(second, { saved: true });
    expect(session.unsaved).toBe(false);

    const running = Promise.withResolvers<void>();
    exportEpisode.mockReturnValueOnce(running.promise);
    const exported = session.export('audio');
    expect(session.unsaved).toBe(true);
    running.resolve();
    await exported;
    expect(session.unsaved).toBe(false);
  });

  it('warns before changed voices are lost, until they are exported', async () => {
    for (const s of [first, second]) set(s, { step: 'done', saved: true });
    session.setVoice(first, { pitch: -4 });
    session.setOffset(second, 2);
    expect([first, second].map((s) => session.isUnsaved(s))).toEqual([true, true]);

    exportEpisode.mockRejectedValueOnce(new DOMException('', 'AbortError'));
    await session.export('audio');
    expect(session.unsaved).toBe(true);

    const running = Promise.withResolvers<void>();
    exportEpisode.mockReturnValueOnce(running.promise);
    const exported = session.export('audio');
    session.setVoice(first, { pitch: -5 });
    running.resolve();
    await exported;
    expect([first, second].map((s) => session.isUnsaved(s))).toEqual([true, false]);
  });

  it('warns for the start of a recording without sound, until a video shows it', async () => {
    for (const s of [first, second]) set(s, { step: 'done', saved: true });
    Object.assign(first, { hasSound: false });
    session.setVoice(first, { pitch: -4 });
    expect(session.unsaved).toBe(false);
    session.setOffset(first, 2);
    await session.export('audio');
    expect(session.unsaved).toBe(true);
    await session.export('video');
    expect(session.unsaved).toBe(false);
  });

  it('goes on to warn for a voice that no export has, because it is muted', async () => {
    for (const s of [first, second]) set(s, { step: 'done', saved: true });
    session.setVoice(second, { pitch: -4 });
    session.setMuted(second, true);
    await session.export('video');
    expect(messages.at(-1)).toBe('The video is saved.');
    expect(session.unsaved).toBe(true);
  });

  it('says whom an export leaves out, once the place is chosen', async () => {
    Object.assign(second, { name: 'Jonas' });
    session.setSolo(first, true);
    exportEpisode.mockRejectedValueOnce(new DOMException('', 'AbortError'));
    await session.export('audio');
    expect(messages).toEqual([]);
    await session.export('audio');
    expect(messages[0]).toBe('Jonas cannot be heard right now, so the export leaves them out.');
    session.setSolo(first, false);
    messages.length = 0;
    await session.export('audio');
    expect(messages).toEqual(['The audio is saved.']);
  });

  it('shows everybody in a video, and lets those be heard who can be', async () => {
    const robot = new File([], 'robot.glb');
    Object.assign(first.puppet, { look: { name: 'robot', source: robot }, colour: '#8fbdff' });
    Object.assign(second, { name: 'Jonas' });
    session.title = 'Tower talk';
    session.setMuted(second, true);
    session.setOffset(first, 1.5);
    await session.export('video');
    expect(exportEpisode).toHaveBeenCalledExactlyOnceWith(
      {
        voices: [{ file: anna, voice: first.voice, offset: 72_000 }],
        length: 11.5 * 48_000,
        cast: [
          { name: 'anna.mp4', avatar: robot, colour: '#8fbdff', track: ['anna.mp4'], offset: 1.5 },
          {
            name: 'Jonas',
            avatar: 'https://studio.test/app/models/test-avatar.glb',
            colour: '#ffb14e',
            track: ['jonas.mp4'],
            offset: 0,
          },
        ],
      },
      'Tower talk',
      expect.any(AbortSignal),
      expect.any(Function),
    );
    expect(messages).toEqual([
      'Jonas cannot be heard right now. The video shows them without a voice.',
      'The video is saved.',
    ]);
    expect(first.edited).toBe(false);
  });

  it('makes a silent video only where there is no sound at all', async () => {
    for (const s of [first, second]) session.setMuted(s, true);
    await session.export('video');
    expect(messages).toEqual(['Nobody can be heard. Unmute a speaker first.']);
    for (const s of [first, second]) Object.assign(s, { hasSound: false });
    await session.export('audio');
    expect(exportEpisode).not.toHaveBeenCalled();
    await session.export('video');
    expect(exportEpisode).toHaveBeenCalledWith(
      expect.objectContaining({ voices: [] }),
      '',
      expect.any(AbortSignal),
      expect.any(Function),
    );
  });

  it('exports one thing at a time and says how far it is', async () => {
    const running = Promise.withResolvers<boolean>();
    exportEpisode.mockReturnValueOnce(running.promise);
    const exported = session.export('video');
    exportEpisode.mock.lastCall![3](0.25);
    expect(session.exporting).toEqual({ what: 'video', done: 0.25 });
    await session.export('audio');
    expect(exportEpisode).toHaveBeenCalledTimes(1);

    const signal: AbortSignal = exportEpisode.mock.lastCall![2];
    session.cancelExport();
    expect(signal.aborted).toBe(true);
    running.reject(signal.reason);
    await exported;
    expect(session.exporting).toBeNull();
    expect(messages).toEqual([]);

    exportEpisode.mockRejectedValueOnce(new Error('The disk is full.'));
    await session.export('video');
    exportEpisode.mockResolvedValueOnce(true);
    await session.export('video');
    expect(messages).toEqual([
      'The export failed. The disk is full.',
      'The video is saved. A copy stays in this browser until you open Avaturm again.',
    ]);
  });

  it('says that the browser may ask before it takes several tracks', () => {
    set(first, { result: new Blob() });
    session.saveTracks();
    expect(download).toHaveBeenCalledTimes(1);
    expect(messages).toEqual([]);
    set(second, { result: new Blob() });
    session.saveTracks();
    expect(download).toHaveBeenLastCalledWith(expect.any(Blob), 'jonas.track.json');
    expect(messages).toEqual([
      '2 face tracks go to your downloads. If the browser asks, allow several files.',
    ]);
  });

  it('starts nobody later than a day into the episode', () => {
    session.setOffset(first, 1e9);
    expect(first.offset).toBe(86_400);
    session.setOffset(first, -3);
    expect(first.offset).toBe(0);
  });
});
