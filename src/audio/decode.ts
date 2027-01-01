import {
  ALL_FORMATS,
  AudioSample,
  AudioSampleSink,
  BlobSource,
  type EncodedPacket,
  EncodedPacketSink,
  Input,
  type InputAudioTrack,
  PCM_AUDIO_CODECS,
} from 'mediabunny';
import { SAMPLE_RATE } from './format';
import { type DecodedBlock, type PcmChunk, placeOnTimeline } from './timeline';

/** Decoders need a run-up after a jump before their output is right. */
const RUN_UP_SECONDS = 0.2;
/** Packets that wait in front of the decoder. With fewer of them, Firefox takes longer. */
const QUEUE = 16;

/** The sound of a file, or null if it has none that this browser can decode. */
export async function openAudio(file: Blob): Promise<InputAudioTrack | null> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  return primarySound(input);
}

/** Phones add a second sound track that no browser knows. It must not hide the first. */
export function primarySound(input: Input): Promise<InputAudioTrack | null> {
  return input.getPrimaryAudioTrack({ filter: (track) => track.canDecode() });
}

/**
 * Decode an audio track to 48 kHz. The first chunk covers `fromFrame` or lies before it. `onloss`
 * is told how many seconds are left out where the file is damaged.
 */
export function decodeAudio(
  track: InputAudioTrack,
  fromFrame = 0,
  onloss: (seconds: number) => void = () => {},
): AsyncGenerator<PcmChunk> {
  return placeOnTimeline(decodedBlocks(track, fromFrame / SAMPLE_RATE - RUN_UP_SECONDS, onloss));
}

/** Where packets are damaged, the sound has a hole. */
async function* decodedBlocks(
  track: InputAudioTrack,
  from: number,
  onloss: (seconds: number) => void,
): AsyncGenerator<DecodedBlock> {
  const codec = await track.getCodec();
  if (PCM_AUDIO_CODECS.some((pcm) => pcm === codec)) {
    for await (const sample of new AudioSampleSink(track).samples(from)) {
      yield toBlock(sample, sample.timestamp);
    }
    return;
  }
  const sink = new EncodedPacketSink(track);
  const config = (await track.getDecoderConfig())!;
  let start = (await sink.getKeyPacket(from)) ?? (await sink.getFirstKeyPacket());
  /** The last packet that is known to be damaged, and where the hole around it begins. */
  let damaged: EncodedPacket | null = null;
  let hole: number | null = null;
  /** So many packets behind the damaged one the decoder starts again. */
  let leap = 0;
  let found = false;
  while (start) {
    const unheard: EncodedPacket[] = [];
    try {
      for await (const block of decodePackets(config, sink.packets(start), unheard)) {
        if (leap > 1) break;
        if (hole !== null) onloss(block.timestamp - hole);
        hole = null;
        leap = 0;
        found = false;
        yield block;
      }
      if (leap <= 1) break;
      found = true;
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'EncodingError')) throw e;
      damaged = unheard[0] ?? null;
      hole ??= damaged?.timestamp ?? null;
    }
    // The leaps double until there is sound again, or a file that is damaged from end to end would
    // take for ever. Then they halve, to find where the sound begins.
    do {
      leap = Math.max(1, found ? leap / 2 : 2 * leap);
      start = damaged;
      for (let i = 0; start && i < leap; i++) start = await sink.getNextKeyPacket(start);
      found ||= !start;
    } while (!start && leap > 1);
  }
  if (damaged && hole !== null) onloss(damaged.timestamp + damaged.duration - hole);
}

/**
 * Decodes packets and puts their times on the sound. The times that come out of a decoder are no
 * use: Chromium looks at the first packet only and counts on from there, across every hole.
 * `unheard` holds the packets that have not been answered yet.
 */
async function* decodePackets(
  config: AudioDecoderConfig,
  packets: AsyncIterable<EncodedPacket>,
  unheard: EncodedPacket[],
): AsyncGenerator<DecodedBlock> {
  const ready: DecodedBlock[] = [];
  let begun = false;
  let failure = null as unknown;
  let wake = () => {};

  const decoder = new AudioDecoder({
    output: (data) => {
      const sample = new AudioSample(data);
      if (sample.numberOfFrames === 0) return sample.close();
      let time = unheard[0]?.timestamp ?? sample.timestamp;
      if (!begun) {
        begun = true;
        time += silentStart(config, unheard);
        while (unheard[1] && unheard[1].timestamp < time + sample.duration / 2) unheard.shift();
      }
      unheard.shift();
      ready.push(toBlock(sample, time));
    },
    error: (e) => {
      failure = e;
      wake();
    },
  });
  decoder.ondequeue = () => wake();

  try {
    decoder.configure(config);
    for await (const packet of packets) {
      if (failure) break;
      unheard.push(packet);
      decoder.decode(packet.toEncodedAudioChunk());
      while (!failure && decoder.decodeQueueSize >= QUEUE) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
      yield* ready.splice(0);
    }
    if (!failure) {
      await decoder.flush().catch((e: unknown) => {
        failure = e;
      });
    }
    yield* ready.splice(0);
    if (failure) throw failure;
  } finally {
    if (decoder.state !== 'closed') decoder.close();
  }
}

/** Seconds that a fresh decoder keeps to itself: the pre-skip of Opus, the first packet of Vorbis. */
function silentStart({ codec, description }: AudioDecoderConfig, packets: EncodedPacket[]): number {
  if (codec === 'vorbis' && packets[1]) return packets[1].timestamp - packets[0]!.timestamp;
  if (codec !== 'opus' || !description) return 0;
  const header = ArrayBuffer.isView(description)
    ? new DataView(description.buffer, description.byteOffset)
    : new DataView(description);
  return header.getUint16(10, true) / 48_000;
}

function toBlock(sample: AudioSample, timestamp: number): DecodedBlock {
  const left = plane(sample, 0);
  const right = sample.numberOfChannels > 1 ? plane(sample, 1) : left;
  // In surround sound the voice is on the third channel, and cameras put microphones there.
  for (let c = 2; c < sample.numberOfChannels; c++) {
    plane(sample, c).forEach((v, i) => {
      left[i]! += Math.SQRT1_2 * v;
      right[i]! += Math.SQRT1_2 * v;
    });
  }
  sample.close();
  return { timestamp, sampleRate: sample.sampleRate, left, right };
}

function plane(sample: AudioSample, planeIndex: number): Float32Array {
  const data = new Float32Array(sample.numberOfFrames);
  sample.copyTo(data, { format: 'f32-planar', planeIndex });
  // Recordings in floats can hold broken samples. Filters and echoes would keep them for ever.
  for (let i = 0; i < data.length; i++) if (!(Math.abs(data[i]!) < 1e3)) data[i] = 0;
  return data;
}
