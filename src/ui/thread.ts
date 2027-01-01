import type { Turn } from '../studio/conversation';
import { smooth } from './numbers';

/** Half the width of a change of lane. */
const BEND = 10;

interface Flat {
  from: number;
  /** End of the words. From here to `to` nobody has taken over yet. */
  spoken: number;
  to: number;
  lane: number;
}

interface Bend {
  from: number;
  to: number;
  lanes: [before: number, after: number];
}

/** The line through the lanes that lies with whoever has the word. Lengths are pixels. */
export class Thread {
  readonly flats: Flat[] = [];
  readonly bends: Bend[] = [];

  /** `x` places a moment, `width` ends the visible part. */
  constructor(turns: readonly Turn[], x: (time: number) => number, width: number) {
    const start = (i: number) => x(turns[i]!.from);
    const end = (i: number) => (i + 1 < turns.length ? start(i + 1) : x(turns[i]!.to));
    /** Half the bend that leads into a turn. Neighbours must not touch. */
    const bend = (i: number) => {
      if (i === 0 || i === turns.length || turns[i]!.lane === turns[i - 1]!.lane) return 0;
      const room = Math.min(start(i) - start(i - 1), end(i) - start(i)) / 2;
      return Math.min(BEND, Math.max(0.5, room));
    };
    turns.forEach((turn, i) => {
      const half = bend(i);
      const from = start(i) + half;
      const to = end(i) - bend(i + 1);
      if (to < -BEND || from > width + 2 * BEND) return;
      if (half)
        this.bends.push({
          from: from - 2 * half,
          to: from,
          lanes: [turns[i - 1]!.lane, turn.lane],
        });
      this.flats.push({
        from,
        spoken: Math.min(to, Math.max(from, x(turn.to))),
        to,
        lane: turn.lane,
      });
    });
  }

  /** Height in lanes at a place, and whose word it is there. Null before the first word. */
  at(px: number): { height: number; lane: number } | null {
    const bend = this.bends.find((b) => px >= b.from && px <= b.to);
    if (bend) {
      const share = smooth((px - bend.from) / (bend.to - bend.from));
      const [before, after] = bend.lanes;
      return { height: before + (after - before) * share, lane: share < 0.5 ? before : after };
    }
    const flat = this.flats.findLast((f) => f.from <= px);
    return flat ? { height: flat.lane, lane: flat.lane } : null;
  }

  draw(c: CanvasRenderingContext2D, y: (lane: number) => number, ink: string, paper: string): void {
    // Hundreds of turns side by side would hide the voices. The line fades in where there is room.
    const visible = Math.min(1, 2 - (24 * this.bends.length) / c.canvas.clientWidth);
    if (visible <= 0) return;
    const bends = new Path2D();
    for (const {
      from,
      to,
      lanes: [before, after],
    } of this.bends) {
      const third = (to - from) / 3;
      bends.moveTo(from, y(before));
      // Exactly the curve that at() follows.
      bends.bezierCurveTo(from + third, y(before), to - third, y(after), to, y(after));
    }
    const words = new Path2D();
    const silence = new Path2D();
    for (const { from, spoken, to, lane } of this.flats) {
      const pause = to - spoken > 6;
      words.moveTo(from, y(lane));
      words.lineTo(pause ? spoken : to, y(lane));
      if (!pause) continue;
      silence.moveTo(spoken + 5, y(lane));
      silence.lineTo(to, y(lane));
    }
    c.save();
    c.globalAlpha = visible;
    c.lineJoin = 'round';
    c.strokeStyle = paper;
    c.lineWidth = 5.5;
    c.stroke(bends);
    c.strokeStyle = ink;
    c.lineWidth = 2.25;
    c.stroke(words);
    c.stroke(bends);
    c.lineCap = 'round';
    c.setLineDash([0.01, 5]);
    c.lineWidth = 2.6;
    c.stroke(silence);
    c.restore();
  }
}
