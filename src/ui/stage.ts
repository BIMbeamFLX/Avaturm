import { PEAKS_PER_SECOND } from '../audio/format';
import type { Session } from '../studio/session';
import type { Speaker } from '../studio/speaker';
import { middleOf } from '../track/live';
import { byId, clearCanvas, entriesFor, find, fromTemplate, setText } from './dom';
import { clamp, onMeter, percent } from './numbers';
import { toLight, type Voice, Wall } from './wall';

const NOTES = ['muted', 'silent', 'tracking', 'failed', 'noface'] as const;
/** How far the middle of a face is from the middle of the tile, in sizes of the tile. */
const NEAR = 0.12;
const FAR = 0.25;
/** Seconds that a face may be neither near nor far. */
const PATIENCE = 4;

interface Tile {
  speaker: Speaker;
  root: HTMLElement;
  /** Holds picture and outline. Moves inside the tile until the face is in the middle. */
  frame: HTMLElement;
  /** The place of the face that is kept in the middle, 0..1 of the picture. Null: the usual one. */
  centre: { x: number; y: number } | null;
  /** Seconds since it was near the middle. */
  away: number;
  /** Size of the tile, and where the picture lies in it. */
  view: { width: number; height: number; left: number; top: number; w: number; h: number };
  outline: HTMLCanvasElement;
  pick: HTMLElement;
  plate: HTMLElement;
  notes: Record<(typeof NOTES)[number], HTMLElement>;
  bar: HTMLElement;
  light: Voice['light'];
  /** What meter and wall show, 0..1. They fall slower than the voice. */
  level: number;
  glow: number;
  /** What the outline has been drawn for. */
  drawn: string;
}

/** The people: one picture per speaker, in front of a wall that their voices light up. */
export class Stage {
  private tiles: Tile[] = [];
  private readonly root = byId('stage');
  private readonly seats = byId('seats');
  private readonly lines = byId<HTMLInputElement>('lines');
  private readonly wall = new Wall(this.root);
  private readonly calm = matchMedia('(prefers-reduced-motion: reduce)');
  private air = 0;
  private wallIsDrawn = false;

