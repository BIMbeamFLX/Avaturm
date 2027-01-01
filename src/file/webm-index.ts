/** The names of some parts of a WebM or MKV file. */
const HEAD = 0x1a45dfa3;
const SEGMENT = 0x18538067;
const TRACKS = 0x1654ae6b;
const TRACK = 0xae;
const TRACK_NUMBER = 0xd7;
const CLUSTER = 0x1f43b675;
const CLUSTER_TIME = 0xe7;
const INDEX = 0x1c53bb6b;
/**
 * The scan looks inside these. All others are passed over, also a second recording that somebody
 * has put behind the first one: nobody reads it.
 */
const OPENED = [TRACKS, TRACK, CLUSTER];

/** Bytes that are read at once. */
const CHUNK = 2 ** 22;
/** More than the head of a part and a number behind it. */
const LOOK_AHEAD = 32;

const INDEX_HEAD_BYTES = 8;
const ENTRY_BYTES = 27;

interface Part {
  name: number;
  /** Where its content starts. */
  start: number;
  /** Bytes of content. Infinity when the recorder did not know. */
  size: number;
}

/**
 * Browsers record WebM as a stream: without an index and without any sizes. Whoever looks for a
 * moment in it has to read everything before that, a gigabyte for an hour. So it is read once, and
 * gets an index where one belongs. The recording itself is not copied.
 *
 * Returns other files as they are.
 */
export async function withIndex(file: File): Promise<File> {
  const scan = new Scan(file);
  const head = await scan.partAt(0);
  if (head?.name !== HEAD) return file;
  const segment = await scan.partAt(head.start + head.size);
  // Whoever writes an index goes back and fills in this size, too.
  if (segment?.name !== SEGMENT || segment.size !== Infinity) return file;

  const clusters: { at: number; time: number }[] = [];
  let track = 1;
  let at = segment.start;
  for (let part = await scan.partAt(at); part; part = await scan.partAt(at)) {
    const { name, start, size } = part;
    // One behind the recording does not count: nobody finds it there.
    if (name === INDEX && clusters.length === 0) return file;
    if (name === TRACK_NUMBER) track = scan.number(part);
    if (name === CLUSTER) clusters.push({ at, time: 0 });
    const cluster = clusters.at(-1);
    if (name === CLUSTER_TIME && cluster) cluster.time = scan.number(part);
    at = OPENED.includes(name) ? start : start + size;
  }
  const first = clusters[0];
  if (!first) return file;

  const index = new DataView(new ArrayBuffer(INDEX_HEAD_BYTES + ENTRY_BYTES * clusters.length));
  index.setUint32(0, INDEX);
  index.setUint32(4, 2 ** 28 + ENTRY_BYTES * clusters.length);
  clusters.forEach(({ at, time }, i) => {
    const entry = INDEX_HEAD_BYTES + ENTRY_BYTES * i;
    const put = (offset: number, ...bytes: number[]) =>
      bytes.forEach((byte, k) => index.setUint8(entry + offset + k, byte));
    // A time, then a place: the track and a position. The two large numbers have 8 bytes each.
    put(0, 0xbb, 0x99, 0xb3, 0x88);
    index.setBigUint64(entry + 4, BigInt(time));
    put(12, 0xb7, 0x8d, 0xf7, 0x81, track, 0xf1, 0x88);
    index.setBigUint64(entry + 19, BigInt(at - segment.start + index.byteLength));
  });
  const { name, type, lastModified } = file;
  return new File([file.slice(0, first.at), index, file.slice(first.at)], name, {
    type,
    lastModified,
  });
}

/** Goes through a file from front to back. */
class Scan {
  private chunk = new DataView(new ArrayBuffer(0));
  private from = 0;

  constructor(private readonly file: Blob) {}

  /** The part at a position, or null where the file ends or is damaged. */
  async partAt(position: number): Promise<Part | null> {
    const end = this.from + this.chunk.byteLength;
    if (position + LOOK_AHEAD > end && end < this.file.size) {
      this.chunk = new DataView(await this.file.slice(position, position + CHUNK).arrayBuffer());
      this.from = position;
    }
    const at = position - this.from;
    if (!(at + LOOK_AHEAD <= this.chunk.byteLength)) return null;
    // A name is followed by a size. The zero bits in front of each tell how many bytes it has.
    const bytes = (i: number) => Math.clz32(this.chunk.getUint8(i)) - 23;
    const nameBytes = bytes(at);
    const sizeBytes = bytes(at + nameBytes);
    if (nameBytes > 4 || sizeBytes > 8) return null;
    const size = this.read(at + nameBytes, sizeBytes, 0xff >> sizeBytes);
    return {
      name: this.read(at, nameBytes),
      start: position + nameBytes + sizeBytes,
      size: size === 2 ** (7 * sizeBytes) - 1 ? Infinity : size,
    };
  }

  /** The number that is the content of the part found last. */
  number({ start, size }: Part): number {
    return this.read(start - this.from, Math.min(8, size));
  }

  /** `mask` holds the bits of the first byte that count. */
  private read(at: number, bytes: number, mask = 0xff): number {
    let value = this.chunk.getUint8(at) & mask;
    for (let i = 1; i < bytes; i++) value = 256 * value + this.chunk.getUint8(at + i);
    return value;
  }
}
