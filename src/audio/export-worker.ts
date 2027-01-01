import {
  AudioSample,
  AudioSampleSource,
  BufferTarget,
  Output,
  StreamTarget,
  WavOutputFormat,
} from 'mediabunny';
import { VoiceChain } from '../voice/chain';
import { PitchShifter } from '../voice/pitch/shifter';
import type { VoiceSettings } from '../voice/settings';
import { decodeAudio, openAudio } from './decode';
import { BLOCK, SAMPLE_RATE } from './format';
import { Mixer } from './mixer';

export interface ExportJob {
  /** Only the speakers that are heard. Offsets are frames at 48 kHz. */
  speakers: { file: Blob; voice: VoiceSettings; offset: number }[];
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
const BATCH = 375 * BLOCK;

const post = (message: ExportMessage, transfer: Transferable[] = []) =>
  self.postMessage(message, { transfer });

self.onmessage = ({ data }: MessageEvent<ExportJob>) => {
  run(data).catch((e: unknown) => {
    post({ type: 'error', message: e instanceof Error ? e.message : String(e) });
  });
};

async function run({ speakers, length, handle }: ExportJob): Promise<void> {
  const tracks = await Promise.all(speakers.map(({ file }) => openAudio(file)));
  const feeds = tracks.map((track) => track && decodeAudio(track));
  const mixer = new Mixer(speakers.map(() => new VoiceChain(new PitchShifter())));
  speakers.forEach(({ voice }, i) => mixer.set(i, { voice, audible: true }));
  mixer.seek(
    0,
    speakers.map(({ offset }) => offset),
  );

  const target = handle
    ? new StreamTarget(await handle.createWritable(), { chunked: true })
    : new BufferTarget();
  const output = new Output({
    format: new WavOutputFormat({ large: length * BYTES_PER_FRAME > PLAIN_WAV_BYTES }),
    target,
  });
  const source = new AudioSampleSource({ codec: 'pcm-s24' });
  output.addAudioTrack(source);
  await output.start();

  const left = new Float32Array(BLOCK);
  const right = new Float32Array(BLOCK);
  for (let written = 0; written < length; ) {
    const frames = Math.min(BATCH, length - written);
    const data = new Float32Array(2 * frames);
    for (let i = 0; i < frames; ) {
      const hungry = mixer.hungry();
      if (hungry >= 0) {
        const next = await feeds[hungry]?.next();
        if (!next || next.done) mixer.queue(hungry).finish();
        else mixer.queue(hungry).push(next.value.start, next.value.left, next.value.right);
      } else if (mixer.process(left, right)) {
        const count = Math.min(BLOCK, frames - i);
        data.set(left.subarray(0, count), i);
        data.set(right.subarray(0, count), frames + i);
        i += count;
      }
    }
    const sample = new AudioSample({
      data,
      format: 'f32-planar',
      numberOfChannels: 2,
      sampleRate: SAMPLE_RATE,
      timestamp: written / SAMPLE_RATE,
    });
    await source.add(sample);
    sample.close();
    written += frames;
    post({ type: 'progress', done: written / length });
  }
  await output.finalize();
  const data = target instanceof BufferTarget ? target.buffer : null;
  if (data) post({ type: 'done', data }, [data]);
  else post({ type: 'done' });
}
