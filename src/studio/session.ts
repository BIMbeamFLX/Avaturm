import { SAMPLE_RATE } from '../audio/format';
import type { Status } from '../audio/messages';
import { Player } from '../audio/player';
import { testAvatar } from '../avatar/test-avatar';
import { NATURAL, type VoiceSettings } from '../voice/settings';
import { type Conversation, listen } from './conversation';
import { namesOf } from './names';
import { download, type Episode, exportEpisode, fileName } from './save';
import { Speaker } from './speaker';

export const MAX_SPEAKERS = 4;

/** Trackers that run at the same time. More than six get into each other's way. */
const MAX_TRACKERS = Math.min(6, Math.max(1, Math.floor(navigator.hardwareConcurrency / 2)));

/** No recording starts later than a day into the episode. */
const LATEST_START = 86_400;

const listed = (speakers: readonly Speaker[]) =>
  new Intl.ListFormat('en').format(speakers.map((s) => s.name));

const unreadable = ({ name }: File) =>
  `${name} cannot be read right now. If it was moved, remove it and add it again.`;

/** Everything that is on the desk: the speakers, the playhead and what is running. */
export class Session {
  title = '';
  readonly speakers: Speaker[] = [];
  selected: Speaker | null = null;
  /** The avatars are seen, not the videos. */
  avatars = false;
  playing = false;
  /** Name of the file that is being opened. One without an index is read to its end for that. */
  opening: string | null = null;
  /** What is being exported, and the share 0..1 of it that is done. */
  exporting: { what: 'audio' | 'video'; done: number } | null = null;
  /** The speaker whose original is heard while a button is held. */
  bypassed: Speaker | null = null;

  /** Something on the desk has changed. */
  onchange: () => void = () => {};
  /** More of the recordings has been heard or tracked. Comes many times per second. */
  onprogress: () => void = () => {};
  /** Something the user must know. */
  onmessage: (text: string) => void = () => {};

  private player: Promise<Player> | null = null;
  private ready: Player | null = null;
  private adding: Promise<void> = Promise.resolve();
  private loading: Promise<void> = Promise.resolve();
  private position = 0;
  private nextId = 1;
  private trackers = 0;
  private abort: AbortController | null = null;
  private peaks: Status['peaks'] = { channels: [], master: 0 };
  private volume = 1;
  private talk: Conversation | null = null;
  private relisten: ReturnType<typeof setTimeout> | null = null;

  /** Seconds until the last speaker has ended. */
  get duration(): number {
    return Math.max(0, ...this.speakers.map((s) => s.offset + s.duration));
  }

  /** Playhead in seconds: the moment that is heard right now. */
  get time(): number {
    return Math.min(this.duration, this.ready?.time ?? this.position);
  }

  /** Who speaks when. */
  get conversation(): Conversation {
    this.talk ??= listen(this.speakers);
    return this.talk;
  }

  /** Share 0..1 of all videos that has been tracked, or null when no tracker works. */
  get tracked(): number | null {
    const good = this.speakers.filter((s) => s.tracking.step !== 'failed');
    if (good.every((s) => s.tracking.step === 'done')) return null;
    const sum = (of: (s: Speaker) => number) => good.reduce((n, s) => n + of(s), 0);
    return sum((s) => s.duration * s.tracking.progress) / sum((s) => s.duration);
  }

  /** There is work that would be lost with the page. */
  get unsaved(): boolean {
    return this.abort !== null || this.speakers.some((s) => this.isUnsaved(s));
  }

  /** There is work on this speaker that would be lost with them. */
  isUnsaved({ tracking: { saved, step }, edited }: Speaker): boolean {
    return edited || (!saved && (step === 'running' || step === 'done'));
  }

  isHeard(speaker: Speaker): boolean {
    return speaker.solo || (!speaker.muted && !this.speakers.some((s) => s.solo));
  }

  /** Peaks 0..1 since the last call, per speaker and for the sum. Nothing for the unheard. */
  takePeaks(): Status['peaks'] {
    const { channels, master } = this.peaks;
    this.peaks = { channels: [], master: 0 };
    return {
      channels: this.speakers.map((s, i) => (this.isHeard(s) ? (channels[i] ?? 0) : 0)),
      master,
    };
  }

