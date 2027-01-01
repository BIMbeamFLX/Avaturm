import { PEAKS_PER_SECOND } from '../audio/format';
import { findTurns } from '../studio/conversation';
import type { Session } from '../studio/session';
import type { Speaker } from '../studio/speaker';
import type { Span } from '../track/live';
import { byId, clearCanvas, context2d, entriesFor, find, fromTemplate, setText } from './dom';
import { clamp, clock, percent } from './numbers';
import { Overview } from './overview';
import { Thread } from './thread';
import { PAD, UNHEARD, View } from './view';

/** The lower part of a lane, where the tracked face is shown. */
const FACE = 18;
const RULER_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200, 1800, 3600];
/** Shorter gaps are blinks of the tracker, not something to look at. */
const SHORTEST_GAP = 0.3;

interface Head {
  speaker: Speaker;
  root: HTMLElement;
  name: HTMLElement;
  mute: HTMLElement;
  solo: HTMLElement;
  face: HTMLElement;
  mark: string;
}

/** A colour of the stylesheet. Elements must be on the page. */
const colour = (name: string, of: Element = document.documentElement) =>
  getComputedStyle(of).getPropertyValue(name).trim();

/** The conversation on the table: a lane per speaker, and a line that follows the word. */
export class Timeline {
  readonly view = new View();

  private readonly score = byId('score');
  private readonly canvas = find<HTMLCanvasElement>(this.score, 'canvas');
  private readonly c = context2d(this.canvas);
  private readonly playhead = byId<SVGSVGElement>('playhead');
  private readonly peek = byId('peek');
  private readonly overview: Overview;
  private readonly calm = matchMedia('(prefers-reduced-motion: reduce)');
  private readonly table = colour('--table');
  private readonly bright = colour('--table-up');
  private readonly line = colour('--table-line');
  private readonly ink = colour('--ink');
  private readonly ink2 = colour('--ink-2');
  private heads: Head[] = [];
  private thread = new Thread([], () => 0, 0);
  private width = 0;
  private height = 0;
  private ruler = 0;
  private lane = 0;
  private headAt = -1;
  /** Loudness of whoever has the word. Falls slower than the voice. */
  private loud = 0;
  private lastTime = 0;

  constructor(private readonly session: Session) {
    this.overview = new Overview(session, this.view);
    this.view.onchange = () => {
      // The pointer is at another moment now.
      this.peek.hidden = true;
      this.draw();
    };
    new ResizeObserver(() => this.resize()).observe(this.score);
    this.listen();
  }

  /** Something on the desk has changed, or more of the recordings is known. */
  render(): void {
    const { session } = this;
    const { speakers, selected } = session;
    if (this.heads.map((h) => h.speaker.id).join() !== speakers.map((s) => s.id).join()) {
      this.heads = entriesFor(speakers, this.heads, (speaker) => this.buildHead(speaker));
      this.resize();
    }
    for (const { speaker, root, name, mute, solo, face } of this.heads) {
      root.dataset.selected = String(speaker === selected);
      setText(name, speaker.name);
      name.setAttribute('aria-label', `Select ${speaker.name}`);
      mute.setAttribute('aria-label', `Mute ${speaker.name}`);
      mute.setAttribute('aria-pressed', String(speaker.muted));
      solo.setAttribute('aria-label', `Solo ${speaker.name}`);
      solo.setAttribute('aria-pressed', String(speaker.solo));
      setText(face, faceText(speaker));
      face.title = speaker.tracking.reason;
    }
    this.view.setDuration(session.duration);
    this.draw();
  }

