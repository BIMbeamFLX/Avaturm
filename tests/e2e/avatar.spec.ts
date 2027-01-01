import { readFile } from 'node:fs/promises';
import { expect, type Page, test } from '@playwright/test';
import { build } from 'vite';
import type { Avatar } from '../../src/avatar/avatar';
import { BLENDSHAPE_NAMES, type BlendshapeName } from '../../src/track/blendshapes';
import type { Quat } from '../../src/track/pose';
import { editGlb } from '../edit-glb';

/** What is drawn for a face, compared with the face at rest. Places are 0..1 of the picture. */
interface Look {
  /** Middle of everything that has changed, and how many of a thousand points have. */
  x: number;
  y: number;
  changed: number;
  /** Middle of the blue headphones, and of the highest row of the figure. */
  blue: number;
  top: number;
  /** How many of a thousand points around the eyes are blue, and their middle. Head straight. */
  iris: number;
  gaze: number;
}

interface Stage {
  avatar: Avatar;
  canvas: HTMLCanvasElement;
  /** Orders to the graphics card so far. */
  orders: number;
  look(weights: number[], q: Quat): Look;
}

declare global {
  interface Window {
    stage: Stage;
  }
}

/** The class alone, without the page of the app, but under its policy and with its files. */
let code: string;
test.beforeAll(async () => {
  const built = await build({
    configFile: false,
    logLevel: 'error',
    build: { write: false, lib: { entry: 'src/avatar/avatar.ts', formats: ['es'] } },
  });
  const [chunk] = [built].flat().flatMap((result) => ('output' in result ? result.output : []));
  if (chunk?.type !== 'chunk') throw new Error('The avatar was not built.');
  code = chunk.code;
});

async function openStage(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.route('**/__avatar.js', (route) =>
    route.fulfill({ body: code, contentType: 'text/javascript' }),
  );
  await page.goto('/');
  await page.evaluate(async () => {
    const at = '/__avatar.js';
    const module = await import(/* @vite-ignore */ at);
    const { Avatar } = module as typeof import('../../src/avatar/avatar');
    const canvas = document.createElement('canvas');
    Object.assign(canvas.style, { position: 'fixed', inset: '0', width: '300px', height: '300px' });
    document.body.append(canvas);

    const stage = { canvas, orders: 0 } as Stage;
    const draw = WebGL2RenderingContext.prototype.drawElements;
    WebGL2RenderingContext.prototype.drawElements = function (...args) {
      stage.orders++;
      draw.apply(this, args);
    };
    stage.avatar = new Avatar(canvas);

    const copy = new OffscreenCanvas(300, 300).getContext('2d', { willReadFrequently: true })!;
    let now = performance.now();
    /** A picture long after the face has come, so the avatar has arrived there. */
    const picture = (weights: number[], q: Quat) => {
      stage.avatar.drive({ t: now / 1000, w: weights, q, p: [0, 0, -50] });
      now += 5000;
      stage.avatar.draw(now);
      copy.clearRect(0, 0, 300, 300);
      copy.drawImage(canvas, 0, 0, 300, 300);
      return copy.getImageData(0, 0, 300, 300).data;
    };
    stage.look = (weights, q) => {
      const rest = picture(weights.map(() => 0), [0, 0, 0, 1]);
      const shown = picture(weights, q);
      const found = { changed: [0, 0, 0], blue: [0, 0, 0], top: [0, 0, 0], iris: [0, 0, 0] };
      const count = (sum: number[], x: number, y: number) => {
        sum[0]!++;
        sum[1]! += x;
        sum[2]! += y;
      };
      let top = -1;
      for (let i = 0; i < 300 * 300; i++) {
        const [x, y] = [(i % 300) / 300, Math.floor(i / 300) / 300];
        const point = [...shown.subarray(4 * i, 4 * i + 4)];
        const [r, g, b, a] = point as [number, number, number, number];
        const change = Math.max(...point.map((v, k) => Math.abs(v - rest[4 * i + k]!)));
        if (change > 40) count(found.changed, x, y);
        if (a > 200 && b > 1.5 * r && b > g && y < 0.68) count(found.blue, x, y);
        const byEyes = Math.abs(x - 0.5) < 0.17 && y > 0.35 && y < 0.55;
        if (b > 1.3 * r && byEyes) count(found.iris, x, y);
        if (a > 200 && (top < 0 || y === top)) {
          top = y;
          count(found.top, x, y);
        }
      }
      const middle = ([n, x, y]: number[]) => ({ x: x! / n!, y: y! / n! });
      return {
        ...middle(found.changed),
        changed: (1000 * found.changed[0]!) / 300 ** 2,
        blue: middle(found.blue).x,
        top: middle(found.top).x,
        iris: (1000 * found.iris[0]!) / 300 ** 2,
        gaze: middle(found.iris).x,
      };
    };
    window.stage = stage;
  });
  return errors;
}

