import { context2d, find } from './dom';
import { clamp } from './numbers';

type Rgb = readonly [number, number, number];

/** A voice that shines onto the wall from behind its picture. Lengths are CSS pixels. */
export interface Voice {
  left: number;
  right: number;
  top: number;
  bottom: number;
  light: Rgb;
  /** Loudness 0..1, `delay` seconds ago. */
  level: (delay: number) => number;
}

/** Slats of oak: distance, width of the wood in it, colour in white light. */
const PITCH = 16;
const WOOD = 0.78;
const OAK: Rgb = [214, 164, 116];
/** Lights of the room as red, green and blue: ceiling, table lamp, "on air" sign. */
const CEILING: Rgb = [1, 0.86, 0.78];
const LAMP: Rgb = [1, 0.76, 0.48];
const SIGN: Rgb = [1, 0.15, 0.08];
/** How far a voice reaches beyond the sides of its picture, and how fast it runs there. */
const SPREAD = 128;
const PIXELS_PER_SECOND = 230;

/** Soft edge: 1 in the middle, 0 from distance 1 on. */
const fall = (d: number) => (d >= 1 ? 0 : (1 - d * d) ** 2);

/** The colour of a speaker as light: more saturated than paint, full brightness. */
export function toLight(hex: string): Rgb {
  const channel = (at: number) => (Number.parseInt(hex.slice(at, at + 2), 16) / 255) ** 1.55;
  const [r, g, b] = [channel(1), channel(3), channel(5)];
  const top = Math.max(r, g, b, 1e-3);
  return [r / top, g / top, b / top];
}

/**
 * The acoustic wall behind the pictures. The wood is painted once. The light is a tiny picture
 * with one column per slat; CSS stretches it and multiplies the wood on top.
 */
export class Wall {
  private readonly light: HTMLCanvasElement;
  private readonly wood: HTMLCanvasElement;
  private width = 0;
  private height = 0;
  private image = new ImageData(1, 1);
  /** The wall without voices. */
  private quiet = new Uint8ClampedArray(4);
  private quietFor = -1;

  constructor(private readonly root: HTMLElement) {
    this.light = find(root, '.light');
    this.wood = find(root, '.wood');
  }

  resize(): void {
    const { clientWidth: width, clientHeight: height } = this.root;
    if (width === 0 || (width === this.width && height === this.height)) return;
    this.width = width;
    this.height = height;
    this.paintWood(window.devicePixelRatio || 1);
    this.light.width = Math.ceil(width / PITCH);
    this.light.height = Math.max(1, Math.round(height / 2));
    this.light.style.width = `${this.light.width * PITCH}px`;
    this.image = new ImageData(this.light.width, this.light.height);
    this.quiet = new Uint8ClampedArray(this.image.data.length).fill(255);
    this.quietFor = -1;
  }

  /** `air` is 0 with the house lights up and 1 while on air. */
  draw(air: number, voices: readonly Voice[]): void {
    if (this.width === 0) return;
    if (air !== this.quietFor) this.lightRoom(air);
    this.image.data.set(this.quiet);
    for (const voice of voices) this.lightVoice(voice);
    context2d(this.light).putImageData(this.image, 0, 0);
  }

  private lightRoom(air: number): void {
    this.quietFor = air;
    const { width: slats, height: rows } = this.light;
    const { width, height } = this;
    const ceiling = 0.3 - 0.2 * air;
    const lamp = 1.05 - 0.43 * air;
    for (let row = 0; row < rows; row++) {
      const y = ((row + 0.5) / rows) * height;
      const up = lamp * fall(clamp((height + 24 - y) / (height * 0.9)));
      const down = (y + 6) / (height * 0.52);
      for (let slat = 0; slat < slats; slat++) {
        const side = (slat + WOOD / 2) * PITCH - width / 2;
        const table = up * fall(Math.abs(side) / (width * 0.7));
        const far = Math.hypot(side / (width * 0.44), down);
        const sign = air * (0.6 * fall(far) + 0.85 * fall(far * 2.2));
        for (let c = 0; c < 3; c++) {
          const sum = ceiling * CEILING[c]! + table * LAMP[c]! + sign * SIGN[c]!;
          // A soft shoulder, so lights that meet do not burn out.
          this.quiet[(row * slats + slat) * 4 + c] = OAK[c]! * (1 - Math.exp(-1.5 * sum));
        }
      }
    }
  }

