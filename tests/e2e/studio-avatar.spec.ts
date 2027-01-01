import { readFile } from 'node:fs/promises';
import { expect, type Page, test } from '@playwright/test';
import { editGlb } from '../edit-glb';
import { openStudio, waitUntilTracked } from './studio';
import { CLIP_SECONDS, makeRecording } from './synthetic-video';

interface Drawn {
  /** Where the playhead was, in seconds. */
  time: number;
  /** The picture of the avatar, 100 × 100 points. */
  data: Uint8ClampedArray;
}

declare global {
  interface Window {
    drawn: Drawn[];
  }
}

/** From now on, keep every picture that the first avatar gets, and when. */
async function watchAvatar(page: Page): Promise<void> {
  await page.evaluate((seconds) => {
    const canvas = document.querySelector<HTMLCanvasElement>('.puppet')!;
    const [head, score] = ['playhead', 'score'].map((id) => document.getElementById(id)!);
    const copy = new OffscreenCanvas(100, 100).getContext('2d', { willReadFrequently: true })!;
    window.drawn = [];
    // This comes after the app in every frame, when the avatar can still be read.
    const look = () => {
      requestAnimationFrame(look);
      copy.clearRect(0, 0, 100, 100);
      copy.drawImage(canvas, 0, 0, 100, 100);
      const { data } = copy.getImageData(0, 0, 100, 100);
      if (data[4 * 5050 + 3] === 0) return;
      const x = new DOMMatrix(getComputedStyle(head!).transform).e + 12;
      window.drawn.push({ time: ((x - 14) / (score!.clientWidth - 28)) * seconds, data });
    };
    requestAnimationFrame(look);
  }, CLIP_SECONDS);
}

/** How many of a hundred points differ between two pictures of the avatar. The last one is -1. */
const change = (page: Page, from: number, to = -1) =>
  page.evaluate(
    ([from, to]) => {
      const [a, b] = [window.drawn.at(from)!.data, window.drawn.at(to)!.data];
      let count = 0;
      for (let i = 0; i < a.length; i += 4) {
        if ([0, 1, 2, 3].some((k) => Math.abs(a[i + k]! - b[i + k]!) > 40)) count++;
      }
      return (100 * count) / 10_000;
    },
    [from, to] as const,
  );

/** The middle of the highest row of the avatar, 0..1 of the picture. */
const top = (page: Page) =>
  page.evaluate(() => {
    const { data } = window.drawn.at(-1)!;
    const first = data.findIndex((v, i) => i % 4 === 3 && v > 200);
    const row = data.subarray(400 * Math.floor(first / 400));
    const xs = Array.from({ length: 100 }, (_, x) => x).filter((x) => row[4 * x + 3]! > 200);
    return xs.reduce((sum, x) => sum + x, 0) / xs.length / 100;
  });

/** Jump, and wait for the picture of this moment. Behind Pause, a few others still come. */
async function lookAt(page: Page, time: number): Promise<void> {
  const score = page.locator('#score');
  const { width } = (await score.boundingBox())!;
  await score.click({ position: { x: 14 + (width - 28) * (time / CLIP_SECONDS), y: 10 } });
  await expect.poll(() => page.evaluate(() => window.drawn.at(-1)?.time)).toBeCloseTo(time, 1);
}

/** A point of the video in the first tile. The face is drawn in its middle, later right of it. */
const videoAt = (page: Page, x: number, y: number) =>
  page
    .locator('#seats .frame canvas:not(.outline)')
    .first()
    .evaluate(
      (canvas: HTMLCanvasElement, [x, y]) => {
        const { data } = canvas.getContext('2d')!.getImageData(x, y, 1, 1);
        return [...data];
      },
      [x, y] as const,
    );

const glb = (buffer: Uint8Array) => ({
  name: 'robot.glb',
  mimeType: 'model/gltf-binary',
  buffer: Buffer.from(buffer),
});