  /** One after the other, also when more files are dropped while the first ones are opened. */
  add(files: readonly File[]): Promise<void> {
    this.adding = this.adding.then(() => this.open(files));
    return this.adding;
  }

  private async open(files: readonly File[]): Promise<void> {
    const names = namesOf(files.map((file) => file.name));
    for (const [i, file] of files.entries()) {
      const { name, size, lastModified } = file;
      const isThis = ({ file: f }: Speaker) =>
        f.name === name && f.size === size && f.lastModified === lastModified;
      if (this.speakers.some(isThis)) {
        this.onmessage(`${name} is on the table already.`);
        continue;
      }
      if (this.speakers.length >= MAX_SPEAKERS) {
        const more = files.length - i - 1;
        const who = more > 0 ? `${name} and ${more} more were` : `${name} was`;
        this.onmessage(`The studio has ${MAX_SPEAKERS} seats. ${who} not added.`);
        break;
      }
      const taken = new Set(this.speakers.map((s) => s.colour));
      const colour = [0, 1, 2, 3].find((c) => !taken.has(c)) ?? 0;
      this.opening = name;
      this.onchange();
      try {
        const speaker = await Speaker.open(file, names[i]!, this.nextId++, colour);
        speaker.ontracking = () => this.onprogress();
        speaker.tracking.onfail = (reason) =>
          this.onmessage(`The face in ${name} was not tracked. ${reason}`);
        speaker.ongone = () => this.onmessage(unreadable(file));
        speaker.onhole = (seconds) =>
          this.onmessage(`${name} has gaps. ${seconds.toFixed(1)} s of its sound are missing.`);
        speaker.onsound = () => {
          // Comes many times per second, but finding out who speaks takes a while.
          this.relisten ??= setTimeout(() => {
            this.relisten = null;
            this.talk = null;
            this.onprogress();
          }, 500);
        };
        if (this.playing || this.time > 0) speaker.seek(this.time);
        this.speakers.push(speaker);
        this.cast(speaker);
        this.talk = null;
        this.selected ??= speaker;
        if (!speaker.hasSound) this.onmessage(`${name} has no sound this browser can play.`);
      } catch (e) {
        this.onmessage(`${name} was not added. ${e instanceof Error ? e.message : e}`);
      }
    }
    this.opening = null;
    this.onchange();
    void this.reload();
    this.hireTrackers();
  }

  remove(speaker: Speaker): void {
    const index = this.speakers.indexOf(speaker);
    if (index < 0) return;
    speaker.close();
    this.speakers.splice(index, 1);
    this.talk = null;
    if (this.selected === speaker) {
      this.selected = this.speakers[Math.min(index, this.speakers.length - 1)] ?? null;
    }
    this.onchange();
    void this.reload();
  }

  select(speaker: Speaker): void {
    this.selected = speaker;
    this.onchange();
  }

  /** Show the avatars of all speakers, or their videos. */
  showAvatars(on: boolean): void {
    this.avatars = on;
    for (const speaker of this.speakers) this.cast(speaker);
    this.onchange();
  }

  /** Give a speaker the avatar in a GLB file, or null for the test avatar. */
  async dress(speaker: Speaker, file: File | null): Promise<void> {
    const { puppet } = speaker;
    const { avatars } = this;
    try {
      await puppet.load(file);
      puppet.problem = '';
      // Whoever has gone back to the videos in the meantime wants to see them.
      const isWanted = this.speakers.includes(speaker) && this.avatars === avatars;
      if (isWanted) return this.showAvatars(true);
    } catch (e) {
      const name = file?.name ?? 'The test avatar';
      puppet.problem = `${name} cannot be used. ${e instanceof Error ? e.message : String(e)}`;
    }
    this.onchange();
  }

  rename(speaker: Speaker, name: string): void {
    speaker.name = name.trim() || speaker.name;
    this.onchange();
  }