type Shapes = Partial<Record<BlendshapeName, number>>;

const look = (page: Page, shapes: Shapes, q: Quat = [0, 0, 0, 1]) =>
  page.evaluate(([w, turn]) => window.stage.look(w, turn), [
    BLENDSHAPE_NAMES.map((name) => shapes[name] ?? 0),
    q,
  ] as const);

const turn = (axis: 0 | 1 | 2, degrees: number): Quat => {
  const q: Quat = [0, 0, 0, Math.cos((degrees * Math.PI) / 360)];
  q[axis] = Math.sin((degrees * Math.PI) / 360);
  return q;
};

test('the avatar moves like the face, and on the same side', async ({ page }) => {
  const errors = await openStage(page);
  await page.evaluate(() => window.stage.avatar.load());

  // It looks at us, so its left is on the right of the picture.
  const eyes = { top: 0.3, bottom: 0.55 };
  const left = await look(page, { eyeBlinkLeft: 1 });
  const right = await look(page, { eyeBlinkRight: 1 });
  for (const blink of [left, right]) {
    expect(blink.changed).toBeGreaterThan(1);
    expect(blink.y).toBeGreaterThan(eyes.top);
    expect(blink.y).toBeLessThan(eyes.bottom);
  }
  expect(left.x).toBeGreaterThan(0.53);
  expect(right.x).toBeLessThan(0.47);

  const jaw = await look(page, { jawOpen: 1 });
  expect(jaw.changed).toBeGreaterThan(5);
  expect(jaw.x).toBeCloseTo(0.5, 1);
  expect(jaw.y).toBeGreaterThan(Math.max(left.y, right.y) + 0.05);

  const smile = await look(page, { mouthSmileLeft: 1 });
  expect(smile.x).toBeGreaterThan(0.52);
  expect(smile.y).toBeGreaterThan(left.y);

  // The eyes look to its left. Half way, and with several directions at once, the iris is visible.
  const ahead = await look(page, {});
  const aside = { eyeLookOutLeft: 0.6, eyeLookInRight: 0.6 };
  const above = { ...aside, eyeLookUpLeft: 0.3, eyeLookUpRight: 0.3 };
  for (const gaze of [above, { ...above, eyeLookDownLeft: 0.6, eyeLookDownRight: 0.6 }]) {
    const shown = await look(page, gaze);
    expect(shown.iris).toBeGreaterThan(0.9 * ahead.iris);
    expect(shown.gaze).toBeGreaterThan(ahead.gaze + 0.005);
  }

  // Turned to its left, we see more of the right side of its headphones.
  expect((await look(page, {}, turn(1, 30))).blue).toBeLessThan(0.45);
  expect((await look(page, {}, turn(1, -30))).blue).toBeGreaterThan(0.55);
  // Tilted to its right shoulder, the top of the head goes to the left of the picture.
  expect((await look(page, {}, turn(2, 20))).top).toBeLessThan(0.45);
  expect((await look(page, {}, turn(2, -20))).top).toBeGreaterThan(0.55);
  expect(errors).toEqual([]);
});

test('it is drawn when something changes, at most 80 times per second', async ({ page }) => {
  await openStage(page);
  const orders = await page.evaluate(async () => {
    const { stage } = window;
    await stage.avatar.load();
    const face = (t: number, jaw: number) =>
      stage.avatar.drive({ t, w: Array(51).fill(jaw) as number[], q: [0, 0, 0, 1], p: [0, 0, 0] });
    /** A screen with 240 Hz for a second. */
    const second = (from: number, each: (i: number) => void = () => {}) => {
      const before = stage.orders;
      for (let i = 0; i < 240; i++) {
        each(i);
        stage.avatar.draw(from + (i * 1000) / 240);
      }
      return stage.orders - before;
    };
    face(1, 0.5);
    const start = performance.now() + 1000;
    second(start);
    const one = (() => {
      const before = stage.orders;
      stage.avatar.colour = '#ff0000';
      stage.avatar.draw(start + 1500);
      return stage.orders - before;
    })();
    return {
      one,
      still: second(start + 2000),
      moving: second(start + 4000, (i) => i % 8 === 0 && face(2 + i / 240, (i % 48) / 48)),
    };
  });
  expect(orders.one).toBeGreaterThan(0);
  expect(orders.still).toBe(0);
  expect(orders.moving / orders.one).toBeGreaterThan(40);
  expect(orders.moving / orders.one).toBeLessThanOrEqual(80);
});