  private lightVoice({ left, right, top, bottom, light, level }: Voice): void {
    const { width: slats, height: rows } = this.light;
    const { data } = this.image;
    const space = Math.min(top, this.height - bottom);
    const first = Math.max(0, Math.floor((left - SPREAD) / PITCH));
    const last = Math.min(slats - 1, Math.ceil((right + SPREAD) / PITCH));
    for (let slat = first; slat <= last; slat++) {
      const x = (slat + WOOD / 2) * PITCH;
      const beside = Math.max(left - x, 0, x - right);
      const side = fall(beside / SPREAD);
      // The voice starts in the middle and runs outwards, so every slat shows an older moment,
      // and its light climbs as high as that moment was loud.
      const loud = side > 0 ? level(Math.abs(x - (left + right) / 2) / PIXELS_PER_SECOND) : 0;
      if (loud < 0.004) continue;
      const reach = 6 + loud * space * 1.35;
      for (let row = 0; row < rows; row++) {
        const y = ((row + 0.5) / rows) * this.height;
        const away = Math.max(top - y, 0, y - bottom);
        const edge = Math.max(0, 1 - (away / reach) ** 1.7);
        const share = side * (0.5 + 0.5 * loud) * (0.94 * edge + 0.14 * fall(away / (space * 1.8)));
        if (share <= 0) continue;
        const at = (row * slats + slat) * 4;
        for (let c = 0; c < 3; c++) data[at + c]! += (light[c]! * 255 - data[at + c]!) * share;
      }
    }
  }

  /** Slats, edges, grain and the felt between them, as brightness for the light below. */
  private paintWood(ratio: number): void {
    const { wood, width, height } = this;
    wood.width = Math.round(width * ratio);
    wood.height = Math.round(height * ratio);
    const c = context2d(wood);
    c.scale(ratio, ratio);
    c.fillStyle = '#45413f';
    c.fillRect(0, 0, width, height);
    const slat = PITCH * WOOD;
    const edge = 1 / ratio;
    for (let x = 0; x < width; x += PITCH) {
      const tone = 226 + Math.random() * 26;
      const warm = (Math.random() - 0.5) * 12;
      c.fillStyle = `rgb(${tone + warm},${tone},${tone - warm})`;
      c.fillRect(x, 0, slat, height);
      c.save();
      c.beginPath();
      c.rect(x, 0, slat, height);
      c.clip();
      for (let line = 0; line < 7; line++) {
        const dark = Math.random() < 0.6;
        const strength = 0.12 + Math.random() * 0.18;
        const from = height * (Math.random() * 1.3 - 0.4);
        const to = from + height * (0.2 + Math.random() * 0.6);
        const at = x + Math.random() * slat;
        const bow = () => at + (Math.random() - 0.5) * 3;
        c.strokeStyle = dark ? `rgba(96,58,30,${strength})` : `rgba(255,255,255,${strength})`;
        c.lineWidth = 0.5 + Math.random() * 1.1;
        c.beginPath();
        c.moveTo(at, from);
        c.bezierCurveTo(bow(), from + (to - from) / 3, bow(), to - (to - from) / 3, at, to);
        c.stroke();
      }
      c.restore();
      c.fillStyle = '#fff';
      c.fillRect(x, 0, edge, height);
      c.fillStyle = 'rgba(40,20,8,0.3)';
      c.fillRect(x + slat - edge, 0, edge, height);
      c.fillStyle = 'rgba(8,5,4,0.5)';
      c.fillRect(x + slat, 0, (PITCH - slat) * 0.45, height);
    }
  }
}
