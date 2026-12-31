import type { BrowserContext } from '@playwright/test';

/** What each second of the clip shows. Tests compare the track against this. */
export const CLIP = {
  fps: 30,
  width: 640,
  height: 480,
  segments: [
    { name: 'neutral', from: 0, to: 1, jaw: 0, rollDeg: 0, face: true },
    { name: 'jawOpen', from: 1, to: 2, jaw: 1, rollDeg: 0, face: true },
    { name: 'roll', from: 2, to: 3, jaw: 0, rollDeg: 15, face: true },
    { name: 'noFace', from: 3, to: 3.5, jaw: 0, rollDeg: 0, face: false },
  ],
} as const;

export const CLIP_FRAMES = CLIP.fps * 3.5;

/**
 * Draw a face and encode it to WebM in the browser. The repository stays free of footage
 * and of real faces, and the ground truth is known.
 */
export async function makeSyntheticVideo(context: BrowserContext): Promise<Buffer> {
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
  const base64 = await page.evaluate(async (clip) => {
    const url = '/__fixture/mediabunny.js';
    const mb = (await import(url)) as typeof import('mediabunny');
    const canvas = new OffscreenCanvas(clip.width, clip.height);
    const c = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;

    const ellipse = (x: number, y: number, rx: number, ry: number, fill: string | CanvasGradient) => {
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

    const drawFace = (jaw: number, rollDeg: number) => {
      const drop = jaw * 34;
      c.save();
      c.translate(clip.width / 2, clip.height / 2);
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
    };

    const output = new mb.Output({
      format: new mb.WebMOutputFormat(),
      target: new mb.BufferTarget(),
    });
    const source = new mb.CanvasSource(canvas, { codec: 'vp8', quality: new mb.Quality({ bitrate: 4e6 }) });
    output.addVideoTrack(source, { frameRate: clip.fps });
    await output.start();
    const total = clip.fps * clip.segments[clip.segments.length - 1]!.to;
    for (let i = 0; i < total; i++) {
      const t = i / clip.fps;
      const s = clip.segments.find((x) => t >= x.from - 1e-9 && t < x.to - 1e-9)!;
      c.fillStyle = '#8fa3ad';
      c.fillRect(0, 0, clip.width, clip.height);
      if (s.face) drawFace(s.jaw, s.rollDeg);
      await source.add(t, 1 / clip.fps);
    }
    await output.finalize();
    const bytes = new Uint8Array(output.target.buffer!);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(binary);
  }, CLIP);
  await page.close();
  return Buffer.from(base64, 'base64');
}
