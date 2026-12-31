import {
  ALL_FORMATS,
  type AudioSample,
  AudioSampleSink,
  BlobSource,
  Input,
  type InputAudioTrack,
} from 'mediabunny';
import { SAMPLE_RATE } from './format';
import { type DecodedBlock, type PcmChunk, placeOnTimeline } from './timeline';

/** Decoders need a run-up after a jump before their output is right. */
const RUN_UP_SECONDS = 0.2;

/** The sound of a file, or null if it has none that this browser can decode. */
export async function openAudio(file: Blob): Promise<InputAudioTrack | null> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const track = await input.getPrimaryAudioTrack();
  return track && (await track.canDecode()) ? track : null;
}

/** Decode an audio track to 48 kHz. The first chunk covers `fromFrame` or lies before it. */
export function decodeAudio(track: InputAudioTrack, fromFrame = 0): AsyncGenerator<PcmChunk> {
  return placeOnTimeline(decodedBlocks(track, fromFrame / SAMPLE_RATE - RUN_UP_SECONDS));
}

async function* decodedBlocks(
  track: InputAudioTrack,
  fromSeconds: number,
): AsyncGenerator<DecodedBlock> {
  for await (const sample of new AudioSampleSink(track).samples(fromSeconds)) {
    try {
      const left = plane(sample, 0);
      yield {
        timestamp: sample.timestamp,
        sampleRate: sample.sampleRate,
        left,
        right: sample.numberOfChannels > 1 ? plane(sample, 1) : left,
      };
    } finally {
      sample.close();
    }
  }
}

function plane(sample: AudioSample, planeIndex: number): Float32Array {
  const data = new Float32Array(sample.numberOfFrames);
  sample.copyTo(data, { format: 'f32-planar', planeIndex });
  return data;
}
