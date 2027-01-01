import type { Session } from '../studio/session';
import { byId, context2d, find, sizeCanvas } from './dom';
import { clamp } from './numbers';
import { PAD, SHORTEST, UNHEARD, type View } from './view';

/** The whole episode on one line, with a window that shows and moves the view. */
export class Overview {
  private readonly root = byId('overview');
  private readonly canvas = find<HTMLCanvasElement>(this.root, 'canvas');
  private readonly window = find(this.root, '.window');
  private readonly mark = find(this.root, '.mark');

  constructor(
    private readonly session: Session,
    private readonly view: View,
  ) {
    this.listen();
  }

  tick(time: number): void {
    this.mark.style.transform = `translateX(${this.x(time)}px)`;
  }

  /** Pass the colour of every speaker and of the table. */
  draw(colours: readonly string[], table: string): void {
    const { clientWidth: width, clientHeight: height } = this.root;
    const { session, view } = this;
    if (width === 0) return;
    const ratio = sizeCanvas(this.canvas, width, height);
    const c = context2d(this.canvas);
    c.setTransform(ratio, 0, 0, ratio, 0, 0);
    c.clearRect(0, 0, width, height);
    const row = Math.min(7, (height - 12) / colours.length);
    const top = (height - row * colours.length) / 2;
    colours.forEach((colour, i) => {
      c.fillStyle = colour;
      c.globalAlpha = session.isHeard(session.speakers[i]!) ? 1 : UNHEARD;
      for (const { from, to } of session.conversation.passages[i] ?? []) {
        c.fillRect(
          this.x(from),
          top + i * row,
          Math.max(0.6, this.x(to) - this.x(from)),
          row - 1.5,
        );
      }
    });
    const [left, right] = [this.x(view.from) - 3, this.x(view.to) + 3];
    c.globalAlpha = 0.55;
    c.fillStyle = table;
    c.fillRect(0, 0, left, height);
    c.fillRect(right, 0, width - right, height);
    this.window.style.transform = `translateX(${left}px)`;
    this.window.style.width = `${right - left}px`;
    this.window.style.setProperty('--inside', `${Math.min(14, (right - left) / 4)}px`);
  }

  private x(time: number): number {
    return PAD + (time / (this.view.duration || 1)) * (this.root.clientWidth - 2 * PAD);
  }

  private listen(): void {
    const { root, view } = this;
    const [start, end] = this.window.children;
    const timeAt = (e: PointerEvent) => {
      const px = e.clientX - root.getBoundingClientRect().left - PAD;
      return clamp(px / (root.clientWidth - 2 * PAD)) * view.duration;
    };
    let drag: ((time: number) => void) | null = null;
    root.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      root.setPointerCapture(e.pointerId);
      const time = timeAt(e);
      if (e.target === start) drag = (t) => view.show(Math.min(t, view.to - SHORTEST), view.to);
      else if (e.target === end)
        drag = (t) => view.show(view.from, Math.max(t, view.from + SHORTEST));
      else {
        const { span } = view;
        if (time < view.from || time > view.to) view.show(time - span / 2, time + span / 2);
        const grip = time - view.from;
        drag = (t) => view.show(t - grip, t - grip + span);
      }
    });
    root.addEventListener('pointermove', (e) => drag?.(timeAt(e)));
    for (const type of ['pointerup', 'pointercancel']) {
      root.addEventListener(type, () => {
        drag = null;
      });
    }
  }
}
