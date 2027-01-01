import { onlyDamage } from '../file/packets';
import { decodeAudio, openAudio } from './decode';
import { PEAKS_PER_SECOND, SAMPLE_RATE } from './format';

const FRAMES_PER_PEAK = SAMPLE_RATE / PEAKS_PER_SECOND;
/** Peaks per message: the drawing grows in steps of five seconds. */
const PER_MESSAGE = 5 * PEAKS_PER_SECOND;
/** Frames without sound that count as missing. Recordings of calls leave out up to 0.4 s. */
const HOLE = 0.5 * SAMPLE_RATE;
/** Wait this long before reading a file again that could not be read. Its disk may come back. */
const RETRY_MS = 1000;

export type WaveformNews =
  /** Peaks 0..255 from index `at` on. */
  | { type: 'peaks'; at: number; peaks: Uint8Array }
  /** The file cannot be read. It is tried again until it can. */
  | { type: 'gone' }
  /** That was all. So many seconds are missing between the first and the last sound. */
  | { type: 'end'; lost: number };

const tell = (news: WaveformNews) => self.postMessage(news);

self.onmessage = async ({ data: file }: MessageEvent<Blob>) => {
  let peaks = new Uint8Array(PER_MESSAGE);
  let at = 0;
  /** Frame up to which the sound has been read, and frames that were missing on the way. */
  let end = 0;
  let lost = 0;
  const goOnAt = (frame: number) => {
    if (frame - end > HOLE) lost += frame - end;
    end = Math.max(end, frame);
  };
  const send = () => {
    tell({ type: 'peaks', at, peaks });
    at += PER_MESSAGE;
    peaks = new Uint8Array(PER_MESSAGE);
  };

  const read = async () => {
    const track = await openAudio(file);
    if (!track) return;
    end ||= SAMPLE_RATE * ((await track.getFirstTimestamp().catch(onlyDamage)) ?? 0);
    for await (const { start, left, right } of decodeAudio(track, at * FRAMES_PER_PEAK)) {
      goOnAt(start);
      end = Math.max(end, start + left.length);
      for (let i = 0; i < left.length; i++) {
        const index = Math.floor((start + i) / FRAMES_PER_PEAK);
        while (index >= at + PER_MESSAGE) send();
        const level = Math.round(
          255 * Math.min(1, Math.max(Math.abs(left[i]!), Math.abs(right[i]!))),
        );
        if (index >= at && level > peaks[index - at]!) peaks[index - at] = level;
      }
    }
    goOnAt(SAMPLE_RATE * ((await track.computeDuration().catch(onlyDamage)) ?? 0));
  };

  for (let told = false; ; told = true) {
    try {
      await read();
      break;
    } catch {
      if (!told) tell({ type: 'gone' });
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    }
  }
  send();
  tell({ type: 'end', lost: lost / SAMPLE_RATE });
};
