import type { InputAudioTrack } from 'mediabunny';
import { decodeAudio, openAudio } from './decode';
import { SAMPLE_RATE } from './format';
import type { Feed, OpenFiles, ToFeeder } from './messages';
import type { PcmChunk } from './timeline';

/** Decoded sound kept ahead of the playhead. */
const AHEAD = 1.5 * SAMPLE_RATE;
/** Small decoder blocks are sent together, so the audio thread has less to unpack. */
const BATCH = 4800;

let stopCurrent = () => {};

self.onmessage = async ({ data }: MessageEvent<OpenFiles>) => {
  stopCurrent();
  const { files, port } = data;
  // A file that has gone since it was added is silent.
  const gone: number[] = [];
  const open = (file: Blob, index: number) =>
    openAudio(file).catch(() => {
      gone.push(index);
      return null;
    });
  stopCurrent = serve(await Promise.all(files.map(open)), port);
  self.postMessage(gone);
};

function serve(tracks: (InputAudioTrack | null)[], port: MessagePort): () => void {
  let epoch = -1;
  let at: number[] = [];
  let wake = Promise.withResolvers<void>();

  const send = (index: number, own: number, chunk?: PcmChunk) => {
    const message: Feed = { epoch: own, index, chunk };
    port.postMessage(message, chunk ? [...new Set([chunk.left.buffer, chunk.right.buffer])] : []);
  };

  const feed = async (index: number, from: number, own: number) => {
    const track = tracks[index];
    if (track) {
      for await (const chunk of batched(decodeAudio(track, from))) {
        if (own !== epoch) return;
        const end = chunk.start + chunk.left.length;
        send(index, own, chunk);
        while (own === epoch && end > at[index]! + AHEAD) await wake.promise;
        if (own !== epoch) return;
      }
    }
    if (own === epoch) send(index, own);
  };

  port.onmessage = ({ data }: MessageEvent<ToFeeder>) => {
    at = data.at;
    if (data.type === 'start') {
      epoch = data.epoch;
      data.at.forEach((from, index) => {
        // A file that breaks off in the middle is silent from there on.
        feed(index, from, epoch).catch(() => send(index, data.epoch));
      });
    }
    wake.resolve();
    wake = Promise.withResolvers();
  };

  return () => {
    epoch = -1;
    wake.resolve();
    port.close();
  };
}

/** Join neighbouring chunks until they reach the batch size. */
async function* batched(chunks: AsyncIterable<PcmChunk>): AsyncGenerator<PcmChunk> {
  let parts: PcmChunk[] = [];
  let length = 0;
  const join = (): PcmChunk => {
    const side = (key: 'left' | 'right') => {
      const out = new Float32Array(length);
      let at = 0;
      for (const part of parts) {
        out.set(part[key], at);
        at += part[key].length;
      }
      return out;
    };
    const left = side('left');
    const mono = parts.every((p) => p.left === p.right);
    return { start: parts[0]!.start, left, right: mono ? left : side('right') };
  };
  for await (const chunk of chunks) {
    const last = parts.at(-1);
    if (last && chunk.start !== last.start + last.left.length) {
      yield join();
      parts = [];
      length = 0;
    }
    parts.push(chunk);
    length += chunk.left.length;
    if (length >= BATCH) {
      yield join();
      parts = [];
      length = 0;
    }
  }
  if (length > 0) yield join();
}
