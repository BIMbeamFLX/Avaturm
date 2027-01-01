import { type Mesh, type Object3D, SkinnedMesh } from 'three';
import { multiply, type Quat } from '../track/pose';

/** The part of a three.js mesh that shapes need. */
export interface Shaped {
  morphTargetDictionary?: Record<string, number>;
  morphTargetInfluences?: number[];
}

/** One weight of the track and one shape that it moves. */
export interface Link {
  weight: number;
  influences: number[];
  shape: number;
}

/**
 * Which weight moves which shape, by name and never by position. A name may be on several meshes:
 * teeth and beard follow the same jaw as the face.
 */
export function linkShapes(names: readonly string[], meshes: readonly Shaped[]): Link[] {
  return meshes.flatMap(({ morphTargetDictionary: shapes = {}, morphTargetInfluences }) =>
    names.flatMap((name, weight) =>
      morphTargetInfluences && Object.hasOwn(shapes, name)
        ? [{ weight, influences: morphTargetInfluences, shape: shapes[name]! }]
        : [],
    ),
  );
}

/** Whether a mesh turns with the head: it hangs on the bone, or a point of it is tied there. */
export function turnsWith(head: Object3D, mesh: Mesh): boolean {
  const isBelow = (o: Object3D | null): boolean => o !== null && (o === head || isBelow(o.parent));
  if (!(mesh instanceof SkinnedMesh)) return isBelow(mesh);
  const { skinIndex, skinWeight } = mesh.geometry.attributes;
  const turns = mesh.skeleton.bones.map(isBelow);
  for (let i = 0; i < 4 * (skinIndex?.count ?? 0); i++) {
    const [point, k] = [Math.floor(i / 4), i % 4];
    if (skinWeight!.getComponent(point, k) > 0 && turns[skinIndex!.getComponent(point, k)]) {
      return true;
    }
  }
  return false;
}

/** Weights below this are noise. The graphics card skips a shape only at exactly 0. */
const QUIET = 0.01;

export function showWeights(links: readonly Link[], weights: ArrayLike<number>): void {
  for (const { weight, influences, shape } of links) {
    influences[shape] = Math.max(0, (weights[weight]! - QUIET) / (1 - QUIET));
  }
}

/** The way back of a unit quaternion. */
const inverse = ([x, y, z, w]: Quat): Quat => [-x, -y, -z, w];

/**
 * The rotation that the head bone gets inside its parent, so that the head turns by `turn` around
 * the axes of the figure. Bones may point anywhere at rest: `parent` is where the parent stands in
 * the figure, `rest` how the bone lies in its parent.
 */
export const headRotation = (turn: Quat, parent: Quat, rest: Quat): Quat =>
  multiply(multiply(multiply(inverse(parent), turn), parent), rest);