test('a file that does not fit is refused, and the avatar stays', async ({ page }) => {
  await openStage(page);
  const good = await readFile('public/models/test-avatar.glb');
  const broken = editGlb(good, (gltf) => {
    for (const { extras } of gltf.meshes!) {
      const names = (extras?.targetNames ?? []) as string[];
      if (names.includes('jawOpen')) names[names.indexOf('jawOpen')] = 'JawOpen';
    }
  });
  // The skin has both bones, but all points of the face are tied to the first one, the body.
  const ties = new Uint8Array(new Float32Array(4 * 5000).map((_, i) => (i % 4 ? 0 : 1)).buffer);
  const loose = editGlb(
    good,
    (gltf, at) => {
      const { accessors, bufferViews } = gltf as unknown as Record<string, { count: number }[]>;
      const add = (list: object[], what: object) => list.push(what) - 1;
      const view = add(bufferViews!, { buffer: 0, byteOffset: at, byteLength: ties.length });
      for (const node of gltf.nodes!) {
        const { extras, primitives } = gltf.meshes![node.mesh ?? -1] ?? {};
        if (!extras) continue;
        const { attributes } = primitives![0] as unknown as { attributes: Record<string, number> };
        const all = { count: accessors![attributes.POSITION!]!.count, type: 'VEC4' };
        // Without data, every number is 0.
        attributes.JOINTS_0 = add(accessors!, { ...all, componentType: 5121 });
        attributes.WEIGHTS_0 = add(accessors!, { ...all, componentType: 5126, bufferView: view });
        node.skin = 0;
      }
      gltf.buffers = [{ byteLength: at + ties.length } as object];
    },
    ties,
  );
  for (const [name, file] of Object.entries({ broken, loose })) {
    await page.route(`**/${name}.glb`, (route) => route.fulfill({ body: Buffer.from(file) }));
  }
  const messages = await page.evaluate(async () => {
    const { avatar } = window.stage;
    await avatar.load();
    const message = (source: string) => avatar.load(source).then(() => '', (e: Error) => e.message);
    return [
      await message('/broken.glb'),
      await message('/index.html'),
      await message('/loose.glb'),
    ];
  });
  expect(messages).toEqual([
    'The shape jawOpen (the file has JawOpen) is missing.',
    'It is not a GLB file.',
    'No mesh with shapes follows the bone Head.',
  ]);
  expect((await look(page, { jawOpen: 1 })).changed).toBeGreaterThan(5);
});

test('the textures inside a file are shown', async ({ page }) => {
  const errors = await openStage(page);
  // One blue point as PNG, on the skin.
  const blue = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC',
    'base64',
  );
  const textured = editGlb(
    await readFile('public/models/test-avatar.glb'),
    (gltf, at) => {
      const { bufferViews: views, materials } = gltf as {
        bufferViews: object[];
        materials: { pbrMetallicRoughness: object }[];
      };
      Object.assign(gltf, {
        images: [{ bufferView: views.length, mimeType: 'image/png' }],
        textures: [{ source: 0 }],
      });
      views.push({ buffer: 0, byteOffset: at, byteLength: blue.length });
      Object.assign(materials[0]!.pbrMetallicRoughness, { baseColorTexture: { index: 0 } });
      gltf.buffers = [{ byteLength: at + blue.length } as object];
    },
    blue,
  );
  await page.route('**/textured.glb', (route) => route.fulfill({ body: Buffer.from(textured) }));
  const middle = await page.evaluate(async () => {
    const { avatar, canvas } = window.stage;
    await avatar.load('/textured.glb');
    avatar.draw(performance.now() + 5000);
    const copy = new OffscreenCanvas(300, 300).getContext('2d')!;
    copy.drawImage(canvas, 0, 0, 300, 300);
    // The forehead.
    return [...copy.getImageData(150, 85, 1, 1).data];
  });
  expect(middle[2]).toBeGreaterThan(100);
  expect(middle[0]).toBeLessThan(middle[2]! / 2);
  expect(errors).toEqual([]);
});

