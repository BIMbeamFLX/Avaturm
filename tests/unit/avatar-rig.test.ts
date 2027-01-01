import { describe, expect, test } from 'vitest';
import { headRotation, linkShapes, multiply, showWeights } from '../../src/avatar/rig';
import type { Quat } from '../../src/track/pose';

describe('weights', () => {
  test('find their shapes by name, whatever the order, on every mesh', () => {
    const face = {
      morphTargetDictionary: { jawOpen: 0, tongueOut: 1, eyeBlinkLeft: 2 },
      morphTargetInfluences: [0, 0, 0],
    };
    const teeth = { morphTargetDictionary: { jawOpen: 0 }, morphTargetInfluences: [0] };
    const links = linkShapes(['eyeBlinkLeft', 'jawOpen'], [face, teeth, {}]);
    showWeights(links, [0.505, 1]);
    expect(face.morphTargetInfluences).toEqual([1, 0, 0.5]);
    expect(teeth.morphTargetInfluences).toEqual([1]);
  });

  test('that are next to nothing are exactly 0, which costs no drawing time', () => {
    const face = { morphTargetDictionary: { jawOpen: 0 }, morphTargetInfluences: [1] };
    const links = linkShapes(['jawOpen'], [face]);
    showWeights(links, [0.009]);
    expect(face.morphTargetInfluences).toEqual([0]);
    // And there is no jump above it.
    showWeights(links, [0.0101]);
    expect(face.morphTargetInfluences[0]).toBeLessThan(0.0002);
  });
});

describe('headRotation', () => {
  const turned = (axis: [number, number, number], degrees: number): Quat => {
    const [half, size] = [(degrees * Math.PI) / 360, Math.hypot(...axis)];
    return [...axis.map((x) => (x / size) * Math.sin(half)), Math.cos(half)] as Quat;
  };
  const look = turned([0.2, 1, -0.4], 35);

  test('turns a straight bone just like the face', () => {
    expect(headRotation(look, [0, 0, 0, 1], [0, 0, 0, 1])).toEqual(look);
  });

  test('turns the head around the axes of the figure, wherever the bones point', () => {
    const parent = turned([1, 2, 3], 80);
    const rest = turned([-3, 1, 0.5], 140);
    // Where the bone stands in the figure is what it was at rest, and then turned.
    const stands = multiply(parent, headRotation(look, parent, rest));
    multiply(look, multiply(parent, rest)).forEach((x, i) => expect(stands[i]).toBeCloseTo(x, 9));
  });

  test('leaves the bone alone for a face that looks ahead', () => {
    const rest = turned([-3, 1, 0.5], 140);
    headRotation([0, 0, 0, 1], turned([1, 2, 3], 80), rest).forEach((x, i) =>
      expect(x).toBeCloseTo(rest[i]!, 9),
    );
  });
});
