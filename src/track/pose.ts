export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];

export interface Pose {
  /** Unit quaternion x, y, z, w. */
  q: Quat;
  /** Translation in MediaPipe's metric space. */
  p: Vec3;
}

/**
 * Split a column-major 4x4 matrix of uniform scale, rotation and translation into a pose.
 * Throws when the bottom row is not 0 0 0 1, which is how a row-major matrix would show up.
 */
export function matrixToPose(m: ArrayLike<number>): Pose {
  if (m.length !== 16) throw new Error(`pose matrix: expected 16 values, got ${m.length}`);
  const at = (row: number, col: number) => m[col * 4 + row] as number;
  const bottomRowOk =
    Math.abs(at(3, 0)) < 1e-4 &&
    Math.abs(at(3, 1)) < 1e-4 &&
    Math.abs(at(3, 2)) < 1e-4 &&
    Math.abs(at(3, 3) - 1) < 1e-4;
  if (!bottomRowOk) throw new Error('pose matrix: bottom row is not 0 0 0 1');

  const scale = Math.hypot(at(0, 0), at(1, 0), at(2, 0));
  if (!(scale > 0)) throw new Error('pose matrix: scale is not positive');
  const r = (row: number, col: number) => at(row, col) / scale;

  // Pick the largest component first, so the division stays well conditioned.
  const trace = r(0, 0) + r(1, 1) + r(2, 2);
  let q: Quat;
  if (trace > 0) {
    const s = 2 * Math.sqrt(1 + trace);
    q = [(r(2, 1) - r(1, 2)) / s, (r(0, 2) - r(2, 0)) / s, (r(1, 0) - r(0, 1)) / s, s / 4];
  } else if (r(0, 0) > r(1, 1) && r(0, 0) > r(2, 2)) {
    const s = 2 * Math.sqrt(1 + r(0, 0) - r(1, 1) - r(2, 2));
    q = [s / 4, (r(0, 1) + r(1, 0)) / s, (r(0, 2) + r(2, 0)) / s, (r(2, 1) - r(1, 2)) / s];
  } else if (r(1, 1) > r(2, 2)) {
    const s = 2 * Math.sqrt(1 + r(1, 1) - r(0, 0) - r(2, 2));
    q = [(r(0, 1) + r(1, 0)) / s, s / 4, (r(1, 2) + r(2, 1)) / s, (r(0, 2) - r(2, 0)) / s];
  } else {
    const s = 2 * Math.sqrt(1 + r(2, 2) - r(0, 0) - r(1, 1));
    q = [(r(0, 2) + r(2, 0)) / s, (r(1, 2) + r(2, 1)) / s, s / 4, (r(1, 0) - r(0, 1)) / s];
  }
  const n = Math.hypot(...q);
  return { q: [q[0] / n, q[1] / n, q[2] / n, q[3] / n], p: [at(0, 3), at(1, 3), at(2, 3)] };
}

/** Turn by `b`, and then by `a`. */
export const multiply = ([ax, ay, az, aw]: Quat, [bx, by, bz, bw]: Quat): Quat => [
  aw * bx + ax * bw + ay * bz - az * by,
  aw * by - ax * bz + ay * bw + az * bx,
  aw * bz + ax * by - ay * bx + az * bw,
  aw * bw - ax * bx - ay * by - az * bz,
];

/** The rotation for head angles in degrees, the way back from `poseAngles`. */
export function anglesPose(yaw: number, pitch: number, roll: number): Quat {
  const turn = (axis: 0 | 1 | 2, degrees: number): Quat => {
    const half = (degrees * Math.PI) / 360;
    const q: Quat = [0, 0, 0, Math.cos(half)];
    q[axis] = Math.sin(half);
    return q;
  };
  return multiply(multiply(turn(1, yaw), turn(0, pitch)), turn(2, roll));
}

/**
 * Head angles in degrees for display. Rotation order is yaw, pitch, roll (YXZ).
 * Yaw: + turns towards the subject's left. Pitch: + looks down. Roll: + tilts towards the
 * subject's right shoulder.
 */
export function poseAngles([x, y, z, w]: Quat): { yaw: number; pitch: number; roll: number } {
  const deg = 180 / Math.PI;
  const sinPitch = Math.max(-1, Math.min(1, 2 * (w * x - y * z)));
  return {
    yaw: Math.atan2(2 * (x * z + w * y), 1 - 2 * (x * x + y * y)) * deg,
    pitch: Math.asin(sinPitch) * deg,
    roll: Math.atan2(2 * (x * y + w * z), 1 - 2 * (x * x + z * z)) * deg,
  };
}
