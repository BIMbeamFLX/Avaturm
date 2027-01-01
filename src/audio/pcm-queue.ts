import type { PcmChunk } from './timeline';

/**
 * Decoded audio of one speaker around the playhead. Positions are frames since the start of the
 * file, so a late start or a hole in the file is silence, never a shift.
 */
export class PcmQueue {
  /** Frames up to here have arrived. */
  until = 0;
  private chunks: PcmChunk[] = [];

  /** Forget everything. The next chunk covers `from`. */
  restart(from: number): void {
    this.chunks = [];
    this.until = from;
  }

  push(chunk: PcmChunk): void {
    this.chunks.push(chunk);
    this.until = Math.max(this.until, chunk.start + chunk.left.length);
  }

  /** No more audio will come. Whatever is missing is silence. */
  finish(): void {
    this.until = Infinity;
  }

  has(end: number): boolean {
    return end <= 0 || end <= this.until;
  }

  /** Fill both outputs with the frames from `start` on and forget what lies before them. */
  read(start: number, left: Float32Array, right: Float32Array): void {
    left.fill(0);
    right.fill(0);
    const end = start + left.length;
    const endOf = (chunk: PcmChunk) => chunk.start + chunk.left.length;
    while (this.chunks[0] && endOf(this.chunks[0]) <= start) this.chunks.shift();
    for (const chunk of this.chunks) {
      if (chunk.start >= end) break;
      const from = Math.max(start, chunk.start);
      const to = Math.min(end, endOf(chunk));
      // After a read error some sound comes twice, and the second time it may have passed already.
      if (to <= from) continue;
      left.set(chunk.left.subarray(from - chunk.start, to - chunk.start), from - start);
      right.set(chunk.right.subarray(from - chunk.start, to - chunk.start), from - start);
    }
  }
}
