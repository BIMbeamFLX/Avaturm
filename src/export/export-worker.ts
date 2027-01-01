import {
  AudioSample,
  AudioSampleSource,
  BufferTarget,
  CanvasSource,
  Mp4OutputFormat,
  Output,
  StreamTarget,
  WavOutputFormat,
  WebMOutputFormat,
} from 'mediabunny';
import { decodeAudio, openAudio } from '../audio/decode';
import { BLOCK, SAMPLE_RATE } from '../audio/format';
import { Mixer } from '../audio/mixer';
import { FPS } from '../track/clean';
import { VoiceChain } from '../voice/chain';
import { PitchShifter } from '../voice/pitch/shifter';
import type { VoiceSettings } from '../voice/settings';
import { audioConfig, type VideoKind, videoConfig } from './formats';
import type { SceneJob } from './scene';

export type Kind = 'wav' | VideoKind;

export interface ExportJob {
  kind: Kind;
  /** Only the speakers that are heard. Offsets are frames at 48 kHz. */
  voices: { file: Blob; voice: VoiceSettings; offset: number }[];
  /** What is seen, in a video. */
  scene?: SceneJob;
  /** Frames at 48 kHz. */
  length: number;
  /** Where to write. Without it, the file is built in memory. */
  handle?: FileSystemFileHandle;
}

export type ExportMessage =
  | { type: 'progress'; done: number }
  | { type: 'done'; data?: ArrayBuffer }
  | { type: 'error'; message: string };

const BYTES_PER_FRAME = 6;
/** A plain WAV file holds 4 GiB, about four hours. Longer ones use its big sibling RF64. */
const PLAIN_WAV_BYTES = 4e9;
/** Sound and pictures take turns, a second each. */
const BATCH = 375 * BLOCK;

const post = (message: ExportMessage, transfer: Transferable[] = []) =>
  self.postMessage(message, { transfer });
const fail = (message: string) => post({ type: 'error', message });

self.onmessage = ({ data }: MessageEvent<ExportJob>) => {
  run(data).catch((e: unknown) => {
    const { name, message } = e instanceof Error ? e : new Error(String(e));
    const isFull = name === 'QuotaExceededError';
    fail(isFull ? 'There is not enough room for the file.' : message);
  });
};

/** The sound of the episode, a second at a time. */
async function* mix(voices: ExportJob['voices'], length: number): AsyncGenerator<AudioSample> {
  const tracks = await Promise.all(voices.map(({ file }) => openAudio(file)));
  const feeds = tracks.map((track) => track && decodeAudio(track));
  const mixer = new Mixer(voices.map(() => new VoiceChain(new PitchShifter())));
  voices.forEach(({ voice }, i) => mixer.set(i, { voice, audible: true }));
  mixer.seek(
    0,
    voices.map(({ offset }) => offset),
  );
  const left = new Float32Array(BLOCK);
  const right = new Float32Array(BLOCK);
  for (let at = 0; at < length; at += BATCH) {
    const frames = Math.min(BATCH, length - at);
    const data = new Float32Array(2 * frames);
    for (let i = 0; i < frames; ) {
      const hungry = mixer.hungry();
      if (hungry >= 0) {
        const next = await feeds[hungry]?.next();
        if (!next || next.done) mixer.queue(hungry).finish();
        else mixer.queue(hungry).push(next.value);
      } else if (mixer.process(left, right)) {
        const count = Math.min(BLOCK, frames - i);
        data.set(left.subarray(0, count), i);
        data.set(right.subarray(0, count), frames + i);
        i += count;
      }
    }
    yield new AudioSample({
      data,
      format: 'f32-planar',
      numberOfChannels: 2,
      sampleRate: SAMPLE_RATE,
      timestamp: at / SAMPLE_RATE,
    });
  }
}

const formatFor = (kind: Kind, length: number) => {
  const isLarge = length * BYTES_PER_FRAME > PLAIN_WAV_BYTES;
  if (kind === 'wav') return new WavOutputFormat({ large: isLarge });
  return kind === 'mp4' ? new Mp4OutputFormat() : new WebMOutputFormat();
};

/** What is written gets to its place when the stream is closed. */
async function openFile(handle: FileSystemFileHandle): Promise<FileSystemWritableFileStream> {
  // Windows lets nobody replace a file that a player has open. That would come out at the very end.
  const trial = await handle.createWritable();
  await trial.close().catch(() => {
    throw new Error('The file cannot be replaced. Close it in other programs first.');
  });
  return handle.createWritable();
}

async function run({ kind, voices, scene, length, handle }: ExportJob): Promise<void> {
  // three.js is large, and a WAV file does not need it.
  const onlost = () => fail('The browser lost its graphics driver.');
  const shown = scene && (await (await import('./scene')).openScene(scene, onlost));
  const file = handle && (await openFile(handle));
  // Mediabunny closes what it writes to, also when the last part of an export has failed. So it gets
  // a stream that it may close.
  const target = file
    ? new StreamTarget(new WritableStream({ write: (part) => file.write(part) }), { chunked: true })
    : new BufferTarget();
  const output = new Output({ format: formatFor(kind, length), target });
  const sound = new AudioSampleSource(kind === 'wav' ? { codec: 'pcm-s24' } : audioConfig(kind));
  const pictures = shown && kind !== 'wav' && new CanvasSource(shown.canvas, videoConfig(kind));
  if (pictures) output.addVideoTrack(pictures, { frameRate: FPS });
  output.addAudioTrack(sound);
  await output.start();

  let written = 0;
  let picture = 0;
  for await (const sample of mix(voices, length)) {
    await sound.add(sample);
    written += sample.numberOfFrames;
    sample.close();
    for (; pictures && picture / FPS < written / SAMPLE_RATE; picture++) {
      shown!.draw(picture / FPS);
      await pictures.add(picture / FPS, 1 / FPS);
    }
    post({ type: 'progress', done: written / length });
  }
  await output.finalize();
  await file?.close();
  const data = target instanceof BufferTarget ? target.buffer : null;
  if (data) post({ type: 'done', data }, [data]);
  else post({ type: 'done' });
}
