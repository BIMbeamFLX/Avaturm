import { WebGLRenderer } from 'three';
import { Figure } from '../avatar/figure';
import { cleanFace } from '../track/clean';
import { type FrameBatch, LiveTrack } from '../track/live';
import type { Box, Still } from './still';

/** Somebody who is seen. */
export interface Actor {
  name: string;
  /** A GLB file, or an address of our own. */
  avatar: Blob | string;
  /** As in CSS. */
  colour: string;
  track: FrameBatch[];
  /** Seconds on the timeline at which the recording starts. */
  offset: number;
}

export interface SceneJob extends Still {
  cast: (Actor & { box: Box })[];
}

/** Everything that is seen. `draw` puts a moment of the episode on the canvas. */
export async function openScene({ back, front, cast }: SceneJob) {
  const { width, height } = back;
  const actors = await Promise.all(
    cast.map(async ({ name, box, avatar, colour, track: batches, offset }) => {
      const figure = await Figure.load(avatar).catch((e: Error) => {
        throw new Error(`The avatar of ${name} cannot be used. ${e.message}`);
      });
      figure.colour = colour;
      figure.frame(box.width / box.height);
      const track = new LiveTrack();
      for (const batch of batches) track.append(batch);
      return { box, figure, track, offset };
    }),
  );
  const glass = new OffscreenCanvas(width, height);
  const renderer = new WebGLRenderer({ canvas: glass, alpha: true, antialias: true });
  renderer.setSize(width, height, false);
  renderer.setScissorTest(true);
  const canvas = new OffscreenCanvas(width, height);
  const picture = canvas.getContext('2d', { alpha: false })!;

  const draw = (time: number) => {
    for (const { box, figure, track, offset } of actors) {
      const { w, q } = cleanFace(track, time - offset);
      figure.pose(w, q);
      // The graphics card counts from the bottom.
      const place = [box.x, height - box.y - box.height, box.width, box.height] as const;
      renderer.setViewport(...place);
      renderer.setScissor(...place);
      renderer.render(figure.scene, figure.camera);
    }
    // three.js would go on without a word, and the avatars would be missing.
    if (renderer.getContext().isContextLost()) {
      throw new Error('The browser lost the graphics card.');
    }
    for (const layer of [back, glass, front]) picture.drawImage(layer, 0, 0);
  };
  return { canvas, draw };
}