  /** Call once per animation frame: puts the playhead where the sound is. */
  tick(channels: readonly number[], elapsed: number): void {
    const { time, duration, speakers, playing } = this.session;
    const px = this.x(time);
    if (Math.abs(px - this.headAt) >= 1) {
      this.headAt = px;
      this.drawRuler(false);
    }
    this.playhead.style.transform = `translateX(${px - 12}px)`;
    this.playhead.style.visibility = px < -12 || px > this.width + 12 ? 'hidden' : 'visible';
    this.overview.tick(time);

    const [ring, bead] = [
      find<SVGElement>(this.playhead, '.ring'),
      find<SVGElement>(this.playhead, '.bead'),
    ];
    const word = this.thread.at(px);
    for (const dot of [ring, bead]) dot.toggleAttribute('hidden', !word);
    if (word) {
      const y = String(this.y(word.height));
      for (const dot of [ring, bead]) dot.setAttribute('cy', y);
      const peak = playing && !this.calm.matches ? Math.min(1, channels[word.lane] ?? 0) : 0;
      this.loud = Math.max(peak, this.loud - elapsed * 1.5);
      ring.setAttribute('r', (8.5 + this.loud * 8).toFixed(1));
      this.playhead.dataset.colour = String(speakers[word.lane]?.colour ?? 0);
    }
    this.score.setAttribute('aria-valuemax', String(Math.round(duration)));
    this.score.setAttribute('aria-valuenow', String(Math.round(time)));
    // Screen readers read this out under the focus. After a jump they should, not every second.
    const jumped = Math.abs(time - this.lastTime) > 1;
    this.lastTime = time;
    if (playing && !jumped && document.activeElement === this.score) return;
    this.score.setAttribute('aria-valuetext', `${clock(time)} of ${clock(duration)}`);
  }

  /* ---------- places ---------- */

  private x(time: number): number {
    return PAD + ((time - this.view.from) / (this.view.span || 1)) * (this.width - 2 * PAD);
  }

  private timeAt(px: number): number {
    return this.view.from + ((px - PAD) / (this.width - 2 * PAD)) * this.view.span;
  }

  /** Middle of the voice in a lane. */
  private y(lane: number): number {
    return this.ruler + lane * this.lane + (this.lane - FACE) / 2 + 1;
  }

  private resize(): void {
    this.width = this.score.clientWidth;
    this.height = this.score.clientHeight;
    this.ruler = Number.parseFloat(colour('--ruler'));
    this.lane = (this.height - this.ruler) / Math.max(1, this.heads.length);
    if (this.width === 0) return;
    const ball = this.ruler - 10;
    find(this.playhead, '.mast').setAttribute('d', `M12 ${ball - 17}v12`);
    find(this.playhead, '.shaft').setAttribute('d', `M11.3 ${ball + 4}h1.4l1 ${this.height}h-3.4z`);
    for (const part of ['.halo', '.ball'])
      find(this.playhead, part).setAttribute('cy', String(ball));
    this.draw();
  }

  /* ---------- drawing ---------- */

  private draw(): void {
    const { c, width, height, lane, ruler, session, heads } = this;
    if (width === 0 || heads.length === 0) return;
    clearCanvas(this.canvas, width, height);
    heads.forEach(({ speaker }, i) => {
      const top = ruler + i * lane;
      if (speaker === session.selected) {
        c.fillStyle = this.bright;
        c.fillRect(0, top, width, lane);
      }
      c.fillStyle = this.line;
      c.fillRect(0, top, width, 1);
    });
    this.drawRuler(true);
    const { passages, loud } = session.conversation;
    heads.forEach(({ speaker, mark }, i) => {
      c.fillStyle = mark;
      c.globalAlpha = session.isHeard(speaker) ? 1 : UNHEARD;
      this.drawVoice(speaker, i, passages[i] ?? [], loud[i] ?? 255);
      c.globalAlpha = 1;
      this.drawFace(speaker, i);
    });
    const heard = passages.map((own, i) => (session.isHeard(heads[i]!.speaker) ? own : []));
    this.thread = new Thread(findTurns(heard), (t) => this.x(t), width);
    this.thread.draw(c, (i) => this.y(i), this.ink, this.bright);
    this.overview.draw(
      heads.map((h) => h.mark),
      this.table,
    );
    this.headAt = -1;
  }

