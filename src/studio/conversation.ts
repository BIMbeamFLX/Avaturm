import { PEAKS_PER_SECOND } from '../audio/format';

/** Seconds of the timeline in which one person speaks without a longer pause. */
export interface Passage {
  from: number;
  to: number;
}

/** A passage that takes the word. A short remark while somebody else speaks does not. */
export interface Turn extends Passage {
  /** Index of the speaker. */
  lane: number;
}

export interface Conversation {
  passages: Passage[][];
  /** Per speaker the peak 1..255 that speech reaches. Quiet recordings have small numbers. */
  loud: number[];
}

/** Voices are compared in steps of this many peaks. */
const STEP = 5;
const STEPS_PER_SECOND = PEAKS_PER_SECOND / STEP;
/** Speech stays within 20 dB of the loudest moments of the same person ... */
const QUIETEST = 0.1;
/** ... and at least 8 dB above the hiss of the recording. */
const ABOVE_HISS = 2.5;
/** Whoever is louder than this factor is heard through the microphone of the other one. */
const BLEED = 4;
/** Nobody speaks more quietly than this peak (-30 dBFS). */
const LEAST_LOUD = 8;
const LONGEST_PAUSE = 0.7;
const SHORTEST_PASSAGE = 0.2;
/** Outlasting the other one by this many seconds is taking the word. */
const REMARK = 0.3;

/** Work out who speaks when from the peaks of all recordings. Offsets are seconds. */
export function listen(voices: readonly { peaks: Uint8Array; offset: number }[]): Conversation {
  const levels = voices.map(({ peaks }) => coarse(peaks));
  const starts = voices.map(({ offset }) => Math.round(offset * STEPS_PER_SECOND));
  const speech = levels.map(measure);
  const passages = levels.map((own, me) =>
    findPassages(own.length, starts[me]!, (i) => {
      if (own[i]! < speech[me]!.least) return false;
      const mine = own[i]! / speech[me]!.loud;
      return levels.every((other, o) => {
        const theirs = other[i + starts[me]! - starts[o]!] ?? 0;
        return o === me || theirs / speech[o]!.loud < BLEED * mine;
      });
    }),
  );
  return { passages, loud: speech.map((s) => s.loud) };
}

function coarse(peaks: Uint8Array): Uint8Array {
  const steps = new Uint8Array(Math.ceil(peaks.length / STEP));
  for (let i = 0; i < peaks.length; i++) {
    const step = Math.floor(i / STEP);
    if (peaks[i]! > steps[step]!) steps[step] = peaks[i]!;
  }
  return steps;
}

/** How loud speech gets in a recording, and the least that still is speech. */
function measure(levels: Uint8Array): { loud: number; least: number } {
  const count = new Uint32Array(256);
  for (const level of levels) count[level]!++;
  // Digital silence says nothing about the person or the microphone.
  const quantile = (share: number) => {
    let left = share * (levels.length - count[0]!);
    let level = 1;
    while (level < 255 && left >= count[level]!) left -= count[level++]!;
    return level;
  };
  // Not the very loudest moment: that may be a knock on the table.
  const loud = Math.max(LEAST_LOUD, quantile(0.995));
  return { loud, least: Math.max(QUIETEST * loud, ABOVE_HISS * quantile(0.02)) };
}

function findPassages(length: number, start: number, speaks: (i: number) => boolean): Passage[] {
  const found: Passage[] = [];
  let last: Passage | undefined;
  for (let i = 0; i < length; i++) {
    if (!speaks(i)) continue;
    const from = (start + i) / STEPS_PER_SECOND;
    const to = (start + i + 1) / STEPS_PER_SECOND;
    if (last && from - last.to <= LONGEST_PAUSE) last.to = to;
    else found.push((last = { from, to }));
  }
  return found.filter(({ from, to }) => to - from >= SHORTEST_PASSAGE);
}

/** Who has the word when, out of the passages of every speaker. */
export function findTurns(passages: readonly Passage[][]): Turn[] {
  const all = passages.flatMap((own, lane) => own.map((p) => ({ ...p, lane })));
  const turns: Turn[] = [];
  for (const next of all.sort((a, b) => a.from - b.from)) {
    const current = turns.at(-1);
    if (!current || next.to > current.to + REMARK) turns.push(next);
  }
  return turns;
}
