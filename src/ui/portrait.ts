import { type FaceView, middleOf } from '../track/live';
import { clearCanvas, find } from './dom';
import { clamp } from './numbers';

/** How far the middle of a face is from the middle of the tile, in sizes of the tile. */
const NEAR = 0.12;
const FAR = 0.25;
/** Seconds that a face may be neither near nor far. */
const PATIENCE = 4;

/** A place in the picture, 0..1. */
type Place = { x: number; y: number };

/** A picture that fills its tile, and the lines of the face on it. The face stays in the middle. */
export class Portrait {
  /** Holds picture and outline. Moves inside the tile until the face is in the middle. */
  private readonly frame: HTMLElement;
  private readonly outline: HTMLCanvasElement;
  /** The place that is kept in the middle. Null: the usual one. */
  private centre: Place | null = null;
  /** Seconds since the face was near the middle. */
  private away = 0;
  /** Size of the tile, and where the picture lies in it. */
  private view = { width: 0, height: 0, left: 0, top: 0, w: 0, h: 0 };
  /** What the outline has been drawn for. */
  private drawn = '';

  constructor(
    private readonly tile: HTMLElement,
    private readonly picture: HTMLCanvasElement | HTMLVideoElement,
  ) {
    this.frame = find(tile, '.frame');
    this.outline = find(tile, '.outline');
    this.frame.prepend(picture);
  }

  /** Fill the tile with the picture and keep the face in the middle, as far as the picture goes. */
  place(usual: Place, transition = ''): void {
    const { tile, picture, frame } = this;
    const { clientWidth: width, clientHeight: height } = tile;
    const [fullWidth, fullHeight] =
      'videoWidth' in picture
        ? [picture.videoWidth || 16, picture.videoHeight || 9]
        : [picture.width, picture.height];
    const scale = Math.max(width / fullWidth, height / fullHeight);
    const [w, h] = [fullWidth * scale, fullHeight * scale];
    const { x, y } = this.centre ?? usual;
    // Whole steps, so a small change of the average does not move the picture.
    const step = Math.max(8, width / 24);
    const left = clamp(Math.round((width * 0.5 - w * x) / step) * step, width - w, 0);
    const top = clamp(Math.round((height * 0.44 - h * y) / step) * step, height - h, 0);
    frame.style.transition = transition;
    frame.style.width = `${w}px`;
    frame.style.height = `${h}px`;
    frame.style.transform = `translate(${left}px, ${top}px)`;
    this.view = { width, height, left, top, w, h };
  }

  /**
   * Whoever moves so far that the face would be cut off is brought back into the middle at once.
   * Whoever sits beside it must wait a little: most come back by themselves.
   */
  follow(points: Uint16Array, elapsed: number): void {
    const centre = middleOf(points);
    const { width, height, left, top, w, h } = this.view;
    // The picture fills the tile in one direction. It can only move in the other.
    const [room, at] =
      w - width > h - height
        ? [w - width, (left + w * centre.x) / width]
        : [h - height, (top + h * centre.y) / height];
    const off = Math.abs(at - 0.5);
    this.away = off < NEAR ? 0 : this.away + elapsed;
    if (room < 1 || (off < FAR && this.away < PATIENCE)) return;
    this.away = 0;
    this.centre = centre;
    // After a jump the face may be out of the tile. Then it does not slide in.
    this.place(centre, off > 0.5 ? 'none' : '');
  }

  /** Draw the face between these pairs of its points, or nothing. `key` names what is shown. */
  draw(points: FaceView['points'] | null, lines: Uint16Array, key: string): void {
    const { width, height } = this.frame.style;
    const now = `${points ? key : ''} ${width} ${window.devicePixelRatio}`;
    if (now === this.drawn) return;
    this.drawn = now;
    const [w, h] = [Number.parseFloat(width), Number.parseFloat(height)];
    const c = clearCanvas(this.outline, w, h);
    if (!points) return;
    c.beginPath();
    for (let i = 0; i < lines.length; i += 2) {
      const [a, b] = [2 * lines[i]!, 2 * lines[i + 1]!];
      c.moveTo((points[a]! / 65535) * w, (points[a + 1]! / 65535) * h);
      c.lineTo((points[b]! / 65535) * w, (points[b + 1]! / 65535) * h);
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
}
