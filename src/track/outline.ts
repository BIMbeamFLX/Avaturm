import { FaceLandmarker, type NormalizedLandmark } from '@mediapipe/tasks-vision';

/** A face is drawn from these lines only; the full mesh would be four times as much. */
const LINES = [
  ...FaceLandmarker.FACE_LANDMARKS_CONTOURS,
  ...FaceLandmarker.FACE_LANDMARKS_LEFT_IRIS,
  ...FaceLandmarker.FACE_LANDMARKS_RIGHT_IRIS,
];
const POINTS = [...new Set(LINES.flatMap(({ start, end }) => [start, end]))];

/** Numbers in the outline of a face: x and y of every point. */
export const OUTLINE_SIZE = POINTS.length * 2;

/** The outline is drawn between these pairs of its points. */
export function outlineLines(): Uint16Array<ArrayBuffer> {
  return Uint16Array.from(
    LINES.flatMap(({ start, end }) => [POINTS.indexOf(start), POINTS.indexOf(end)]),
  );
}

/** The points of the outline, x and y in 0..65535 of the picture. */
export function outlineOf(face: readonly NormalizedLandmark[]): Uint16Array<ArrayBuffer> {
  const unit = (v: number) => Math.round(65535 * Math.min(1, Math.max(0, v)));
  return Uint16Array.from(POINTS.flatMap((n) => [unit(face[n]!.x), unit(face[n]!.y)]));
}
