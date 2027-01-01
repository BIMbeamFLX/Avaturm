import type { Avatar } from '../avatar/avatar';
import { keep, type Look, looks, TEST_LOOK } from '../avatar/looks';
import { cameraProblem, listCameras, openCamera } from '../live/camera';
import { type LiveFace, LiveTracker } from '../live/live-tracker';
import type { TrackFrame } from '../track/format';
import { forAvatar, type Neutral, neutralOf } from '../track/neutral';
import { takeTurns } from '../track/turns';
import { AvatarPicker } from './avatar-picker';
import { byId, find, setText } from './dom';
import { approach } from './numbers';
import { Portrait } from './portrait';
import { Wall } from './wall';

const MIDDLE = { x: 0.5, y: 0.5 };
/**
 * Screens run at up to 240 Hz. Drawing that often keeps the graphics card busy, and the tracker
 * has to wait for it: 37 ms instead of 28 ms per picture.
 */
const SHORTEST_MS = 13;
/** Seconds without news until the avatar goes to rest. One that stays as it was looks alive. */
const PATIENCE = 1;
/** Time to look away from the button, and how much of its end counts. */
const COUNTDOWN_MS = 3000;
const NEUTRAL_SECONDS = 0.5;
/** How often the numbers below the pictures change. */
const PACE_MS = 1000;

/** The webcam on the left, and on the right an avatar that does the same at the same time. */
export class Live {
  /** The webcam is on, or the browser is asked for it. */
  on = false;
  onchange: () => void = () => {};
  onmessage: (text: string) => void = () => {};

  private readonly root = byId('live');
  private readonly video = find<HTMLVideoElement>(this.root, 'video');
  private readonly note = byId('live-note');
  private readonly avatarNote = byId('avatar-note');
  private readonly picker = new AvatarPicker(byId('avatar'));
  private readonly devices = byId<HTMLSelectElement>('device');
  private readonly lines = byId<HTMLInputElement>('live-lines');
  private readonly neutralButton = byId<HTMLButtonElement>('neutral');
  private readonly pace = byId('pace');
  private readonly portrait = new Portrait(byId('webcam'), this.video);
  private readonly wall = new Wall(this.root);
  private readonly calm = matchMedia('(prefers-reduced-motion: reduce)');
  private air = -1;

  private avatar: Avatar | null = null;
  private look = looks[0]!;
  private loading: Promise<void> | null = null;
  private stream: MediaStream | null = null;
  private tracker: LiveTracker | null = null;
  /** Lets the trackers of recordings work side by side again. */
  private endTurns = () => {};
  /** Grows with every webcam that is asked for, so a late answer can be recognised. */
  private visit = 0;
  private face: LiveFace | null = null;
  /** When the newest face was taken, until it is drawn. */
  private fresh: number | null = null;
  /** The last half second. */
  private recent: TrackFrame[] = [];
  private neutral: Neutral | null = null;
  /** When the neutral face is taken. */
  private neutralAt: number | null = null;

  private drawn = 0;
  /** Seconds since the last picture of the webcam, and since the last answer of the tracker. */
  private still = 0;
  private silent = 0;
  private pictures = 0;
  /** Pictures and their delay since the numbers were last written. */
  private counted = { since: 0, pictures: 0, delay: 0 };

  constructor() {
    new ResizeObserver(() => {
      this.wall.resize();
      this.air = -1;
      this.portrait.place(MIDDLE, 'none');
    }).observe(this.root);
    this.video.addEventListener('resize', () => this.portrait.place(MIDDLE, 'none'));
    this.devices.addEventListener('change', () => void this.open(this.devices.value));
    navigator.mediaDevices?.addEventListener('devicechange', () => void this.nameCameras());
    this.picker.onpick = (look) => this.dress(look);
    byId('stop').addEventListener('click', () => this.close());
    this.neutralButton.addEventListener('click', () => {
      // From the last picture on. The next one may be a bit older than the click.
      this.neutralAt = this.drawn + COUNTDOWN_MS;
    });
  }

  /** The page holds a webcam. */
  get running(): boolean {
    return this.stream !== null;
  }

  async open(id = ''): Promise<void> {
    this.switchOff();
    this.on = true;
    const visit = ++this.visit;
    const fail = (reason: string) => visit === this.visit && this.fail(reason);
    this.onchange();
    // Both take a moment to load, and the browser may still be asking.
    this.loading ??= this.loadAvatar();
    this.loading.catch((e: Error) => {
      this.loading = null;
      // A damaged one of your own would be in the way every time.
      this.look = TEST_LOOK;
      fail(`The avatar cannot be shown. ${e.message}`);
    });
    this.picker.show(this.look);
    this.endTurns = takeTurns();
    this.tracker = new LiveTracker(this.video);
    this.tracker.onface = (face) => this.take(face);
    this.tracker.onfail = (reason) => fail(`The face tracker stopped. ${reason}`);
    try {
      const stream = await openCamera(id);
      if (visit !== this.visit) {
        stop(stream);
        return;
      }
      this.stream = stream;
      const [track] = stream.getVideoTracks();
      track!.onended = () =>
        fail('The webcam has stopped. It was unplugged, switched off or is no longer allowed.');
      this.neutralButton.disabled = false;
      this.onchange();
      this.video.srcObject = stream;
      // A webcam that sends nothing never plays, and then the list is the way to another one.
      await Promise.all([this.video.play(), this.nameCameras()]);
    } catch (e) {
      fail(cameraProblem(e));
    }
  }

  close(): void {
    this.visit++;
    this.switchOff();
    this.on = false;
    this.onchange();
  }

