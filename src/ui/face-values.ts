import { BLENDSHAPE_NAMES, type BlendshapeName } from '../track/blendshapes';
import type { FaceView } from '../track/live';
import { byId, context2d, find, setText } from './dom';

/** Numbers that change faster than this cannot be read. */
const READABLE_MS = 120;
const NOTHING = '\u2013';

type Row = [label: string, right: BlendshapeName, left?: BlendshapeName];

/** From forehead to chin. Pairs share a row, so a lopsided face is seen at a glance. */
export const GROUPS: readonly [title: string, rows: readonly Row[]][] = [
  [
    'Brows',
    [
      ['Outer brow up', 'browOuterUpRight', 'browOuterUpLeft'],
      ['Inner brows up', 'browInnerUp'],
      ['Brow down', 'browDownRight', 'browDownLeft'],
    ],
  ],
  [
    'Eyes',
    [
      ['Blink', 'eyeBlinkRight', 'eyeBlinkLeft'],
      ['Wide', 'eyeWideRight', 'eyeWideLeft'],
      ['Squint', 'eyeSquintRight', 'eyeSquintLeft'],
      ['Look up', 'eyeLookUpRight', 'eyeLookUpLeft'],
      ['Look down', 'eyeLookDownRight', 'eyeLookDownLeft'],
      ['Look in', 'eyeLookInRight', 'eyeLookInLeft'],
      ['Look out', 'eyeLookOutRight', 'eyeLookOutLeft'],
    ],
  ],
  [
    'Nose and cheeks',
    [
      ['Nose wrinkle', 'noseSneerRight', 'noseSneerLeft'],
      ['Cheek up', 'cheekSquintRight', 'cheekSquintLeft'],
      ['Cheeks puffed', 'cheekPuff'],
    ],
  ],
  [
    'Mouth',
    [
      ['Smile', 'mouthSmileRight', 'mouthSmileLeft'],
      ['Frown', 'mouthFrownRight', 'mouthFrownLeft'],
      ['Dimple', 'mouthDimpleRight', 'mouthDimpleLeft'],
      ['Stretch', 'mouthStretchRight', 'mouthStretchLeft'],
      ['Press', 'mouthPressRight', 'mouthPressLeft'],
      ['Upper lip up', 'mouthUpperUpRight', 'mouthUpperUpLeft'],
      ['Lower lip down', 'mouthLowerDownRight', 'mouthLowerDownLeft'],
      ['Sideways', 'mouthRight', 'mouthLeft'],
      ['Rounded', 'mouthFunnel'],
      ['Pucker', 'mouthPucker'],
      ['Lips closed', 'mouthClose'],
      ['Upper lip in', 'mouthRollUpper'],
      ['Lower lip in', 'mouthRollLower'],
      ['Upper shrug', 'mouthShrugUpper'],
      ['Lower shrug', 'mouthShrugLower'],
    ],
  ],
  [
    'Jaw',
    [
      ['Open', 'jawOpen'],
      ['Forward', 'jawForward'],
      ['Sideways', 'jawRight', 'jawLeft'],
    ],
  ],
];

/** Head angles and the 51 blendshape weights of one moment. */
export class FaceValues {
  private readonly cells: { index: number; bars: HTMLElement[]; number: HTMLElement }[] = [];
  private readonly head = context2d(byId<HTMLCanvasElement>('head'));
  private bars = '';
  private numbers = '';
  private readAt = 0;

  constructor() {
    const root = byId('shapes');
    for (const [title, rows] of GROUPS) {
      const heading = document.createElement('h3');
      heading.textContent = title;
      root.append(heading, ...rows.map((row) => this.buildRow(row)));
    }
  }

  /** `key` names what is shown: nothing happens while it stays the same. */
  show(face: FaceView | null | undefined, key: string, lamp: string): void {
    if (key !== this.bars) {
      this.bars = key;
      for (const { index, bars } of this.cells) {
        const scale = `scaleX(${face ? (face.weights[index]! / 255).toFixed(3) : 0})`;
        for (const bar of bars) bar.style.transform = scale;
      }
      this.drawHead(face ?? { yaw: 0, pitch: 0, roll: 0 }, lamp);
    }
    if (key === this.numbers || performance.now() - this.readAt < READABLE_MS) return;
    this.numbers = key;
    this.readAt = performance.now();
    for (const { index, number } of this.cells) {
      setText(number, face ? (face.weights[index]! / 255).toFixed(2) : NOTHING);
    }
    const way = (degrees: number, plus: string, minus: string) =>
      `${Math.abs(degrees).toFixed(1)}\u00b0 ${degrees >= 0 ? plus : minus}`;
    setText(byId('yaw'), face ? way(face.yaw, 'left', 'right') : NOTHING);
    setText(byId('pitch'), face ? way(face.pitch, 'down', 'up') : NOTHING);
    setText(byId('roll'), face ? way(face.roll, 'right', 'left') : NOTHING);
  }

  private buildRow([label, right, left]: Row): HTMLElement {
    const row = document.createElement('div');
    row.className = 'shape';
    row.title = left ? `${right}, ${left}` : right;
    const [bars, numbers] = [
      [bar(), bar()],
      [document.createElement('data'), document.createElement('data')],
    ];
    const name = document.createElement('span');
    name.textContent = label;
    const fill = (b: HTMLElement) => find(b, 'i');
    if (left) {
      row.append(numbers[0]!, bars[0]!, name, bars[1]!, numbers[1]!);
      this.watch(right, [fill(bars[0]!)], numbers[0]!);
      this.watch(left, [fill(bars[1]!)], numbers[1]!);
    } else {
      // One value for both sides: the bar grows out of the middle.
      name.append(numbers[0]!);
      row.append(document.createElement('span'), bars[0]!, name, bars[1]!);
      this.watch(right, bars.map(fill), numbers[0]!);
    }
    return row;
  }

  private watch(shape: BlendshapeName, bars: HTMLElement[], number: HTMLElement): void {
    number.dataset.shape = shape;
    this.cells.push({ index: BLENDSHAPE_NAMES.indexOf(shape), bars, number });
  }

  /** A head as in a drawing class: an oval with the lines of nose and eyes. */
  private drawHead(
    { yaw, pitch, roll }: Pick<FaceView, 'yaw' | 'pitch' | 'roll'>,
    lamp: string,
  ): void {
    const { head: c } = this;
    const [rx, ry] = [38, 52];
    const [turn, nod] = [Math.sin((yaw * Math.PI) / 180), Math.sin((pitch * Math.PI) / 180)];
    const arc = (y: number, w: number, h: number, from: number, to: number, back: boolean) => {
      c.beginPath();
      c.ellipse(0, y, Math.max(0.1, w), Math.max(0.1, h), 0, from, to, back);
      c.stroke();
    };
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, 112, 128);
    c.translate(56, 64);
    c.rotate((-roll * Math.PI) / 180);
    c.lineWidth = 3.4;
    c.strokeStyle = '#eff2e8';
    arc(0, rx, ry, 0, 2 * Math.PI, false);
    c.strokeStyle = lamp;
    arc(0, Math.abs(turn) * rx, ry, -Math.PI / 2, Math.PI / 2, turn < 0);
    arc(-4, rx, Math.abs(nod) * ry, 0, Math.PI, nod < 0);
  }
}

function bar(): HTMLElement {
  const element = document.createElement('b');
  element.append(document.createElement('i'));
  return element;
}
