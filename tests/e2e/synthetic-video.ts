import type { BrowserContext } from '@playwright/test';

/** What each second of the clip shows. Tests compare the track against this. */
export const CLIP = {
  fps: 30,
  width: 640,
  height: 480,
  segments: [
    { name: 'neutral', from: 0, to: 1, jaw: 0, rollDeg: 0, x: 0, face: true },
    { name: 'jawOpen', from: 1, to: 2, jaw: 1, rollDeg: 0, x: 0, face: true },
    { name: 'roll', from: 2, to: 3, jaw: 0, rollDeg: 15, x: 130, face: true },
    { name: 'noFace', from: 3, to: 3.5, jaw: 0, rollDeg: 0, x: 0, face: false },
  ],
} as const;

export const CLIP_SECONDS = 3.5;
export const CLIP_FRAMES = CLIP.fps * CLIP_SECONDS;

/** Somebody hums twice. In the pause between, a WebM has lost some of its sound. */
export const SOUND = {
  rate: 48_000,
  hums: [[0.5, 1.1] as const, [2, 2.6] as const],
  lost: [1.3, 1.8] as const,
};

/** The recorded 16-bit samples. The browser gets this function too, so it stands on its own. */
export function humAt(frame: number, hertz: number, sound: typeof SOUND): number {
  const t = frame / sound.rate;
  if (!sound.hums.some(([from, to]) => t >= from && t < to)) return 0;
  let sum = 0;
  for (let k = 1; k <= 12; k++) sum += Math.sin(2 * Math.PI * hertz * k * t) / k;
  return Math.round(5000 * sum);
}

/**
 * Draw a face into the middle of a picture of this size, `x` beside it. The browser gets this
 * function too, so it stands on its own.
 */
export function drawFace(
  c: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  size: { width: number; height: number },
  jaw: number,
  rollDeg: number,
  x: number,
): void {
  const ellipse = (
    x: number,
    y: number,
    rx: number,
    ry: number,
    fill: string | CanvasGradient,
  ) => {
    c.beginPath();
    c.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
    c.fillStyle = fill;
    c.fill();
  };
  const line = (points: number[], width: number, stroke: string) => {
    c.beginPath();
    c.moveTo(points[0]!, points[1]!);
    c.quadraticCurveTo(points[2]!, points[3]!, points[4]!, points[5]!);
    c.lineWidth = width;
    c.lineCap = 'round';
    c.strokeStyle = stroke;
    c.stroke();
  };

  const drop = jaw * 34;
  c.save();
  c.translate(size.width / 2 + x, size.height / 2);
  c.rotate((-rollDeg * Math.PI) / 180);
  ellipse(0, 250, 190, 110, '#3b5573');
  c.fillStyle = '#c08a68';
  c.fillRect(-42, 90, 84, 90);
  ellipse(0, -28, 122, 150, '#3a2618');
  const skin = c.createRadialGradient(-20, -40, 20, 0, 0, 170);
  skin.addColorStop(0, '#f0c3a0');
  skin.addColorStop(0.7, '#dba27c');
  skin.addColorStop(1, '#a86f4e');
  ellipse(-104, 0, 14, 28, '#c98f6b');
  ellipse(104, 0, 14, 28, '#c98f6b');
  ellipse(0, drop / 2, 102, 136 + drop / 2, skin);
  ellipse(0, -112, 100, 42, '#3a2618');
  for (const s of [-1, 1]) {
    ellipse(s * 42, -22, 25, 15, '#b67c5b');
    ellipse(s * 42, -20, 21, 10, '#fbfbfb');
    ellipse(s * 42, -20, 9, 9, '#4a3423');
    ellipse(s * 42, -20, 4.5, 4.5, '#0c0806');
    ellipse(s * 42 + 3, -23, 2, 2, '#ffffff');
    line([s * 21, -22, s * 42, -36, s * 64, -21], 3, '#38241a');
    line([s * 20, -48, s * 42, -60, s * 68, -46], 8, '#3a2618');
  }
  line([-8, -10, -16, 22, -15, 32], 3, '#b97f5d');
  ellipse(0, 28, 17, 11, '#e3ab86');
  ellipse(-9, 35, 5, 3, '#6e4230');
  ellipse(9, 35, 5, 3, '#6e4230');
  if (jaw > 0) {
    ellipse(0, 74 + drop / 2, 34, 12 + drop / 2, '#b4574f');
    ellipse(0, 74 + drop / 2, 27, 5 + drop / 2, '#3a0f10');
  } else {
    ellipse(0, 74, 34, 10, '#b4574f');
    line([-33, 74, 0, 77, 33, 74], 2.5, '#6d2b28');
  }
  c.restore();
}