  /** Call in every animation frame while it is on. */
  tick(now: number): void {
    if (now - this.drawn < SHORTEST_MS) return;
    const elapsed = Math.min(0.25, (now - this.drawn) / 1000);
    this.drawn = now;
    this.lightWall(elapsed);
    this.listen(now, elapsed);
    if (this.neutralAt !== null) this.countDown(this.neutralAt - now);

    const { face } = this;
    if (face?.points) this.portrait.follow(face.points, elapsed);
    const points = this.lines.checked ? (face?.points ?? null) : null;
    this.portrait.draw(points, this.tracker!.outline, String(face?.frame.t));
    this.avatar?.draw(now);
    this.showPace(now);
  }

  private take(face: LiveFace): void {
    const { frame } = face;
    this.face = face;
    this.fresh = face.taken;
    this.silent = 0;
    this.recent = [...this.recent.filter((f) => frame.t - f.t < NEUTRAL_SECONDS), frame];
    this.avatar?.drive(forAvatar(frame, this.neutral));
  }

  /** Notice when nothing comes any more, and say what is going on. */
  private listen(now: number, elapsed: number): void {
    // Time that the page spends in the background does not count: nothing comes there.
    const { pictures } = this.tracker!;
    this.still = this.stream && pictures === this.pictures ? this.still + elapsed : 0;
    this.pictures = pictures;
    this.silent += elapsed;
    if (this.face && this.silent > PATIENCE) {
      this.face = null;
      this.recent = [];
      this.avatar?.drive({ t: now / 1000, w: null });
    }
    const states: [boolean, string][] = [
      [!this.stream, 'Waiting for the webcam'],
      [this.still > PATIENCE, 'No picture right now'],
      [!this.tracker!.loaded, 'Loading the face tracker'],
      [!this.face, 'Looking for your face'],
    ];
    setText(this.note, states.find(([is]) => is)?.[1] ?? 'No face right now');
    this.note.hidden = this.recent.some(({ w }) => w);
    this.avatarNote.hidden = !!this.avatar;
    this.picker.disabled = !this.avatar;
  }

  private switchOff(): void {
    if (this.stream) stop(this.stream);
    this.stream = null;
    this.video.srcObject = null;
    this.tracker?.close();
    this.tracker = null;
    this.endTurns();
    // A time that goes back starts the avatar again. Otherwise it would return as it was left.
    this.avatar?.drive({ t: 0, w: null });
    this.face = null;
    this.fresh = null;
    this.recent = [];
    this.neutral = null;
    this.neutralAt = null;
    this.neutralButton.disabled = true;
    this.still = this.silent = this.pictures = 0;
    this.counted = { since: performance.now(), pictures: 0, delay: 0 };
    setText(this.neutralButton, 'Set neutral face');
    setText(this.pace, '');
  }

  private fail(reason: string): void {
    this.close();
    this.onmessage(reason);
  }

  /** Once. It stays for the next time. */
  private async loadAvatar(): Promise<void> {
    const { Avatar } = await import('../avatar/avatar');
    const avatar = new Avatar(find<HTMLCanvasElement>(byId('avatar'), 'canvas'));
    try {
      await avatar.load(this.look.source);
    } catch (e) {
      avatar.close();
      throw e;
    }
    this.avatar = avatar;
  }

  /** Change to another avatar. If that fails, the old one stays. */
  private dress(look: Look): void {
    // One after the other, so the last one wins and not the smallest file.
    this.loading = this.loading!.then(async () => {
      try {
        await this.avatar!.load(look.source);
        keep(look);
        this.look = look;
      } catch (e) {
        this.onmessage(`${look.name} cannot be used. ${(e as Error).message}`);
      }
      this.picker.show(this.look);
    });
  }

  private async nameCameras(): Promise<void> {
    if (!this.stream) return;
    const used = this.stream.getVideoTracks()[0]!.getSettings().deviceId;
    const cameras = await listCameras();
    this.devices.replaceChildren(
      ...cameras.map(({ id, name }) => new Option(name, id, false, id === used)),
    );
  }

  private countDown(left: number): void {
    if (left > 0) {
      setText(this.neutralButton, `Look straight ahead: ${Math.ceil(left / 1000)}`);
      return;
    }
    this.neutralAt = null;
    const neutral = neutralOf(this.recent);
    this.neutral = neutral ?? this.neutral;
    setText(this.neutralButton, neutral ? 'Neutral face is set' : 'No face, try again');
  }

  /** The house lights go down while the webcam is on. */
  private lightWall(elapsed: number): void {
    const wanted = this.stream ? 1 : 0;
    if (this.air === wanted) return;
    const atOnce = this.calm.matches || this.air < 0;
    this.air = atOnce ? wanted : approach(this.air, wanted, elapsed * 4.5);
    this.wall.draw(this.air, []);
  }

  /** How many pictures reach the avatar, and how late. What the webcam needs is not in it. */
  private showPace(now: number): void {
    if (this.fresh !== null && this.avatar) {
      this.counted.pictures++;
      this.counted.delay += performance.now() - this.fresh;
      this.fresh = null;
    }
    const { since, pictures, delay } = this.counted;
    if (!this.stream || now - since < PACE_MS) return;
    this.counted = { since: now, pictures: 0, delay: 0 };
    // The page was in the background, where nothing is drawn.
    if (now - since > 2 * PACE_MS) return;
    const rate = Math.round((pictures * 1000) / (now - since));
    const mean = pictures > 0 ? `, ${Math.round(delay / pictures)} ms in the page` : '';
    setText(this.pace, `${rate} pictures per second${mean}`);
  }
}

function stop(stream: MediaStream): void {
  for (const track of stream.getTracks()) track.stop();
}