  setVoice(speaker: Speaker, voice: Partial<VoiceSettings>): void {
    speaker.voice = { ...speaker.voice, ...voice };
    // Without sound, there is no voice to lose.
    speaker.edited ||= speaker.hasSound;
    this.updateChannels();
    // What lies ready for Play still has the old voice.
    if (!this.playing) this.seekSound(this.time);
  }

  setMuted(speaker: Speaker, on: boolean): void {
    speaker.muted = on;
    this.updateChannels();
  }

  setSolo(speaker: Speaker, on: boolean): void {
    speaker.solo = on;
    this.updateChannels();
  }

  setOffset(speaker: Speaker, seconds: number): void {
    const { time } = this;
    speaker.offset = Math.min(LATEST_START, Math.max(0, seconds));
    speaker.edited = true;
    this.talk = null;
    this.seek(time);
    this.onchange();
  }

  /** Let the original of one speaker be heard, or null for the changed voices. */
  bypass(speaker: Speaker | null): void {
    this.bypassed = speaker;
    this.updateChannels();
  }

  /** What the person at the desk hears. Exports are not affected. */
  setVolume(gain: number): void {
    this.volume = gain;
    this.ready?.setVolume(gain);
  }

  seek(time: number): void {
    this.seekSound(time);
    for (const speaker of this.speakers) speaker.seek(this.position);
  }

  async togglePlay(): Promise<void> {
    if (this.playing) {
      this.playing = false;
      this.ready?.pause();
    } else if (this.speakers.length > 0) {
      const atEnd = this.time >= this.duration - 0.05;
      if (atEnd || this.speakers.some((s) => s.followsTracker)) this.seek(atEnd ? 0 : this.time);
      this.playing = true;
      // The sound card may take a second to wake up.
      this.onchange();
      await this.loading;
      if (this.playing) await this.ready?.play();
    }
    this.onchange();
  }

  /**
   * Call once per animation frame: moves the pictures to what is heard. After Pause, too: the sound
   * that is on its way to the loudspeaker is still to come.
   */
  tick(): void {
    const { time } = this;
    for (const speaker of this.speakers) speaker.tick(time);
  }

  saveTracks(): void {
    const tracked = this.speakers.filter((s) => s.tracking.result);
    for (const { tracking, file } of tracked) {
      download(tracking.result!, fileName(file.name.replace(/\.[^.]+$/, ''), '.track.json'));
      tracking.saved = true;
    }
    if (tracked.length > 1) {
      const files = `${tracked.length} face tracks go to your downloads.`;
      this.onmessage(`${files} If the browser asks, allow several files.`);
    }
  }

  /**
   * Save the sound of the episode, or a video with the avatar of everybody on the table. Must start
   * with a click, or the browser refuses to ask where to save.
   */
  async export(what: 'audio' | 'video'): Promise<void> {
    if (this.abort) return;
    const voices = this.speakers.filter((s) => s.hasSound);
    const heard = voices.filter((s) => this.isHeard(s));
    if (heard.length === 0 && (what === 'audio' || voices.length > 0)) {
      this.onmessage('Nobody can be heard. Unmute a speaker first.');
      return;
    }
    let note = '';
    if (heard.length < voices.length) {
      const others = listed(voices.filter((s) => !this.isHeard(s)));
      note =
        what === 'audio'
          ? `${others} cannot be heard right now, so the export leaves them out.`
          : `${others} cannot be heard right now. The video shows them without a voice.`;
    }
    // Whatever is changed from now on is not in this export. A recording without sound has only its
    // start, and that is seen in a video.
    const isIn = (s: Speaker) => (s.hasSound ? heard.includes(s) : what === 'video');
    const edited = this.speakers.filter((s) => s.edited && isIn(s));
    for (const speaker of edited) speaker.edited = false;
    this.abort = new AbortController();
    try {
      const episode: Episode = {
        voices: heard.map(({ recording, voice, offset }) => ({
          file: recording,
          voice,
          offset: Math.round(offset * SAMPLE_RATE),
        })),
        length: Math.round(this.duration * SAMPLE_RATE),
      };
      if (what === 'video') {
        episode.cast = this.speakers.map(({ name, puppet, tracking, offset }) => ({
          name,
          avatar: puppet.file ?? testAvatar(),
          colour: puppet.colour,
          track: tracking.track.moves,
          offset,
        }));
      }
      const copied = await exportEpisode(episode, this.title, this.abort.signal, (done) => {
        // Before this, the dialog for the place lies over the page.
        if (note && !this.exporting) this.onmessage(note);
        this.exporting = { what, done };
        this.onprogress();
      });
      const copy = copied ? ' A copy stays in this browser until you open Avaturm again.' : '';
      this.onmessage(`The ${what} is saved.${copy}`);
    } catch (e) {
      for (const speaker of edited) speaker.edited = true;
      if (!(e instanceof DOMException && e.name === 'AbortError')) {
        this.onmessage(`The export failed. ${e instanceof Error ? e.message : String(e)}`);
      }
    } finally {
      this.abort = null;
      this.exporting = null;
      this.onchange();
    }
  }

