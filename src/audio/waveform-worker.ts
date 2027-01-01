import { decodeAudio, openAudio } from './decode';
import { PEAKS_PER_SECOND, SAMPLE_RATE } from './format';

const FRAMES_PER_PEAK = SAMPLE_RATE / PEAKS_PER_SECOND;
/** Peaks per message: the drawing grows in steps of five seconds. */
const PER_MESSAGE = 5 * PEAKS_PER_SECOND;

/** Peaks 0..255 from index `at` on. The last message says `done`. */
export interface WaveformPart {
  at: number;
  peaks: Uint8Array;
  done: boolean;
}

self.onmessage = async ({ data: file }: MessageEvent<Blob>) => {
  let peaks = new Uint8Array(PER_MESSAGE);
  let at = 0;
  const send = (done: boolean) => {
    const part: WaveformPart = { at, peaks, done };
    self.postMessage(part);
    at += PER_MESSAGE;
    peaks = new Uint8Array(PER_MESSAGE);
  };

  try {
    const track = await openAudio(file);
    if (track) {
      for await (const { start, left, right } of decodeAudio(track)) {
        for (let i = 0; i < left.length; i++) {
          const index = Math.floor((start + i) / FRAMES_PER_PEAK);
          while (index >= at + PER_MESSAGE) send(false);
          const level = Math.round(
            255 * Math.min(1, Math.max(Math.abs(left[i]!), Math.abs(right[i]!))),
          );
          if (index >= at && level > peaks[index - at]!) peaks[index - at] = level;
        }
      }
    }
  } catch {
    // A file that breaks off in the middle is silent from there on.
  }
  send(true);
};
