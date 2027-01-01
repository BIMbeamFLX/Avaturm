import type { Avatar } from '../avatar/avatar';
import { type Look, TEST_LOOK } from '../avatar/looks';
import { cleanFace } from '../track/clean';
import type { LiveTrack } from '../track/live';

/** The avatar of a speaker: a figure on a canvas that does what the track says. */
export class Puppet {
  readonly canvas = document.createElement('canvas');
  /** What it looks like. */
  look = TEST_LOOK;
  /** Why the last file was refused, for whoever built it. */
  problem = '';
  /** There is a figure to show. */
  ready = false;

  private avatar: Avatar | null = null;
  private tint = '#ffffff';
  private loading: Promise<unknown> = Promise.resolve();
  private shown = '';
  private closed = false;

  constructor(private readonly track: LiveTrack) {}

  /** The colour of the speaker, as in CSS. */
  get colour(): string {
    return this.tint;
  }

  set colour(css: string) {
    this.tint = css;
    if (this.avatar) this.avatar.colour = css;
  }

  /** Get the test avatar, unless there is a figure already. */
  open(): Promise<void> {
    return this.next(async () => {
      if (!this.ready) await this.make(this.look);
    });
  }

  /** Change to another figure. If that fails, the old one stays. */
  load(look: Look): Promise<void> {
    return this.next(() => this.make(look));
  }

  /** Call once per animation frame while it is seen, with a moment of the recording. */
  show(time: number): void {
    if (!this.avatar || !this.ready) return;
    // As long as the tracker works, a moment may still get its face.
    const key = `${time} ${this.track.frames}`;
    if (key !== this.shown) this.avatar.show(cleanFace(this.track, time));
    this.shown = key;
    this.avatar.draw();
  }

  close(): void {
    this.closed = true;
    if (!this.avatar) return;
    this.avatar.close();
    // Browsers allow only a few of these at a time, and would take one from a canvas that is seen.
    this.canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext();
  }

  /** One after the other, so the last file wins and not the smallest. */
  private next(work: () => Promise<void>): Promise<void> {
    const done = this.loading.then(work);
    this.loading = done.catch(() => {});
    return done;
  }

  private async make(look: Look): Promise<void> {
    // three.js is large, and not everybody looks at avatars.
    const { Avatar } = await import('../avatar/avatar');
    if (this.closed) return;
    this.avatar ??= new Avatar(this.canvas);
    this.avatar.colour = this.tint;
    await this.avatar.load(look.source);
    this.look = look;
    this.ready = true;
  }
}