test('the avatar does what the recording does, when it is heard', async ({
  page,
  context,
}, info) => {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  await openStudio(page, [await makeRecording(context, 'anna.webm')]);
  await waitUntilTracked(page);
  await page.keyboard.press('a');
  const seat = page.locator('#seats .seat');
  await expect(seat).toHaveAttribute('data-shows', 'avatar');
  await expect(page.locator('.puppet')).toBeVisible();
  await expect(page.locator('#seats .frame')).toBeHidden();
  await expect(page.locator('#lines')).toBeHidden();
  await watchAvatar(page);

  // The mouth is open from 1 s to 2 s.
  await lookAt(page, 1.6);
  await lookAt(page, 0.5);
  const mouth = await change(page, -2);
  expect(mouth).toBeGreaterThan(0.5);
  const start = await page.evaluate(() => window.drawn.length - 1);
  await page.keyboard.press(' ');
  await expect
    .poll(() => page.evaluate(() => window.drawn.at(-1)!.time), { timeout: 20_000 })
    .toBeGreaterThan(1.7);
  await page.keyboard.press(' ');
  const count = await page.evaluate(() => window.drawn.length);
  let opened = start + 1;
  while (opened < count && (await change(page, start, opened)) < mouth / 2) opened++;
  // It opens between these two pictures. On a busy computer they are far apart.
  const [shut, open] = await page.evaluate(
    (i) => [i - 1, i].map((n) => window.drawn[n]?.time),
    opened,
  );
  info.annotations.push({ type: 'mouth opens at', description: `${open?.toFixed(3)} s` });
  expect(open).toBeGreaterThan(0.9);
  expect(shut).toBeLessThan(1.12);

  // The same moment always gives the same picture.
  await lookAt(page, 1.6);
  const first = await page.evaluate(() => window.drawn.length - 1);
  await lookAt(page, 0.3);
  await lookAt(page, 1.6);
  expect(await change(page, first)).toBe(0);

  // From 2 s to 3 s the head is tilted to the left of the picture, then nobody is there.
  await lookAt(page, 2.6);
  expect(await top(page)).toBeLessThan(0.47);
  await lookAt(page, 3.45);
  expect(await top(page)).toBeCloseTo(0.5, 1);
  expect(await top(page)).toBeGreaterThan(0.48);
  await expect(seat.locator('[data-note="noface"]')).toBeVisible();
  expect(problems).toEqual([]);
});

