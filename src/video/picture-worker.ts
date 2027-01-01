import {
  ALL_FORMATS,
  BlobSource,
  EncodedPacketSink,
  Input,
  type VideoSample,
  type VideoSampleSink,
} from 'mediabunny';
import { packetBehind } from '../file/packets';
import { openPictures } from '../file/pictures';

/** Page to worker. Times are seconds in the file. */
export type ToPictures =
  | { type: 'load'; file: File; width: number; height: number }
  /** Jump: send the picture of a moment and those that follow. */
  | { type: 'open'; run: number; time: number }
  /** A picture has left the page, so there is room for another one. */
  | { type: 'used'; run: number }
  /** What the page shows is far behind this moment. */
  | { type: 'late'; run: number; time: number };

/** Worker to page. */
export type FromPictures =
  /** `first` is the picture of the moment that was jumped to. */
  | { type: 'picture'; run: number; first: boolean; t: number; image: ImageBitmap }
  /** The next picture cannot be decoded. */
  | { type: 'broken'; run: number };

/** Pictures on their way to the page or waiting there. */
const AHEAD = 3;

const canvas = new OffscreenCanvas(1, 1);
const context = canvas.getContext('2d', { alpha: false })!;
let sinks: Promise<{ pictures: VideoSampleSink; packets: EncodedPacketSink }>;
let pictures: AsyncGenerator<VideoSample, void, unknown> | null = null;
let run = -1;
/** Time to open next. Newer jumps replace older ones that did not start yet. */
let wanted: number | null = null;
let opening = false;
/** Pictures that the page has not used yet, and the time of the last one. */
let waiting = 0;
let last = -Infinity;
let wake = () => {};

const post = (message: FromPictures, transfer: Transferable[] = []) =>
  self.postMessage(message, { transfer });

self.onmessage = ({ data }: MessageEvent<ToPictures>) => {
  if (data.type === 'load') {
    canvas.width = data.width;
    canvas.height = data.height;
    sinks = openSinks(data.file);
  } else if (data.type === 'open') {
    run = data.run;
    waiting = 0;
    void open(data.time);
  } else if (data.run !== run) return;
  else if (data.type === 'late') void skipTo(data.time);
  else {
    waiting--;
    wake();
  }
};

async function openSinks(file: File): Promise<Awaited<typeof sinks>> {
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
  const track = await input.getPrimaryVideoTrack();
  if (!track) throw new Error('The file has no picture.');
  return { pictures: await openPictures(track), packets: new EncodedPacketSink(track) };
}

/** One decoder at a time. A jump that has started shows its picture before the next one starts. */
async function open(time: number): Promise<void> {
  wanted = time;
  if (opening) return;
  opening = true;
  while (wanted !== null) {
    const own = run;
    const from = wanted;
    wanted = null;
    void pictures?.return();
    pictures = null;
    wake();
    try {
      const current = (await sinks).pictures.samples(from);
      pictures = current;
      const { value: first } = await current.next();
      if (first) send(first, own, true);
      if (wanted === null) void pump(current, own);
    } catch {
      post({ type: 'broken', run: own });
    }
  }
  opening = false;
}

async function pump(current: NonNullable<typeof pictures>, own: number): Promise<void> {
  const { packets } = await sinks;
  try {
    for await (const sample of current) {
      while (waiting >= AHEAD && current === pictures) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
      if (current !== pictures) return sample.close();
      send(sample, own, false);
    }
    // In some damaged files the pictures only seem to end.
    if (!(await packetBehind(packets, last))) return;
  } catch {
    // It is told below.
  }
  if (current === pictures) post({ type: 'broken', run: own });
}

/**
 * Starting afresh saves work only at a keyframe that still lies ahead. Files mark some at which
 * a browser cannot start: with those it would fall behind again and again.
 */
async function skipTo(time: number): Promise<void> {
  const own = run;
  const { packets } = await sinks;
  const key = await packets.getKeyPacket(time, { verifyKeyPackets: true }).catch(() => null);
  if (key && key.timestamp > last && own === run && !opening) await open(time);
}

function send(sample: VideoSample, own: number, first: boolean): void {
  sample.draw(context, 0, 0, canvas.width, canvas.height);
  last = sample.timestamp;
  sample.close();
  if (own === run) waiting++;
  const image = canvas.transferToImageBitmap();
  post({ type: 'picture', run: own, first, t: last, image }, [image]);
}
