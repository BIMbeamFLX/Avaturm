import type { InputAudioTrack } from 'mediabunny';
import { decodeAudio, openAudio } from './decode';
import { SAMPLE_RATE } from './format';
import type { Feed, FeederNews, OpenFiles, ToFeeder } from './messages';
import type { PcmChunk } from './timeline';

/** Decoded sound kept ahead of the playhead. */
const AHEAD = 1.5 * SAMPLE_RATE;
/** Small decoder blocks are sent together, so the audio thread has less to unpack. */
const BATCH = 4800;
/** Wait this long before reading a file again that could not be read. Its disk may come back. */
const RETRY_MS = 1000;

/** Undefined while the file is not open, null when it has no sound. */
type Track = InputAudioTrack | null | undefined;

const tell = (news: FeederNews) => self.postMessage(news);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let stopCurrent = () => {};

self.onmessage = async ({ data: { files, port } }: MessageEvent<OpenFiles>) => {
  stopCurrent();
  const tracks = await Promise.all(files.map((file) => openAudio(file).catch(() => undefined)));
  stopCurrent = serve(files, tracks, port);
  tell({ type: 'open' });
};

function serve(files: Blob[], tracks: Track[], port: MessagePort): () => void {
  let epoch = -1;
  let at: number[] = [];
  /** Frames up to which the sound has been sent since the last jump. */
  let sent: number[] = [];
  let wake = Promise.withResolvers<void>();
  /**
   * One search at a time per file. While the playhead is dragged, a jump comes with every picture,
   * and searches that are outdated would stand in the way of the last one.
   */
  const searches = files.map(() => Promise.resolve());
  /** Files that could not be read the last time. */
  const gone = new Set<number>();

  const send = (index: number, own: number, chunk?: PcmChunk) => {
    const message: Feed = { epoch: own, index, chunk };
    port.postMessage(message, chunk ? [...new Set([chunk.left.buffer, chunk.right.buffer])] : []);
  };

  const pour = async (index: number, own: number) => {
    if (own !== epoch) return;
    if (tracks[index] === undefined) tracks[index] = await openAudio(files[index]!);
    const track = tracks[index];
    if (track) {
      for await (const chunk of batched(decodeAudio(track, at[index]!))) {
        if (own !== epoch) return;
        const end = chunk.start + chunk.left.length;
        // After a read error, some of it comes again. Only what is new says that the file is back.
        if (end <= sent[index]!) continue;
        sent[index] = end;
        gone.delete(index);
        send(index, own, chunk);
        while (own === epoch && end > at[index]! + AHEAD) await wake.promise;
        if (own !== epoch) return;
      }
    }
    if (own === epoch) send(index, own);
  };

  const feed = async (index: number, own: number) => {
    while (own === epoch) {
      const search = searches[index]!.then(() => pour(index, own));
      searches[index] = search.catch(() => {});
      try {
        return await search;
      } catch {
        if (own !== epoch) return;
        // Silent for now, so the others can go on.
        send(index, own);
        if (!gone.has(index)) tell({ type: 'gone', index });
        gone.add(index);
        tracks[index] = undefined;
        await pause(RETRY_MS);
      }
    }
  };

  port.onmessage = ({ data }: MessageEvent<ToFeeder>) => {
    at = data.at;
    if (data.type === 'start') {
      epoch = data.epoch;
      sent = files.map(() => 0);
      files.forEach((_, index) => void feed(index, epoch));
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