test('the video goes on until the avatar is there, and the avatar until the video is back', async ({
  page,
  context,
}) => {
  const there = Promise.withResolvers<void>();
  await page.route('**/test-avatar.glb', async (route) => {
    await there.promise;
    await route.continue();
  });
  await openStudio(page, [await makeRecording(context, 'anna.webm')]);
  // The left cheek in the picture until 2 s, and background from then on.
  const isSkin = async () => {
    const [r, , b] = await videoAt(page, 240, 260);
    return r! > b! + 20;
  };
  const score = page.locator('#score');
  const { width } = (await score.boundingBox())!;
  const jump = (time: number) =>
    score.click({ position: { x: 14 + (width - 28) * (time / CLIP_SECONDS), y: 10 } });
  const show = (name: string) =>
    page.locator('#views').getByRole('button', { name, exact: true });
  const seat = page.locator('#seats .seat');
  await jump(2.6);
  await expect.poll(isSkin).toBe(false);
  await jump(1.5);
  await expect.poll(isSkin).toBe(true);

  await page.keyboard.press(' ');
  await show('Avatar').click();
  await expect(show('Avatar')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(isSkin).toBe(false);
  await expect(seat).toHaveAttribute('data-shows', 'video');
  await page.keyboard.press(' ');
  there.resolve();
  await expect(seat).toHaveAttribute('data-shows', 'avatar');

  // When the video is seen again, it has the picture of this moment already.
  await jump(0.5);
  const atSwitch = page.evaluate(() => {
    const seat = document.querySelector('#seats .seat')!;
    const canvas = seat.querySelector<HTMLCanvasElement>('.frame canvas:not(.outline)')!;
    const { promise, resolve } = Promise.withResolvers<number[]>();
    new MutationObserver(() => {
      resolve([...canvas.getContext('2d')!.getImageData(240, 260, 1, 1).data]);
    }).observe(seat, { attributeFilter: ['data-shows'] });
    return promise;
  });
  await show('Video').click();
  const [r, , b] = await atSwitch;
  expect(r).toBeGreaterThan(b! + 20);
  await expect(seat).toHaveAttribute('data-shows', 'video');
  await expect(page.locator('#seats .frame')).toBeVisible();

  // Behind the avatar it rests, also after 2 s. Nobody has to decode what nobody sees.
  await show('Avatar').click();
  await expect(seat).toHaveAttribute('data-shows', 'avatar');
  await page.keyboard.press(' ');
  await expect(score).toHaveAttribute('aria-valuenow', '3');
  expect(await isSkin()).toBe(true);
});

test('a speaker gets an avatar from a file, or hears why it does not fit', async ({
  page,
  context,
}) => {
  const anna = await makeRecording(context, 'anna.webm');
  await openStudio(page, [anna, { ...anna, name: 'ben.webm' }]);
  await page.locator('#tab-face').click();
  const good = await readFile('public/models/test-avatar.glb');
  const seats = page.locator('#seats .seat');
  const problem = page.locator('#glb-problem');
  const list = page.getByRole('combobox', { name: 'Avatar' });
  const file = page.locator('#figure input');

  const broken = editGlb(good, (gltf) => {
    for (const { extras } of gltf.meshes!) {
      const names = (extras?.targetNames ?? []) as string[];
      if (names.includes('jawOpen')) names[names.indexOf('jawOpen')] = 'JawOpen';
    }
  });
  await file.setInputFiles(glb(broken));
  await expect(problem).toContainText(
    'robot cannot be used. The shape jawOpen (the file has JawOpen) is missing.',
  );
  await expect(list).toHaveValue('Test avatar');
  await expect(list.locator('option', { hasText: 'robot' })).toHaveCount(0);
  await expect(seats.first()).toHaveAttribute('data-shows', 'video');
  await problem.getByRole('button', { name: 'Dismiss' }).click();
  await expect(problem).toBeHidden();

  // With green skin.
  const green = editGlb(good, (gltf) => {
    const [skin] = (gltf as { materials: { pbrMetallicRoughness: object }[] }).materials;
    Object.assign(skin!.pbrMetallicRoughness, { baseColorFactor: [0.05, 0.6, 0.05, 1] });
  });
  await file.setInputFiles(glb(green));
  await expect(list).toHaveValue('robot');
  for (const i of [0, 1]) await expect(seats.nth(i)).toHaveAttribute('data-shows', 'avatar');

  /** Whether the cheek of an avatar is green. */
  const isGreen = async (i: number) => {
    const picture = (await seats.nth(i).screenshot()).toString('base64');
    return page.evaluate(async (base64) => {
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const c = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
      c.drawImage(image, 0, 0);
      const [r, g] = c.getImageData(image.width / 2, image.height * 0.33, 1, 1).data;
      return g! > 1.5 * r!;
    }, picture);
  };
  await expect.poll(() => isGreen(0)).toBe(true);
  expect(await isGreen(1)).toBe(false);

  // Whoever comes later has an avatar at once.
  await page.locator('#files').setInputFiles([{ ...anna, name: 'cem.webm' }]);
  await expect(seats).toHaveCount(3);
  await expect(seats.nth(2)).toHaveAttribute('data-shows', 'avatar');

  // A file that is open is there for everybody. With the mouse, the keys go on to work the desk.
  await page.keyboard.press('2');
  await expect(list).toHaveValue('Test avatar');
  await list.dispatchEvent('pointerdown');
  await list.focus();
  await list.selectOption('robot');
  await expect(list).not.toBeFocused();
  await expect.poll(() => isGreen(1)).toBe(true);

  await page.keyboard.press('1');
  await expect(list).toHaveValue('robot');
  await list.focus();
  await page.keyboard.press('ArrowUp');
  await expect(list).toHaveValue('Test avatar');
  await expect.poll(() => isGreen(0)).toBe(false);
  expect(await isGreen(1)).toBe(true);
  // In a list, letters look for a name.
  await expect(list).toBeFocused();
  await page.keyboard.press('a');
  await expect(seats.first()).toHaveAttribute('data-shows', 'avatar');

  // Nobody would clean up behind a speaker who is gone.
  const canvas = (await page.locator('.puppet').first().elementHandle())!;
  page.on('dialog', (dialog) => dialog.accept());
  await page.locator('#tab-video').click();
  await page.locator('#remove').click();
  await expect(seats).toHaveCount(2);
  expect(
    await canvas.evaluate((c) => (c as HTMLCanvasElement).getContext('webgl2')!.isContextLost()),
  ).toBe(true);
});

test('says so when the browser cannot draw avatars', async ({ page, context }) => {
  await page.addInitScript(() => {
    const { prototype } = HTMLCanvasElement;
    const open = prototype.getContext as (...a: unknown[]) => unknown;
    Object.assign(prototype, {
      getContext(this: HTMLCanvasElement, ...args: unknown[]) {
        return String(args[0]).startsWith('webgl') ? null : open.apply(this, args);
      },
    });
  });
  await openStudio(page, [await makeRecording(context, 'anna.webm')]);
  await page.keyboard.press('a');
  await expect(page.locator('#messages')).toContainText('The avatars cannot be shown.');
  await expect(page.locator('#views [data-show="video"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#seats .frame')).toBeVisible();
});
