import { WebGLRenderer } from 'three';
import { BLENDSHAPE_NAMES } from '../track/blendshapes';
import type { TrackedFrame, TrackFrame } from '../track/format';
import { Figure } from './figure';
import { Follower } from './follower';
import { type Look, sourceOf, TEST_LOOK } from './looks';

/** Screens run at up to 240 Hz. More than about 60 pictures per second would be wasted. */
const SHORTEST_MS = 13;

/** Points of the picture per CSS pixel. Nobody sees more than two. */
const fineness = () => Math.min(devicePixelRatio, 2);

/**
 * A 3D figure on a canvas that does what a face does. Feed it with `drive` whenever a camera has a
 * new picture, or with `show` from a recording, and call `draw` in every animation frame.
 */
export class Avatar {
  private readonly renderer: WebGLRenderer;
  private readonly follower = new Follower(BLENDSHAPE_NAMES.length);
  private readonly resized: ResizeObserver;
  private figure: Figure | null = null;
  private tint: string | null = null;
  /** When the face went on last, and whether the picture is out of date for another reason. */
  private at = 0;
  private stale = true;
  private closed = false;

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true });
    this.resized = new ResizeObserver(() => this.redraw());
    this.resized.observe(canvas);
    canvas.addEventListener('webglcontextrestored', this.redraw);
  }

  /**
   * Show another figure: an address of our own, or a GLB file. Throws AvatarError with everything
   * that is missing, and keeps the figure that it had.
   */
  async load(source: Look['source'] = TEST_LOOK.source): Promise<void> {
    const figure = await Figure.load(sourceOf(source));
    if (this.closed) return figure.close();
    this.figure?.close();
    this.figure = figure;
    if (this.tint !== null) figure.colour = this.tint;
    this.redraw();
  }

  /** The colour of the speaker, as in CSS. Figures without a material for it stay as they are. */
  set colour(css: string) {
    this.tint = css;
    if (this.figure) this.figure.colour = css;
    this.redraw();
  }

  /** The newest picture of a live face. The figure follows it softly. */
  drive(frame: TrackFrame): void {
    this.follower.drive(frame);
  }

  /** Exactly this face, at once. For recordings, where `cleanFace` has done the smoothing. */
  show(face: Pick<TrackedFrame, 'w' | 'q'>): void {
    this.follower.jumpTo(face);
  }

  /** Draw if there is something new. `now` is the time in milliseconds. */
  draw(now = performance.now()): void {
    const passed = now - this.at;
    const { figure, follower } = this;
    if (passed < SHORTEST_MS || !figure) return;
    this.at = now;
    // It changes without a new size when the window moves to another screen.
    if (this.renderer.getPixelRatio() !== fineness()) this.stale = true;
    const moved = follower.step(passed / 1000);
    if ((!moved && !this.stale) || !this.fit(figure)) return;
    this.stale = false;
    figure.pose(follower.weights, follower.turn);
    this.renderer.render(figure.scene, figure.camera);
  }

  /** Free the graphics card. The canvas can be used again. */
  close(): void {
    this.closed = true;
    this.resized.disconnect();
    this.canvas.removeEventListener('webglcontextrestored', this.redraw);
    this.figure?.close();
    this.figure = null;
    this.renderer.dispose();
  }

  private readonly redraw = () => {
    this.stale = true;
  };

  /** Fit picture and view to the canvas. Returns false while it has no size. */
  private fit(figure: Figure): boolean {
    const { clientWidth: width, clientHeight: height } = this.canvas;
    if (!width || !height) return false;
    if (this.stale) {
      this.renderer.setPixelRatio(fineness());
      this.renderer.setSize(width, height, false);
      figure.frame(width / height);
    }
    return true;
  }
}
