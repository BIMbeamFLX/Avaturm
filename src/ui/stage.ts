import { PEAKS_PER_SECOND } from '../audio/format';
import type { Session } from '../studio/session';
import type { Speaker } from '../studio/speaker';
import { byId, entriesFor, find, fromTemplate, setText } from './dom';
import { approach, onMeter, percent } from './numbers';
import { Portrait } from './portrait';
import { toLight, type Voice, Wall } from './wall';

const NOTES = ['muted', 'silent', 'tracking', 'failed', 'noface'] as const;

interface Tile {
  speaker: Speaker;
  root: HTMLElement;
  portrait: Portrait;
  pick: HTMLElement;
  plate: HTMLElement;
  notes: Record<(typeof NOTES)[number], HTMLElement>;
  bar: HTMLElement;
  light: Voice['light'];
  /** What meter and wall show, 0..1. They fall slower than the voice. */
  level: number;
  glow: number;
}

/** The people: one picture per speaker, in front of a wall that their voices light up. */
export class Stage {
  private tiles: Tile[] = [];
  private readonly root = byId('stage');
  private readonly seats = byId('seats');
  private readonly lines = byId<HTMLInputElement>('lines');
  private readonly views = [...byId('views').querySelectorAll('button')];
  private readonly wall = new Wall(this.root);
  private readonly calm = matchMedia('(prefers-reduced-motion: reduce)');
  private air = 0;
  private wallIsDrawn = false;

  constructor(private readonly session: Session) {
    for (const view of this.views) {
      view.addEventListener('click', () => session.showAvatars(view.dataset.show === 'avatar'));
    }
    new ResizeObserver(() => {
      this.wall.resize();
      this.wallIsDrawn = false;
      for (const { portrait, speaker } of this.tiles) {
        portrait.place(speaker.tracking.track.centre, 'none');
      }
    }).observe(this.root);
  }

  /** Something on the desk has changed. */
  render(): void {
    const { session } = this;
    const { speakers } = session;
    if (this.tiles.map((t) => t.speaker.id).join() !== speakers.map((s) => s.id).join()) {
      this.tiles = entriesFor(speakers, this.tiles, (speaker) => this.build(speaker));
      this.wallIsDrawn = false;
    }
    for (const view of this.views) {
      const isShown = (view.dataset.show === 'avatar') === session.avatars;
      view.setAttribute('aria-pressed', String(isShown));
    }
    this.lines.closest('label')!.hidden = session.avatars;
    for (const tile of this.tiles) {
      const { speaker, notes } = tile;
      const { step, progress } = speaker.tracking;
      // The video stays until there is something else to see.
      const shows = session.avatars && speaker.puppet.ready ? 'avatar' : 'video';
      tile.root.dataset.shows = shows;
      setText(tile.plate, speaker.name);
      tile.pick.setAttribute('aria-label', `Select ${speaker.name}`);
      tile.pick.setAttribute('aria-pressed', String(speaker === session.selected));
      tile.root.dataset.heard = String(session.isHeard(speaker));
      notes.muted.hidden = !speaker.muted;
      notes.silent.hidden = speaker.hasSound;
      notes.tracking.hidden = step !== 'running' && step !== 'waiting';
      setText(notes.tracking, `Tracking ${percent(progress)}`);
      notes.failed.hidden = step !== 'failed';
      tile.portrait.place(speaker.tracking.track.centre);
    }
  }

  /** Call once per animation frame with the peaks and the seconds since the last one. */
  tick(channels: readonly number[], elapsed: number): void {
    this.tiles.forEach((tile, i) => {
      tile.level = Math.max(onMeter(channels[i] ?? 0), tile.level - elapsed * 1.5);
      const scale = `scaleX(${tile.level.toFixed(3)})`;
      if (tile.bar.style.transform !== scale) tile.bar.style.transform = scale;
      this.drawFace(tile, elapsed);
    });
    this.drawWall(elapsed);
  }

  private build(speaker: Speaker): Tile {
    const root = fromTemplate('seat');
    root.dataset.colour = String(speaker.colour);
    root.style.setProperty('--aspect', String(speaker.canvas.width / speaker.canvas.height));
    const pick = find(root, '.pick');
    pick.addEventListener('click', () => this.session.select(speaker));
    this.seats.append(root);
    const lamp = getComputedStyle(root).getPropertyValue('--lamp').trim();
    const { puppet } = speaker;
    puppet.colour = lamp;
    puppet.canvas.className = 'puppet';
    puppet.canvas.setAttribute('aria-hidden', 'true');
    find(root, '.frame').after(puppet.canvas);
    return {
      speaker,
      root,
      portrait: new Portrait(root, speaker.canvas),
      pick,
      plate: find(root, '.plate'),
      notes: Object.fromEntries(
        NOTES.map((name) => [name, find(root, `[data-note='${name}']`)]),
      ) as Tile['notes'],
      bar: find(root, '.level i'),
      light: toLight(lamp),
      level: 0,
      glow: 0,
    };
  }

  private drawFace({ speaker, portrait, notes }: Tile, elapsed: number): void {
    const { face, tracking, shownAt } = speaker;
    if (notes.noface.hidden !== (face !== null)) notes.noface.hidden = face !== null;
    if (this.session.avatars) return speaker.puppet.show(shownAt);
    if (face) portrait.follow(face.points, elapsed);
    const points = this.lines.checked && face ? face.points : null;
    portrait.draw(points, tracking.outline, String(shownAt));
  }

  private drawWall(elapsed: number): void {
    const { playing } = this.session;
    const slowly = (value: number, wanted: number, speed: number) =>
      this.calm.matches ? wanted : approach(value, wanted, elapsed * speed);
    const air = slowly(this.air, playing ? 1 : 0, 4.5);
    let alive = air !== this.air || playing;
    this.air = air;
    for (const tile of this.tiles) {
      const heard = playing && this.session.isHeard(tile.speaker);
      tile.glow = slowly(tile.glow, heard ? 1 : 0, 9);
      alive ||= tile.glow > 0;
    }
    if (!alive && this.wallIsDrawn) return;
    this.wallIsDrawn = !alive;
    this.wall.draw(
      air,
      this.tiles.filter((t) => t.glow > 0).map((t) => this.voiceOf(t)),
    );
  }

  private voiceOf({ speaker, root, light, glow }: Tile): Voice {
    const { conversation, speakers, time } = this.session;
    const loud = conversation.loud[speakers.indexOf(speaker)] ?? 255;
    const peak = (t: number) => {
      const at = Math.round((t - speaker.offset) * PEAKS_PER_SECOND);
      return Math.min(1, (speaker.peaks[at] ?? 0) / loud);
    };
    let level = (delay: number) => {
      const t = time - delay;
      return glow * Math.min(1, (peak(t) + peak(t - 0.05) + peak(t - 0.1)) / 2.4);
    };
    if (this.calm.matches) {
      let sum = 0;
      for (let i = 0; i < 24; i++) sum += peak(time - i * 0.1);
      level = () => glow * Math.min(1, sum / 14);
    }
    const { offsetLeft: left, offsetTop: top, offsetWidth, offsetHeight } = root;
    return { left, top, right: left + offsetWidth, bottom: top + offsetHeight, light, level };
  }
}
