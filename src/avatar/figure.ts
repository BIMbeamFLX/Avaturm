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
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { BLENDSHAPE_NAMES } from '../track/blendshapes';
import type { Quat } from '../track/pose';
import {
  AvatarError,
  checkAvatar,
  findHead,
  LOOSE_FACE,
  readGlb,
  SPEAKER_MATERIAL,
} from './contract';
import { headRotation, type Link, linkShapes, showWeights, turnsWith } from './rig';

/**
 * What the picture shows, in metres: a head with shoulders, from a bit below the head bone. Narrow
 * pictures need more height. They find it above the head, because below `lowest` a body may end.
 */
const FRAME = { height: 0.42, width: 0.28, bottom: -0.165, lowest: -0.2 };
const LENS = 24;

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

/** A 3D figure with its light and its camera. Whoever has a renderer can draw it. */
export class Figure {
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(LENS, 1, 0.05, 20);
  /** How the parent of the head bone stands in the figure, and how the bone lies in it. */
  private readonly parent: Quat;
  private readonly rest: Quat;
  /** Where the head bone is. */
  private readonly neck: Vector3;

  private constructor(
    private readonly root: Object3D,
    private readonly head: Object3D,
    private readonly links: Link[],
  ) {
    this.parent = quat(head.parent!.getWorldQuaternion(new Quaternion()));
    this.rest = quat(head.quaternion);
    this.neck = head.getWorldPosition(new Vector3());
    const sun = new DirectionalLight('#fff3e2', 2.4);
    sun.position.set(0.6, 0.9, 1.2);
    const rim = new DirectionalLight('#9db9ff', 1.2);
    rim.position.set(-1, 0.6, -0.8);
    this.scene.add(new HemisphereLight('#ffffff', '#8a7466', 1.6), sun, rim, root);
  }

  /**
   * From an address of our own, or a GLB file. Throws AvatarError with everything that is missing.
   */
  static async load(source: string | Blob): Promise<Figure> {
    const from = typeof source === 'string' ? await fetch(source) : source;
    if (from instanceof Response && !from.ok) {
      throw new AvatarError([`It could not be loaded (${from.status}).`]);
    }
    const data = await from.arrayBuffer();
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
    return new Figure(root, head, linkShapes(BLENDSHAPE_NAMES, meshes));
  }

  /** The colour of the speaker, as in CSS. Figures without a material for it stay as they are. */
  set colour(css: string) {
    for (const material of materials(this.root)) {
      if (material.name === SPEAKER_MATERIAL) (material as MeshStandardMaterial).color.set(css);
    }
  }

  /** Put on a face: weights in the order of `BLENDSHAPE_NAMES`, and the turn of the head. */
  pose(weights: ArrayLike<number>, turn: Quat): void {
    showWeights(this.links, weights);
    this.head.quaternion.set(...headRotation(turn, this.parent, this.rest));
  }

  /** Fit the view to a picture of this shape, as width / height. */
  frame(aspect: number): void {
    const tall = Math.max(FRAME.height, FRAME.width / aspect);
    const bottom = Math.max(FRAME.lowest, FRAME.bottom - (tall - FRAME.height) / 2);
    const { x, y, z } = this.neck;
    const away = tall / 2 / Math.tan(MathUtils.degToRad(LENS / 2));
    this.camera.aspect = aspect;
    this.camera.position.set(x, y + bottom + tall / 2, z + away);
    this.camera.updateProjectionMatrix();
  }

  /** Free the graphics card. */
  close(): void {
    dispose(this.root);
  }
}
