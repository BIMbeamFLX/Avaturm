import { HEIGHT, WIDTH } from './formats';

/** A rectangle in the picture, in pixels from its top left corner. */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What stands still: everything behind the avatars, and everything in front of them. */
export interface Still {
  back: ImageBitmap;
  front: ImageBitmap;
}

/** Around and between the tiles. */
const GAP = 24;
/** The tiles and the plates with the names look as on the stage, only larger. */
const ROUND = 8;
const PLATE = { left: 24, bottom: 34, height: 58, padding: 20, font: 31, round: 6 };
const WALL = '#1d1512';

/** Where the speakers are seen: side by side, all of the same size. */
export function tiles(count: number): Box[] {
  const width = Math.floor((WIDTH - GAP * (count + 1)) / count);
  // Four tiles are narrow. As high as the picture, they would be empty above the heads.
  const height = Math.min(HEIGHT - 2 * GAP, Math.round(1.7 * width));
  const y = Math.round((HEIGHT - height) / 2);
  return Array.from({ length: count }, (_, i) => ({ x: GAP + i * (width + GAP), y, width, height }));
}

/** Cut a text that is too wide, as `text-overflow: ellipsis` does. */
function fit(c: OffscreenCanvasRenderingContext2D, text: string, width: number): string {
  if (c.measureText(text).width <= width) return text;
  const letters = [...text];
  while (letters.length > 0 && c.measureText(`${letters.join('')}…`).width > width) letters.pop();
  return `${letters.join('')}…`;
}

/** Draw a dark tile for every speaker with a lamp of their colour, and their name. */
export function drawStill(people: readonly { name: string; colour: string }[]): Still {
  const canvas = () => new OffscreenCanvas(WIDTH, HEIGHT).getContext('2d')!;
  const [back, front] = [canvas(), canvas()];
  const look = getComputedStyle(document.documentElement);
  const well = look.getPropertyValue('--well');
  const fill = (colour: string, x: number, y: number, w: number, h: number, round: number) => {
    front.fillStyle = colour;
    front.beginPath();
    front.roundRect(x, y, w, h, round);
    front.fill();
  };

  fill(WALL, 0, 0, WIDTH, HEIGHT, 0);
  front.font = `650 ${PLATE.font}px ${look.fontFamily}`;
  front.textBaseline = 'middle';
  for (const [i, { x, y, width, height }] of tiles(people.length).entries()) {
    const { name, colour } = people[i]!;
    const middle = [x + width / 2, y + 0.42 * height] as const;
    const lamp = back.createRadialGradient(
      ...[...middle, 0] as const,
      ...[...middle, Math.hypot(width / 2, 0.58 * height)] as const,
    );
    lamp.addColorStop(0, `color-mix(in oklab, ${colour} 45%, ${well})`);
    lamp.addColorStop(0.7, well);
    back.fillStyle = lamp;
    back.fillRect(x, y, width, height);

    front.globalCompositeOperation = 'destination-out';
    fill(WALL, x, y, width, height, ROUND);
    front.globalCompositeOperation = 'source-over';
    const text = fit(front, name, width - 2 * (PLATE.left + PLATE.padding));
    const left = x + PLATE.left;
    const top = y + height - PLATE.bottom - PLATE.height;
    const wide = front.measureText(text).width + 2 * PLATE.padding;
    fill(well, left, top, wide, PLATE.height, PLATE.round);
    front.fillStyle = colour;
    front.fillText(text, left + PLATE.padding, top + PLATE.height / 2);
  }
  return { back: back.canvas.transferToImageBitmap(), front: front.canvas.transferToImageBitmap() };
}