test('lights and sliders of the file do not count', async ({ page }) => {
  const errors = await openStage(page);
  // A lamp that would make everything white, and a shape of no interest that is up.
  const lit = editGlb(await readFile('public/models/test-avatar.glb'), (gltf) => {
    const lights = { KHR_lights_punctual: { lights: [{ type: 'directional', intensity: 1000 }] } };
    Object.assign(gltf, { extensionsUsed: ['KHR_lights_punctual'], extensions: lights });
    const lamp = { extensions: { KHR_lights_punctual: { light: 0 } } };
    gltf.scenes![0]!.nodes!.push(gltf.nodes!.push(lamp as object) - 1);
    for (const mesh of gltf.meshes!) {
      const names = (mesh.extras?.targetNames ?? []) as string[];
      const jaw = names.indexOf('jawOpen');
      if (jaw < 0) continue;
      const { targets } = mesh.primitives[0]!;
      targets!.push(targets![jaw]!);
      Object.assign(mesh, { weights: [...names.map(() => 0), 1] });
      names.push('tongueOut');
    }
  });
  await page.route('**/lit.glb', (route) => route.fulfill({ body: Buffer.from(lit) }));
  const different = await page.evaluate(async () => {
    const { avatar, canvas } = window.stage;
    const copy = new OffscreenCanvas(300, 300).getContext('2d')!;
    let now = performance.now();
    const picture = async (source?: string) => {
      await avatar.load(source);
      avatar.draw((now += 5000));
      copy.clearRect(0, 0, 300, 300);
      copy.drawImage(canvas, 0, 0, 300, 300);
      return copy.getImageData(0, 0, 300, 300).data;
    };
    const [plain, other] = [await picture(), await picture('/lit.glb')];
    return plain.filter((v, i) => Math.abs(v - other[i]!) > 10).length;
  });
  expect(different).toBe(0);
  expect(errors).toEqual([]);
});

test('it stays sharp when its window moves to a finer screen', async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Playwright can change the screen only here.');
  await openStage(page);
  const width = () =>
    page.evaluate(() => {
      const { avatar, canvas } = window.stage;
      avatar.draw(performance.now() + 1000);
      return canvas.width;
    });
  await page.evaluate(() => window.stage.avatar.load());
  expect(await width()).toBe(300);
  const { width: w, height } = page.viewportSize()!;
  const finer = { width: w, height, deviceScaleFactor: 2, mobile: false };
  await (await context.newCDPSession(page)).send('Emulation.setDeviceMetricsOverride', finer);
  await expect.poll(width).toBe(600);
});

test('it comes back when the graphics card was gone for a while', async ({ page }) => {
  await openStage(page);
  await page.evaluate(async () => {
    const { avatar, canvas } = window.stage;
    await avatar.load();
    avatar.draw(performance.now() + 1000);
    const card = canvas.getContext('webgl2')!.getExtension('WEBGL_lose_context')!;
    for (const [work, sign] of [
      [() => card.loseContext(), 'webglcontextlost'],
      [() => card.restoreContext(), 'webglcontextrestored'],
    ] as const) {
      const done = new Promise((resolve) => canvas.addEventListener(sign, resolve, { once: true }));
      work();
      await done;
      // The browser takes the order to restore only after everybody has heard of the loss.
      await new Promise((resolve) => setTimeout(resolve));
    }
  });
  expect((await look(page, { jawOpen: 1 })).changed).toBeGreaterThan(5);
});

test('a closed avatar leaves a canvas that can be used again', async ({ page }) => {
  const errors = await openStage(page);
  await page.evaluate(async () => {
    const { stage } = window;
    await stage.avatar.load();
    stage.avatar.close();
    const Again = stage.avatar.constructor as new (canvas: HTMLCanvasElement) => Avatar;
    stage.avatar = new Again(stage.canvas);
    await stage.avatar.load();
  });
  expect((await look(page, { jawOpen: 1 })).changed).toBeGreaterThan(5);
  expect(errors).toEqual([]);
});