export interface Recording {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

/**
 * Draw a face, hum, and encode both in the browser. The repository stays free of footage and of
 * real faces, and the ground truth is known. Matroska keeps the sound as it is, WebM uses Opus.
 */
export async function makeRecording(
  context: BrowserContext,
  name: string,
  hertz = 140,
  transparent = false,
): Promise<Recording> {
  const container = name.endsWith('.mkv') ? 'mkv' : 'webm';
  const page = await context.newPage();
  await page.route('**/__fixture/**', (route) =>
    route.request().url().endsWith('.js')
      ? route.fulfill({
          path: 'node_modules/mediabunny/dist/bundles/mediabunny.min.mjs',
          contentType: 'text/javascript',
        })
      : route.fulfill({ body: '<!doctype html><title>fixture</title>', contentType: 'text/html' }),
  );
  await page.goto('/__fixture/');
  const base64 = await page.evaluate(
    async ({ clip, container, hertz, sound, hum, face, transparent }) => {
      const url = '/__fixture/mediabunny.js';
      const mb = (await import(url)) as typeof import('mediabunny');
      const canvas = new OffscreenCanvas(clip.width, clip.height);
      const c = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
      const draw = new Function(`return ${face}`)() as typeof drawFace;

      const output = new mb.Output({
        format: container === 'mkv' ? new mb.MkvOutputFormat() : new mb.WebMOutputFormat(),
        target: new mb.BufferTarget(),
      });
      const source = new mb.CanvasSource(canvas, {
        codec: 'vp8',
        alpha: transparent ? 'keep' : 'discard',
        quality: new mb.Quality({ bitrate: 4e6 }),
      });
      output.addVideoTrack(source, { frameRate: clip.fps });
      const microphone =
        container === 'mkv'
          ? new mb.AudioSampleSource({ codec: 'pcm-s16' })
          : new mb.EncodedAudioPacketSource('opus');
      output.addAudioTrack(microphone);
      await output.start();

      const seconds = clip.segments[clip.segments.length - 1]!.to;
      const humAt = new Function(`return ${hum}`)() as (
        n: number,
        hz: number,
        s: typeof sound,
      ) => number;
      const samples = new mb.AudioSample({
        data: Int16Array.from({ length: seconds * sound.rate }, (_, n) => humAt(n, hertz, sound)),
        format: 's16',
        numberOfChannels: 1,
        sampleRate: sound.rate,
        timestamp: 0,
      });
      if (microphone instanceof mb.AudioSampleSource) await microphone.add(samples);
      else {
        const packets: [EncodedAudioChunk, EncodedAudioChunkMetadata | undefined][] = [];
        const encoder = new AudioEncoder({
          output: (chunk, meta) => packets.push([chunk, meta]),
          error: (e) => console.error(e),
        });
        encoder.configure({ codec: 'opus', sampleRate: sound.rate, numberOfChannels: 1 });
        const data = samples.toAudioData();
        encoder.encode(data);
        data.close();
        await encoder.flush();
        for (const [chunk, meta] of packets) {
          const t = chunk.timestamp / 1e6;
          if (t > sound.lost[0] && t < sound.lost[1]) continue;
          await microphone.add(mb.EncodedPacket.fromEncodedChunk(chunk), meta);
        }
      }
      samples.close();
      const total = clip.fps * seconds;
      for (let i = 0; i < total; i++) {
        const t = i / clip.fps;
        const s = clip.segments.find((x) => t >= x.from - 1e-9 && t < x.to - 1e-9)!;
        c.clearRect(0, 0, clip.width, clip.height);
        c.fillStyle = '#8fa3ad';
        if (!transparent) c.fillRect(0, 0, clip.width, clip.height);
        if (s.face) draw(c, clip, s.jaw, s.rollDeg, s.x);
        await source.add(t, 1 / clip.fps);
      }
      await output.finalize();
      const bytes = new Uint8Array(output.target.buffer!);
      let binary = '';
      for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      return btoa(binary);
    },
    {
      clip: CLIP,
      container,
      hertz,
      sound: SOUND,
      hum: humAt.toString(),
      face: drawFace.toString(),
      transparent,
    },
  );
  await page.close();
  const mimeType = container === 'mkv' ? 'video/x-matroska' : 'video/webm';
  return { name, mimeType, buffer: Buffer.from(base64, 'base64') };
}
