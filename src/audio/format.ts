/** Everything inside the audio path runs at this rate, whatever the source files use. */
export const SAMPLE_RATE = 48000;
/** Frames per processing block. Fixed by the AudioWorklet. */
export const BLOCK = 128;
