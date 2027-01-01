import { FaceLandmarker, type FaceLandmarkerResult } from '@mediapipe/tasks-vision';
import wasmLoaderPath from '@mediapipe/tasks-vision/vision_wasm_module_internal.js?url';
import wasmBinaryPath from '@mediapipe/tasks-vision/vision_wasm_module_internal.wasm?url';
import { BLENDSHAPE_NAMES } from './blendshapes';
import type { TrackFrame } from './format';
import { matrixToPose } from './pose';
import type { Delegate } from './messages';

const round = (x: number, digits: number) => Number(x.toFixed(digits));

export interface Tracker {
  landmarker: FaceLandmarker;
  delegate: Delegate;
  /**
   * Pictures reach the tracker through WebGL, on the CPU too. When the browser drops the graphics
   * context, the tracker does not complain: it goes on with the last picture for ever.
   */
  isBlind: () => boolean;
}

/** Load the face tracker. If the GPU does not work, the CPU takes over. All files are local. */
export async function createTracker(modelUrl: string, preferred: Delegate): Promise<Tracker> {
  const create = async (delegate: Delegate): Promise<Tracker> => {
    const canvas = new OffscreenCanvas(1, 1);
    const landmarker = await FaceLandmarker.createFromOptions(
      { wasmLoaderPath, wasmBinaryPath },
      {
        canvas,
        baseOptions: { modelAssetPath: modelUrl, delegate },
        runningMode: 'VIDEO',
        numFaces: 1,
        outputFaceBlendshapes: true,
        outputFacialTransformationMatrixes: true,
      },
    );
    return { landmarker, delegate, isBlind: () => !!canvas.getContext('webgl2')?.isContextLost() };
  };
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