  constructor(private readonly session: Session) {
    new ResizeObserver(() => {
      this.wall.resize();
      this.wallIsDrawn = false;
      for (const tile of this.tiles) this.place(tile, 'none');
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
    for (const tile of this.tiles) {
      const { speaker, notes } = tile;
      const { step, progress } = speaker.tracking;
      setText(tile.plate, speaker.name);
      tile.pick.setAttribute('aria-label', `Select ${speaker.name}`);
      tile.pick.setAttribute('aria-pressed', String(speaker === session.selected));
      tile.root.dataset.heard = String(session.isHeard(speaker));
      notes.muted.hidden = !speaker.muted;
      notes.silent.hidden = speaker.hasSound;
      notes.tracking.hidden = step !== 'running' && step !== 'waiting';
      setText(notes.tracking, `Tracking ${percent(progress)}`);
      notes.failed.hidden = step !== 'failed';
      this.place(tile);
    }
  }

  /** Call once per animation frame with the peaks and the seconds since the last one. */
  tick(channels: readonly number[], elapsed: number): void {
    this.tiles.forEach((tile, i) => {
      tile.level = Math.max(onMeter(channels[i] ?? 0), tile.level - elapsed * 1.5);
      const scale = `scaleX(${tile.level.toFixed(3)})`;
      if (tile.bar.style.transform !== scale) tile.bar.style.transform = scale;
      this.follow(tile, elapsed);
      this.drawOutline(tile);
    });
    this.drawWall(elapsed);
  }

  private build(speaker: Speaker): Tile {
    const root = fromTemplate('seat');
    root.dataset.colour = String(speaker.colour);
    root.style.setProperty('--aspect', String(speaker.canvas.width / speaker.canvas.height));
    const frame = find(root, '.frame');
    frame.prepend(speaker.canvas);
    const pick = find(root, '.pick');
    pick.addEventListener('click', () => this.session.select(speaker));
    this.seats.append(root);
    const lamp = getComputedStyle(root).getPropertyValue('--lamp').trim();
    return {
      speaker,
      root,
      frame,
      centre: null,
      away: 0,
      view: { width: 0, height: 0, left: 0, top: 0, w: 0, h: 0 },
      outline: find(root, '.outline'),
      pick,
      plate: find(root, '.plate'),
      notes: Object.fromEntries(
        NOTES.map((name) => [name, find(root, `[data-note='${name}']`)]),
      ) as Tile['notes'],
      bar: find(root, '.level i'),
      light: toLight(lamp),
      level: 0,
      glow: 0,
      drawn: '',
    };
  }

  /** Fill the tile with the picture and keep the face in the middle, as far as the picture goes. */
  private place(tile: Tile, transition = ''): void {
    const { speaker, root, frame, centre } = tile;
    const { clientWidth: width, clientHeight: height } = root;
    const { canvas, tracking } = speaker;
    const scale = Math.max(width / canvas.width, height / canvas.height);
    const [w, h] = [canvas.width * scale, canvas.height * scale];
    const { x, y } = centre ?? tracking.track.centre;
    // Whole steps, so a small change of the average does not move the picture.
    const step = Math.max(8, width / 24);
    const left = clamp(Math.round((width * 0.5 - w * x) / step) * step, width - w, 0);
    const top = clamp(Math.round((height * 0.44 - h * y) / step) * step, height - h, 0);
    frame.style.transition = transition;
    frame.style.width = `${w}px`;
    frame.style.height = `${h}px`;
    frame.style.transform = `translate(${left}px, ${top}px)`;
    tile.view = { width, height, left, top, w, h };
  }

  /**
   * Whoever moves so far that the face would be cut off is brought back into the middle at once.
   * Whoever sits beside it must wait a little: most come back by themselves.
   */
  private follow(tile: Tile, elapsed: number): void {
    const { speaker, view } = tile;
    const { face } = speaker;
    if (!face) return;
    const centre = middleOf(face.points);
    const { width, height, left, top, w, h } = view;
    // The picture fills the tile in one direction. It can only move in the other.
    const [room, at] =
      w - width > h - height
        ? [w - width, (left + w * centre.x) / width]
        : [h - height, (top + h * centre.y) / height];
    const off = Math.abs(at - 0.5);
    tile.away = off < NEAR ? 0 : tile.away + elapsed;
    if (room < 1 || (off < FAR && tile.away < PATIENCE)) return;
    tile.away = 0;
    tile.centre = centre;
    // After a jump the face may be out of the tile. Then it does not slide in.
    this.place(tile, off > 0.5 ? 'none' : '');
  }

  private drawOutline(tile: Tile): void {
    const { speaker, outline, frame, notes } = tile;
    const { face } = speaker;
    if (notes.noface.hidden !== (face !== null)) notes.noface.hidden = face !== null;
    const shown = this.lines.checked && face ? face : null;
    const key = `${shown ? speaker.shownAt : ''} ${frame.style.width} ${window.devicePixelRatio}`;
    if (key === tile.drawn) return;
    tile.drawn = key;
    const [width, height] = [
      Number.parseFloat(frame.style.width),
      Number.parseFloat(frame.style.height),
    ];
    const c = clearCanvas(outline, width, height);
    if (!shown) return;
    const { points } = shown;
    const { outline: pairs } = speaker.tracking;
    c.beginPath();
    for (let i = 0; i < pairs.length; i += 2) {
      const [a, b] = [2 * pairs[i]!, 2 * pairs[i + 1]!];
      c.moveTo((points[a]! / 65535) * width, (points[a + 1]! / 65535) * height);
      c.lineTo((points[b]! / 65535) * width, (points[b + 1]! / 65535) * height);
    }
    // Light on dark, so the lines can be seen on every skin and in every light.
    c.lineCap = 'round';
    c.lineWidth = 3.4;
    c.strokeStyle = 'rgba(22, 36, 30, 0.55)';
    c.stroke();
    c.lineWidth = 1.5;
    c.strokeStyle = '#eff2e8';
    c.stroke();
  }

  private drawWall(elapsed: number): void {
    const { playing } = this.session;
    const slowly = (value: number, wanted: number, speed: number) => {
      const next = this.calm.matches
        ? wanted
        : wanted + (value - wanted) * Math.exp(-elapsed * speed);
      return Math.abs(next - wanted) < 0.004 ? wanted : next;
    };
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