  /** The grid is drawn once below the voices, the numbers whenever the playhead moves. */
  private drawRuler(grid: boolean): void {
    const { c, width, height, ruler, view } = this;
    if (width === 0 || view.span === 0) return;
    const head = this.x(this.session.time);
    const step = RULER_STEPS.find((s) => (s / view.span) * width >= 78) ?? 7200;
    const minor = RULER_STEPS.findLast((s) => s <= step / 3 && step % s === 0) ?? step / 2;
    c.clearRect(0, 0, width, ruler);
    c.font = "450 13px 'Radio Canada'";
    c.textBaseline = 'middle';
    c.textAlign = 'center';
    const last = Math.min(this.timeAt(width), view.duration);
    for (let n = Math.max(0, Math.ceil(this.timeAt(0) / minor)); n * minor <= last + 1e-6; n++) {
      const time = n * minor;
      const px = Math.round(this.x(time));
      const whole = Math.abs(time / step - Math.round(time / step)) < 1e-6;
      c.fillStyle = whole ? this.ink2 : this.line;
      c.fillRect(px, ruler - (whole ? 9 : 5), 1, whole ? 9 : 5);
      if (!whole) continue;
      if (grid) {
        c.globalAlpha = 0.55;
        c.fillStyle = this.line;
        c.fillRect(px, ruler, 1, height - ruler);
        c.globalAlpha = 1;
      }
      const label = clock(time);
      const half = c.measureText(label).width / 2;
      // Make way for the playhead.
      if (px + half > width || Math.abs(px - head) < half + 9) continue;
      c.fillStyle = this.ink2;
      c.fillText(label, px, ruler / 2 - 2);
    }
  }

  private drawVoice(speaker: Speaker, lane: number, passages: readonly Span[], loud: number): void {
    const { c, width } = this;
    const y = this.y(lane);
    const half = (this.lane - FACE) / 2 - 4;
    const strength = c.globalAlpha;
    c.globalAlpha = strength * 0.15;
    for (const { from, to } of passages) {
      const [a, b] = [this.x(from), this.x(to)];
      if (b >= 0 && a <= width) c.fillRect(a, y - half - 1, Math.max(1.5, b - a), 2 * half + 2);
    }
    c.globalAlpha = strength;
    // The loudest peak of every pixel, mirrored.
    const { peaks, offset } = speaker;
    const index = (px: number) => Math.floor((this.timeAt(px) - offset) * PEAKS_PER_SECOND);
    const heights = Array.from({ length: width + 1 }, (_, px) => {
      const from = index(px);
      const to = Math.min(peaks.length, Math.max(index(px + 1), from + 1));
      let peak = 0;
      for (let i = Math.max(0, from); i < to; i++) if (peaks[i]! > peak) peak = peaks[i]!;
      return Math.min(1, peak / loud) ** 0.8 * half;
    });
    c.beginPath();
    c.moveTo(0, y);
    heights.forEach((h, px) => c.lineTo(px, y - h));
    for (let px = width; px >= 0; px--) c.lineTo(px, y + heights[px]!);
    c.fill();
  }

  /** What the tracker has done: a line, a hatched box where it saw no face, dots for the rest. */
  private drawFace({ tracking, offset, duration }: Speaker, lane: number): void {
    const { c } = this;
    const y = this.ruler + (lane + 1) * this.lane - 11;
    const mark = c.fillStyle;
    const ends = (from: number, to: number) =>
      [this.x(from + offset), this.x(to + offset)] as const;
    const line = (from: number, to: number) => {
      const [a, b] = ends(from, to);
      c.beginPath();
      c.moveTo(a, y);
      c.lineTo(b, y);
      c.stroke();
    };
    const { tracked, faceless } = tracking.track;
    c.save();
    if (tracking.step === 'running' || tracking.step === 'waiting') {
      c.strokeStyle = this.ink2;
      c.lineCap = 'round';
      c.lineWidth = 1.6;
      c.setLineDash([0.01, 6]);
      line(0, duration);
      c.setLineDash([]);
      for (const { to } of tracked)
        if (to < duration - 0.5) c.fillRect(this.x(to + offset) - 1.5, y - 6, 3, 12);
    }
    c.lineCap = 'butt';
    c.strokeStyle = mark;
    c.lineWidth = 2;
    c.globalAlpha = 0.6;
    for (const { from, to } of tracked) {
      const [a, b] = ends(from, to);
      c.fillStyle = this.table;
      c.fillRect(a, y - 2, b - a, 4);
      line(from, to);
    }
    c.globalAlpha = 1;
    for (const { from, to } of faceless) {
      if (to - from < SHORTEST_GAP) continue;
      const [a, b] = ends(from, to);
      if (b < 0 || a > this.width) continue;
      this.drawGap(a, Math.max(a + 5, b), y);
    }
    c.restore();
  }

