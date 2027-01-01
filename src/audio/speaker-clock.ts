const SMOOTHING_SECONDS = 0.5;
/** A larger difference is a real jump, after a suspend or a change of the output device. */
const JUMP_SECONDS = 0.05;
/**
 * Firefox on Linux can lock up for good when it is asked for its latency: bug 2087988 of Mozilla,
 * fixed in version 164. Before that, the usual latency has to do.
 */
const MUST_NOT_ASK =
  navigator.platform.startsWith('Linux') &&
  Number(/Firefox\/(\d+)/.exec(navigator.userAgent)?.[1] ?? Infinity) < 164;
const USUAL_LATENCY = 0.04;

type Context = Pick<AudioContext, 'currentTime' | 'outputLatency' | 'getOutputTimestamp'>;

/**
 * Tells which moment of an audio context the loudspeaker plays right now. What browsers report
 * moves in steps of about 10 ms, so pictures that follow it judder. This clock runs evenly and
 * only drifts towards the reported time.
 */
export class SpeakerClock {
  private offset: number | null = null;
  private last = 0;

  constructor(private readonly context: Context) {}

  /** Seconds on the clock of the context. */
  read(): number {
    const now = performance.now() / 1000;
    const heard = this.measure(now);
    if (heard <= 0) {
      // Nothing has been heard yet.
      this.offset = null;
      return 0;
    }
    const offset = heard - now;
    if (this.offset === null || Math.abs(offset - this.offset) > JUMP_SECONDS) {
      this.offset = offset;
    } else {
      const share = 1 - Math.exp((this.last - now) / SMOOTHING_SECONDS);
      this.offset += (offset - this.offset) * share;
    }
    this.last = now;
    return now + this.offset;
  }

  private measure(now: number): number {
    const { context } = this;
    if (MUST_NOT_ASK) return context.currentTime - USUAL_LATENCY;
    const { contextTime = 0, performanceTime = 0 } = context.getOutputTimestamp();
    if (contextTime === 0) return 0;
    const stamped = contextTime + now - performanceTime / 1000;
    const { currentTime, outputLatency } = context;
    // The stamp is exact in Chromium. Firefox moves both of its times by the latency, which leaves
    // it out. After a suspend the stamp is old and runs ahead.
    return currentTime - stamped > outputLatency / 2 ? stamped : currentTime - outputLatency;
  }
}