  cancelExport(): void {
    this.abort?.abort();
  }

  /** Put a speaker on the stage as the others are. The video goes on until the avatar is there. */
  private cast(speaker: Speaker): void {
    const { puppet } = speaker;
    speaker.act(this.avatars && puppet.ready, this.time);
    if (!this.avatars || puppet.ready) return;
    puppet.open().then(
      () => speaker.act(this.avatars, this.time),
      (e) => {
        const reason = e instanceof Error ? e.message : String(e);
        this.onmessage(`The avatars cannot be shown. ${reason}`);
        this.showAvatars(false);
      },
    );
  }

  private seekSound(time: number): void {
    this.position = Math.min(this.duration, Math.max(0, time));
    this.ready?.seek(
      this.position,
      this.speakers.map((s) => s.offset),
      this.duration,
    );
    // The player may have stopped at the end in the meantime, or it has just been opened.
    if (this.playing) void this.ready?.play();
  }

  /** Give the player the current files. Runs one after the other. */
  private reload(): Promise<void> {
    this.loading = this.loading.then(async () => {
      try {
        this.player ??= Player.create();
        const player = await this.player;
        player.onstatus = (status) => this.follow(status);
        const files = this.speakers.map((s) => s.recording);
        player.ongone = (index) => this.onmessage(unreadable(files[index]!));
        await player.open(files);
        // Somebody may have jumped or pressed Play before the player was ready.
        const { time } = this;
        this.ready = player;
        player.setVolume(this.volume);
        this.updateChannels();
        if (this.speakers.length === 0) this.playing = false;
        // The pictures stay as they are: they may still follow their trackers.
        this.seekSound(time);
      } catch (e) {
        this.onmessage(`Sound does not work. ${e instanceof Error ? e.message : String(e)}`);
      }
    });
    return this.loading;
  }

  private follow({ state, position, peaks }: Status): void {
    peaks.channels.forEach((peak, i) => {
      this.peaks.channels[i] = Math.max(peak, this.peaks.channels[i] ?? 0);
    });
    this.peaks.master = Math.max(peaks.master, this.peaks.master);
    if (this.playing && state === 'paused' && position >= this.duration * SAMPLE_RATE) {
      this.playing = false;
      // After Play and a jump to the end it has not got going yet, and a further jump would play.
      this.ready?.pause();
      this.onchange();
    }
  }

  private updateChannels(): void {
    this.ready?.channels(
      this.speakers.map((s) => ({
        voice: s === this.bypassed ? { ...NATURAL, level: s.voice.level } : s.voice,
        audible: this.isHeard(s),
      })),
    );
    this.onchange();
  }

  /** Give every free tracker a stretch of the speaker who has got the least so far. */
  private hireTrackers(): void {
    while (this.trackers < MAX_TRACKERS) {
      const least = Math.min(...this.speakers.map((s) => s.tracking.begun));
      const next = this.speakers.find((s) => s.tracking.begun === least);
      if (!next || least === Infinity) return;
      this.trackers++;
      void next.tracking.trackNext().then(() => {
        this.trackers--;
        this.hireTrackers();
      });
    }
  }
}
