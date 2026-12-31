/** Primes, about 30 to 62 ms at 48 kHz, so the echoes never line up. */
const LINES = [1447, 1637, 1811, 2017, 2243, 2473, 2707, 2999];
/** All-pass delays that smear the input before it enters the lines. */
const DIFFUSERS = [229, 173, 613, 449];
const DIFFUSION = 0.65;
/** Far below hearing, far above the denormal numbers that would slow silence down. */
const NO_DENORMALS = 1e-15;

/** Time in which the echo falls by 60 dB. */
const secondsOf = (amount: number) => 0.35 + 4 * amount * amount;
/** Longer rooms store more energy; this keeps the balance between voice and room. */
const wetOf = (amount: number) => (0.62 * amount ** 0.8) / Math.sqrt(secondsOf(amount) + 0.6);

/** Reverb: eight delay lines feeding back into each other. Mono in, stereo out. */
export class Room {
  private readonly scale: number;
  private readonly lines: Float32Array[];
  private readonly diffusers: Float32Array[];
  private readonly preDelay: Float32Array;
  private readonly lineAt = new Uint32Array(LINES.length);
  private readonly diffuserAt = new Uint32Array(DIFFUSERS.length);
  private readonly damped = new Float64Array(LINES.length);
  private readonly feedback = new Float64Array(LINES.length);
  private readonly read = new Float64Array(LINES.length);
  private preAt = 0;
  private tunedTo = -1;

  constructor(private readonly sampleRate: number) {
    this.scale = sampleRate / 48000;
    const buffer = (n: number) => new Float32Array(Math.round(n * this.scale));
    this.lines = LINES.map(buffer);
    this.diffusers = DIFFUSERS.map(buffer);
    this.preDelay = buffer(960);
  }

  reset(): void {
    for (const b of [...this.lines, ...this.diffusers, this.preDelay]) b.fill(0);
    this.damped.fill(0);
  }

  /** Copies the mono input to both sides and adds the room, while its amount (0..1) moves. */
  process(
    input: Float32Array,
    left: Float32Array,
    right: Float32Array,
    from: number,
    to: number,
  ): void {
    if (from <= 0 && to <= 0) {
      left.set(input);
      right.set(input);
      return;
    }
    // What was left in the room when it was switched off must not sound now.
    if (from <= 0) this.reset();
    const { lines, diffusers, preDelay, lineAt, diffuserAt, damped, feedback, read } = this;
    if (to !== this.tunedTo) {
      this.tunedTo = to;
      for (let i = 0; i < lines.length; i++) {
        feedback[i] = 10 ** ((-3 * lines[i]!.length) / (secondsOf(to) * this.sampleRate));
      }
    }
    const damping = 0.35 + 0.2 * to;
    let wet = wetOf(from);
    const wetStep = (wetOf(to) - wet) / input.length;
    for (let n = 0; n < input.length; n++) {
      const x = input[n]!;
      let v = preDelay[this.preAt]! + NO_DENORMALS;
      preDelay[this.preAt] = x;
      this.preAt = (this.preAt + 1) % preDelay.length;
      for (let d = 0; d < diffusers.length; d++) {
        const buffer = diffusers[d]!;
        const at = diffuserAt[d]!;
        const late = buffer[at]!;
        const into = v - DIFFUSION * late;
        buffer[at] = into;
        diffuserAt[d] = (at + 1) % buffer.length;
        v = late + DIFFUSION * into;
      }

      let sum = 0;
      for (let i = 0; i < lines.length; i++) {
        const out = lines[i]![lineAt[i]!]!;
        damped[i] = out + damping * (damped[i]! - out);
        read[i] = damped[i]! * feedback[i]!;
        sum += read[i]!;
      }
      // Householder matrix: mixes all lines and keeps their total energy.
      const shared = (2 / lines.length) * sum;
      let l = 0;
      let r = 0;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        const out = read[i]!;
        const sign = i & 2 ? -1 : 1;
        if (i & 1) r += sign * out;
        else l += sign * out;
        line[lineAt[i]!] = v + out - shared;
        lineAt[i] = (lineAt[i]! + 1) % line.length;
      }
      left[n] = x + wet * l;
      right[n] = x + wet * r;
      wet += wetStep;
    }
  }
}
