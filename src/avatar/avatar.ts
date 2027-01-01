import {
  type Bone,
  DirectionalLight,
  HemisphereLight,
  Light,
  type Material,
  MathUtils,
  Mesh,
  type MeshStandardMaterial,
  type Object3D,
  PerspectiveCamera,
  Quaternion,
  Scene,
  SkinnedMesh,
  Texture,
  Vector3,
  WebGLRenderer,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { BLENDSHAPE_NAMES } from '../track/blendshapes';
import type { TrackedFrame, TrackFrame } from '../track/format';
import type { Quat } from '../track/pose';
import {
  AvatarError,
  checkAvatar,
  findHead,
  LOOSE_FACE,
  readGlb,
  SPEAKER_MATERIAL,
} from './contract';
import { Follower } from './follower';
import { headRotation, type Link, linkShapes, showWeights, turnsWith } from './rig';

/** An absolute address: it has to work from any folder the app is served from. */
export const TEST_AVATAR = new URL('models/test-avatar.glb', document.baseURI).href;

/** Screens run at up to 240 Hz. More than about 60 pictures per second would be wasted. */
const SHORTEST_MS = 13;
/**
 * What the picture shows, in metres: a head with shoulders, from a bit below the head bone. Narrow
 * pictures need more height. They find it above the head, because below `lowest` a body may end.
 */
const FRAME = { height: 0.42, width: 0.28, bottom: -0.165, lowest: -0.2 };
const LENS = 24;

/** Points of the picture per CSS pixel. Nobody sees more than two. */
const fineness = () => Math.min(devicePixelRatio, 2);

/** A loaded figure: what it looks like, and the strings it hangs on. */
interface Figure {
  root: Object3D;
  head: Object3D;
  links: Link[];
  /** How the parent of the head bone stands in the figure, and how the bone lies in it. */
  parent: Quat;
  rest: Quat;
}

const quat = ({ x, y, z, w }: Quaternion): Quat => [x, y, z, w];

const materials = (root: Object3D): Material[] => {
  const all = new Set<Material>();
  root.traverse((o) => {
    if (o instanceof Mesh) for (const m of [o.material].flat() as Material[]) all.add(m);
  });
  return [...all];
};

/** Free everything that is on the graphics card, and the pictures that came with the file. */
function dispose(root: Object3D): void {
  root.traverse((o) => {
    if (o instanceof Mesh) o.geometry.dispose();
    if (o instanceof SkinnedMesh) o.skeleton.dispose();
  });
  for (const material of materials(root)) {
    for (const value of Object.values(material)) {
      if (!(value instanceof Texture)) continue;
      value.dispose();
      if (value.image instanceof ImageBitmap) value.image.close();
    }
    material.dispose();
  }
}

async function readFigure(data: ArrayBuffer): Promise<Figure> {
  const file = readGlb(data);
  const problems = checkAvatar(file);
  if (problems.length) throw new AvatarError(problems);

  const gltf = await new GLTFLoader().parseAsync(data, '').catch((e: Error) => {
    throw new AvatarError([`The file is damaged (${e.message}).`]);
  });
  const head = (await gltf.parser.getDependency('node', findHead(file))) as Bone;
  const root = gltf.scene;
  root.updateMatrixWorld(true);
  const meshes: Mesh[] = [];
  root.traverse((o) => {
    // The app has its own light.
    if (o instanceof Light) o.intensity = 0;
    if (!(o instanceof Mesh)) return;
    meshes.push(o);
    // Sliders that were up when the file was written would stay up.
    o.morphTargetInfluences?.fill(0);
    // The head leaves the box that it had at rest.
    o.frustumCulled = false;
  });
  // The check knows which bones a skin has, but not if they hold any point of the face.
  if (!meshes.some((mesh) => mesh.morphTargetDictionary && turnsWith(head, mesh))) {
    dispose(root);
    throw new AvatarError([LOOSE_FACE]);
  }
  return {
    root,
    head,
    links: linkShapes(BLENDSHAPE_NAMES, meshes),
    parent: quat(head.parent!.getWorldQuaternion(new Quaternion())),
    rest: quat(head.quaternion),
  };
}

/**
 * A 3D figure on a canvas that does what a face does. Feed it with `drive` whenever a camera has a
 * new picture, or with `show` from a recording, and call `draw` in every animation frame.
 */
export class Avatar {
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(LENS, 1, 0.05, 20);
  private readonly follower = new Follower(BLENDSHAPE_NAMES.length);
  private readonly resized: ResizeObserver;
  /** Where the head bone is. */
  private readonly neck = new Vector3();
  private figure: Figure | null = null;
  private tint: string | null = null;
  /** When the face went on last, and whether the picture is out of date for another reason. */
  private at = 0;
  private stale = true;
  private closed = false;

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true });
    const sun = new DirectionalLight('#fff3e2', 2.4);
    sun.position.set(0.6, 0.9, 1.2);
    const rim = new DirectionalLight('#9db9ff', 1.2);
    rim.position.set(-1, 0.6, -0.8);
    this.scene.add(new HemisphereLight('#ffffff', '#8a7466', 1.6), sun, rim);
    this.resized = new ResizeObserver(() => this.redraw());
    this.resized.observe(canvas);
    canvas.addEventListener('webglcontextrestored', this.redraw);
  }

  /**
   * Show another figure: an address of our own, or the bytes of a GLB file. Throws AvatarError with
   * everything that is missing, and keeps the figure that it had.
   */
  async load(source: string | ArrayBuffer = TEST_AVATAR): Promise<void> {
    let data = source;
    if (typeof data === 'string') {
      const response = await fetch(data);
      if (!response.ok) throw new AvatarError([`It could not be loaded (${response.status}).`]);
      data = await response.arrayBuffer();
    }
    const figure = await readFigure(data);
    if (this.closed) return dispose(figure.root);
    this.clear();
    this.figure = figure;
    this.scene.add(figure.root);
    figure.head.getWorldPosition(this.neck);
    this.paint();
    this.redraw();
  }

  /** The colour of the speaker, as in CSS. Figures without a material for it stay as they are. */
  set colour(css: string) {
    this.tint = css;
    this.paint();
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
    if (passed < SHORTEST_MS || !this.figure) return;
    this.at = now;
    // It changes without a new size when the window moves to another screen.
    if (this.renderer.getPixelRatio() !== fineness()) this.stale = true;
    const moved = this.follower.step(passed / 1000);
    if ((!moved && !this.stale) || !this.fit()) return;
    this.stale = false;
    const { head, links, parent, rest } = this.figure;
    showWeights(links, this.follower.weights);
    head.quaternion.set(...headRotation(this.follower.turn, parent, rest));
    this.renderer.render(this.scene, this.camera);
  }

  /** Free the graphics card. The canvas can be used again. */
  close(): void {
    this.closed = true;
    this.resized.disconnect();
    this.canvas.removeEventListener('webglcontextrestored', this.redraw);
    this.clear();
    this.renderer.dispose();
  }

  private readonly redraw = () => {
    this.stale = true;
  };

  private clear(): void {
    if (!this.figure) return;
    this.scene.remove(this.figure.root);
    dispose(this.figure.root);
    this.figure = null;
  }

  private paint(): void {
    if (!this.figure || this.tint === null) return;
    for (const material of materials(this.figure.root)) {
      if (material.name !== SPEAKER_MATERIAL) continue;
      (material as MeshStandardMaterial).color.set(this.tint);
    }
  }

  /** Fit picture and view to the canvas. Returns false while it has no size. */
  private fit(): boolean {
    const { clientWidth: width, clientHeight: height } = this.canvas;
    if (!width || !height) return false;
    if (this.stale) {
      this.renderer.setPixelRatio(fineness());
      this.renderer.setSize(width, height, false);
      this.camera.aspect = width / height;
      const tall = Math.max(FRAME.height, FRAME.width / this.camera.aspect);
      const bottom = Math.max(FRAME.lowest, FRAME.bottom - (tall - FRAME.height) / 2);
      const { x, y, z } = this.neck;
      const away = tall / 2 / Math.tan(MathUtils.degToRad(LENS / 2));
      this.camera.position.set(x, y + bottom + tall / 2, z + away);
      this.camera.updateProjectionMatrix();
    }
    return true;
  }
}