  private drawGap(from: number, to: number, y: number): void {
    const { c } = this;
    const [left, right] = [Math.max(-20, from), Math.min(this.width + 20, to)];
    c.save();
    c.beginPath();
    c.rect(left, y - 5, right - left, 10);
    c.clip();
    c.fillStyle = this.bright;
    c.fillRect(left, y - 5, right - left, 10);
    c.strokeStyle = this.ink;
    c.lineWidth = 1.4;
    c.beginPath();
    for (let x = left - 10; x < right; x += 5) {
      c.moveTo(x, y + 5);
      c.lineTo(x + 10, y - 5);
    }
    c.rect(left + 0.5, y - 4.5, right - left - 1, 9);
    c.stroke();
    c.restore();
  }

  /* ---------- controls ---------- */

  private buildHead(speaker: Speaker): Head {
    const { session } = this;
    const root = fromTemplate('lane');
    root.dataset.colour = String(speaker.colour);
    byId('heads').append(root);
    const [name, mute, solo] = [find(root, '.name'), find(root, '.mute'), find(root, '.solo')];
    name.addEventListener('click', () => session.select(speaker));
    mute.addEventListener('click', () => session.setMuted(speaker, !speaker.muted));
    solo.addEventListener('click', () => session.setSolo(speaker, !speaker.solo));
    const mark = colour('--mark', root);
    return { speaker, root, name, mute, solo, face: find(root, 'p'), mark };
  }

  private listen(): void {
    const { score, session, peek } = this;
    let dragging = false;
    // Not beyond the view, or nobody would see the playhead any more.
    const seek = (e: PointerEvent) =>
      session.seek(this.timeAt(clamp(e.offsetX, PAD, this.width - PAD)));
    score.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      dragging = true;
      score.setPointerCapture(e.pointerId);
      const speaker = session.speakers[Math.floor((e.offsetY - this.ruler) / this.lane)];
      if (speaker) session.select(speaker);
      seek(e);
      peek.hidden = true;
    });
    score.addEventListener('pointermove', (e) => {
      if (dragging) seek(e);
      else this.showPeek(e.offsetX, e.offsetY);
    });
    for (const type of ['pointerup', 'pointercancel']) {
      score.addEventListener(type, () => {
        dragging = false;
      });
    }
    score.addEventListener('pointerleave', () => {
      peek.hidden = true;
    });
    score.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        if (e.ctrlKey || e.metaKey) {
          this.view.zoom(Math.exp(e.deltaY * 0.002), this.timeAt(e.offsetX));
        } else {
          const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
          const seconds = (delta / (this.width - 2 * PAD)) * this.view.span;
          this.view.show(this.view.from + seconds, this.view.to + seconds);
        }
        if (!dragging) this.showPeek(e.offsetX, e.offsetY);
      },
      { passive: false },
    );
  }

  /** The moment under the pointer, and who speaks there. */
  private showPeek(px: number, py: number): void {
    const { peek, session } = this;
    const time = this.timeAt(px);
    peek.hidden = time < 0 || time > this.view.duration;
    if (peek.hidden) return;
    const { passages } = session.conversation;
    const within = (spans: readonly Span[], t: number) =>
      spans.find((s) => t >= s.from && t <= s.to);
    const names = session.speakers
      .filter((_, i) => within(passages[i] ?? [], time))
      .map((s) => s.name);
    const row = Math.floor((py - this.ruler) / this.lane);
    const speaker = session.speakers[row];
    const onFace = py - this.ruler - row * this.lane > this.lane - FACE - 2;
    const gap = speaker && onFace && within(speaker.tracking.track.faceless, time - speaker.offset);
    peek.style.transform = `translateX(${Math.round(px)}px)`;
    peek.dataset.flip = String(px > this.width - 220);
    setText(find(peek, 'b'), clock(time));
    if (gap && gap.to - gap.from >= SHORTEST_GAP) {
      setText(find(peek, 'i'), `no face for ${(gap.to - gap.from).toFixed(1)} s`);
    } else setText(find(peek, 'i'), names.length ? names.join(' and ') : 'quiet');
  }
}

function faceText({ tracking, duration }: Speaker): string {
  const { step, track } = tracking;
  if (step === 'failed') return 'Face not tracked';
  if (step !== 'done') return `Face ${percent(tracking.progress)}`;
  const faceless = track.faceless.filter((g) => g.to - g.from >= SHORTEST_GAP);
  const gaps = faceless.length + track.missing(duration).length;
  return gaps ? `Face tracked, ${gaps} gap${gaps > 1 ? 's' : ''}` : 'Face tracked';
}
