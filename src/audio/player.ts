import { BLOCK, SAMPLE_RATE } from './format';
import type { FeederNews, OpenFiles, Status, ToWorklet } from './messages';
import type { ChannelSettings } from './mixer';
import workletUrl from './mixer-worklet.ts?worker&url';
import { SpeakerClock } from './speaker-clock';

/**
 * A jump lands on a multiple of this. The pitch engine works in steps of this length, so from
 * there on a changed voice is the same, sample by sample, as in the export.
 */
const GRID = 2 * BLOCK;

/** Plays all speakers together. Its clock is the sound itself; pictures follow `time`. */
export class Player {
  /** Called about 25 times per second, and at once when the state changes. */
  onstatus: (status: Status) => void = () => {};
  /** The file with this index cannot be read. It is silent until it can be read again. */
  ongone: (index: number) => void = () => {};

  private readonly feeder = new Worker(new URL('./feed-worker.ts', import.meta.url), {
    type: 'module',
  });
  private readonly clock: SpeakerClock;
  private readonly volume: GainNode;
  private readonly port: MessagePort;
  private status: Status = {
    epoch: 0,
    state: 'paused',
    position: 0,
    at: 0,
    peaks: { channels: [], master: 0 },
  };
  private epoch = 0;
  private target = 0;

  private constructor(
    private readonly context: AudioContext,
    node: AudioWorkletNode,
  ) {
    this.clock = new SpeakerClock(context);
    this.volume = new GainNode(context);
    node.connect(this.volume).connect(context.destination);
    this.port = node.port;
    this.port.onmessage = ({ data }: MessageEvent<Status>) => {
      this.status = data;
      if (data.epoch === this.epoch) this.onstatus(data);
    };
  }

  static async create(): Promise<Player> {
    const context = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: 'playback' });
    await context.audioWorklet.addModule(workletUrl);
    const node = new AudioWorkletNode(context, 'studio', {
      numberOfInputs: 0,
      outputChannelCount: [2],
    });
    return new Player(context, node);
  }

  /** Replace all files. Follow with channels() and seek(). */
  async open(files: Blob[]): Promise<void> {
    const { port1, port2 } = new MessageChannel();
    const ready = new Promise<void>((resolve, reject) => {
      this.feeder.onmessage = ({ data }: MessageEvent<FeederNews>) => {
        if (data.type === 'gone') this.ongone(data.index);
        else resolve();
      };
      this.feeder.onerror = (e) => reject(new Error(e.message));
    });
    const job: OpenFiles = { files, port: port1 };
    this.feeder.postMessage(job, [port1]);
    await ready;
    // Hold the time until the next seek: the mixer now starts afresh.
    this.target = this.time;
    this.epoch++;
    this.send({ type: 'open', speakers: files.length, feed: port2 }, [port2]);
  }

  channels(channels: ChannelSettings[]): void {
    this.send({ type: 'channels', channels });
  }

  /** All times in seconds. Every file starts at its offset. */
  seek(time: number, offsets: number[], length: number): void {
    this.target = time;
    this.send({
      type: 'seek',
      epoch: ++this.epoch,
      position: GRID * Math.round((time * SAMPLE_RATE) / GRID),
      offsets: offsets.map((s) => Math.round(s * SAMPLE_RATE)),
      length: Math.round(length * SAMPLE_RATE),
    });
  }

  async play(): Promise<void> {
    // In this order: a Pause that follows while the sound card wakes up must have the last word.
    this.send({ type: 'play', on: true });
    await this.context.resume();
  }

  pause(): void {
    this.send({ type: 'play', on: false });
  }

  setVolume(gain: number): void {
    this.volume.gain.setTargetAtTime(gain, this.context.currentTime, 0.015);
  }

  /** Timeline position in seconds that leaves the loudspeaker right now. */
  get time(): number {
    const { status } = this;
    const heard = this.clock.read();
    if (status.epoch !== this.epoch) return this.target;
    let since = heard - status.at / SAMPLE_RATE;
    if (status.state !== 'playing') since = Math.min(0, since);
    return Math.max(this.target, status.position / SAMPLE_RATE + since);
  }

  private send(message: ToWorklet, transfer: Transferable[] = []): void {
    this.port.postMessage(message, transfer);
  }
}
