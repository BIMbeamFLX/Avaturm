import { FaceLandmarker, type FaceLandmarkerResult } from '@mediapipe/tasks-vision';
import wasmLoaderPath from '@mediapipe/tasks-vision/vision_wasm_module_internal.js?url';
import wasmBinaryPath from '@mediapipe/tasks-vision/vision_wasm_module_internal.wasm?url';
import { BLENDSHAPE_NAMES } from './blendshapes';
import type { TrackFrame } from './format';
import { matrixToPose } from './pose';
import type { Delegate } from './messages';

/**
 * Do not raise without checking the bundle: releases from 1.0.0 on send usage metrics to
 * Google (odml.pa.googleapis.com) and offer no switch to turn that off.
 */
export const TRACKER_VERSION = '0.10.35';
export const MODEL_SHA256 = '64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff';

const round = (x: number, digits: number) => Number(x.toFixed(digits));

/** Load the face tracker, on the GPU if possible, else on the CPU. All files are local. */
export async function createTracker(
  modelUrl: string,
  preferred: Delegate,
): Promise<{ landmarker: FaceLandmarker; delegate: Delegate }> {
  const create = async (delegate: Delegate) => ({
    delegate,
    landmarker: await FaceLandmarker.createFromOptions(
      { wasmLoaderPath, wasmBinaryPath },
      {
        baseOptions: { modelAssetPath: modelUrl, delegate },
        runningMode: 'VIDEO',
        numFaces: 1,
        outputFaceBlendshapes: true,
        outputFacialTransformationMatrixes: true,
      },
    ),
  });
  if (preferred === 'CPU') return create('CPU');
  try {
    return await create('GPU');
  } catch (e) {
    console.warn('GPU tracking is not available, using the CPU.', e);
    return create('CPU');
  }
}

/** Turn one tracker result into a track frame. Weights are matched by name, never by index. */
export function resultToFrame(
  t: number,
  result: Pick<FaceLandmarkerResult, 'faceBlendshapes' | 'facialTransformationMatrixes'>,
): TrackFrame {
  const time = round(t, 6);
  const shapes = result.faceBlendshapes[0];
  const matrix = result.facialTransformationMatrixes[0];
  if (!shapes || !matrix) return { t: time, w: null };

  const byName = new Map(shapes.categories.map((c) => [c.categoryName, c.score]));
  const w = BLENDSHAPE_NAMES.map((name) => {
    const score = byName.get(name);
    if (score === undefined) throw new Error(`tracker did not return blendshape ${name}`);
    return round(Math.min(1, Math.max(0, score)), 4);
  });
  const { q, p } = matrixToPose(matrix.data);
  return {
    t: time,
    w,
    q: [round(q[0], 6), round(q[1], 6), round(q[2], 6), round(q[3], 6)],
    p: [round(p[0], 3), round(p[1], 3), round(p[2], 3)],
  };
}
