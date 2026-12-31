interface Chunk {
  start: number;
  left: Float32Array;
  right: Float32Array;
}

/**
 * Decoded audio of one speaker around the playhead. Positions are frames since the start of the
 * file, so a late start or a hole in the file is silence, never a shift.
 */
export class PcmQueue {
  private chunks: Chunk[] = [];
  private until = 0;
  private finished = false;

  /** Frames up to here have arrived. */
  get bufferedUntil(): number {
    return this.finished ? Infinity : this.until;
  }

  /** Forget everything. The next chunk covers `from`. */
  restart(from: number): void {
    this.chunks = [];
    this.until = from;
    this.finished = false;
  }

  push(start: number, left: Float32Array, right: Float32Array): void {
    this.chunks.push({ start, left, right });
    this.until = Math.max(this.until, start + left.length);
  }

  /** No more audio will come. Whatever is missing is silence. */
  finish(): void {
    this.finished = true;
  }

  has(end: number): boolean {
    return end <= 0 || end <= this.bufferedUntil;
  }

  /** Fill both outputs with the frames from `start` on and forget what lies before them. */
  read(start: number, left: Float32Array, right: Float32Array): void {
    left.fill(0);
    right.fill(0);
    const end = start + left.length;
    let passed = 0;
    for (const chunk of this.chunks) {
      const chunkEnd = chunk.start + chunk.left.length;
      if (chunkEnd <= start) {
        passed++;
        continue;
      }
      if (chunk.start >= end) break;
      const from = Math.max(start, chunk.start);
      const to = Math.min(end, chunkEnd);
      left.set(chunk.left.subarray(from - chunk.start, to - chunk.start), from - start);
      right.set(chunk.right.subarray(from - chunk.start, to - chunk.start), from - start);
    }
    if (passed > 0) this.chunks.splice(0, passed);
  }
}
