import { readFile } from 'node:fs/promises';
import { expect, type Page, test } from '@playwright/test';
import { type Box, tiles } from '../../src/export/still';
import { paintBlue } from '../edit-glb';
import { readVideo, type VideoFile } from './read-video';
import {
  exportVideo,
  openStudio,
  savedFile,
  savedFiles,
  waitUntilTracked,
  withoutSaveDialog,
  withSaveDialog,
} from './studio';
import { CLIP_SECONDS, humAt, makeRecording, SOUND } from './synthetic-video';

const RATE = SOUND.rate;

/** A place in a tile. `x` and `y` are its middle, 0..1 of the tile. */
const inTile = (tile: Box, x: number, y: number, width: number, height: number): Box => ({
  x: Math.round(tile.x + x * tile.width - width / 2),
  y: Math.round(tile.y + y * tile.height - height / 2),
  width,
  height,
});
const mouthOf = (tile: Box) => inTile(tile, 0.5, 0.6, 60, 50);
const hairOf = (tile: Box) => inTile(tile, 0.5, 0.2, 40, 20);
/** In the corner. An avatar that is squeezed does not get there. */
const shirtOf = (tile: Box) => inTile(tile, 0.96, 0.975, 16, 12);
const lampOf = (tile: Box) => inTile(tile, 0.13, 0.42, 40, 40);
const nameOf = ({ x, y, height }: Box) => ({ x: x + 24, y: y + height - 92, width: 80, height: 58 });
/** The plate behind `Anna` gets there, the one behind `Ben` does not. */
const plateOf = ({ x, y, height }: Box) => ({ x: x + 127, y: y + height - 82, width: 10, height: 38 });

/** The first picture with an open mouth, and the first one behind it where it is shut again. */
function opening({ looks }: VideoFile, place: number, start: number): number[] {
  const light = looks.map((look) => look[place]!.reduce((sum, v) => sum + v, 0));
  const [shut, open] = [light[start + 15]!, light[start + 45]!];
  expect(Math.abs(open - shut)).toBeGreaterThan(30);
  const isOpen = light.map((v) => Math.abs(v - shut) > Math.abs(open - shut) / 2);
  const first = isOpen.indexOf(true);
  return [first, isOpen.indexOf(false, first)];
}

/**
 * How well the sound is the expected one, up to 1, and by how many seconds it is late. Opus and AAC
 * keep what is heard, not the samples.
 */
function compare({ sound }: VideoFile, expected: (n: number) => number) {
  let best = { like: -1, late: 0 };
  for (let lag = -960; lag <= 960; lag += 12) {
    let [both, own, other] = [0, 0, 0];
    for (let n = 1000; n < sound.length - 1000; n += 5) {
      const [x, y] = [expected(n), sound[n + lag]!];
      both += x * y;
      own += x * x;
      other += y * y;
    }
    const like = both / Math.sqrt(own * other);
    if (like > best.like) best = { like, late: lag / RATE };
  }
  return best;
}

const messages = (page: Page) => page.locator('#messages');
/** How many the page holds, for work that goes on out of sight. */
const locks = (page: Page) =>
  page.evaluate(async () => (await navigator.locks.query()).held!.length);

declare global {
  interface Window {
    /** What the page has asked for to keep the screen on, and what it plays. */
    screens?: WakeLockSentinel[];
    sounds?: ConstantSourceNode[];
  }
}

// Firefox gives a page so many kilobytes of the disk. That is enough here, unless one of them fills it.
test.use({
  launchOptions: [
    async ({ browserName }, use) => {
      const prefs = { 'dom.quotaManager.temporaryStorage.fixedLimit': 20_000 };
      await use(browserName === 'firefox' ? { firefoxUserPrefs: prefs } : {});
    },
    { scope: 'worker' },
  ],
});

/** Leave only 300 kB for the page. Returns what gives the rest back. */
async function fillDisk(page: Page): Promise<() => Promise<unknown>> {
  if (page.context().browser()!.browserType().name() === 'chromium') {
    const devtools = await page.context().newCDPSession(page);
    const limit = (quotaSize?: number) =>
      devtools.send('Storage.overrideQuotaForOrigin', { origin: new URL(page.url()).origin, quotaSize });
    await limit(300_000);
    return () => limit();
  }
  await page.evaluate(async () => {
    const { quota, usage } = await navigator.storage.estimate();
    const root = await navigator.storage.getDirectory();
    const file = await (await root.getFileHandle('junk', { create: true })).createWritable();
    await file.write(new Uint8Array(quota! - usage! - 300_000));
    await file.close();
  });
  return () =>
    page.evaluate(async () => (await navigator.storage.getDirectory()).removeEntry('junk'));
}

/** From now on, the worker of every export runs this first. */
async function prepareWorker(page: Page, prepare: () => void): Promise<void> {
  await page.route('**/export-worker-*.js', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: `(${prepare})();\n${await response.text()}` });
  });
}

test('shows everybody as an avatar, in sync with the sound of the episode', async ({
  page,
  context,
}) => {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  await withoutSaveDialog(page);
  const anna = await makeRecording(context, 'anna.mkv', 140);
  const ben = await makeRecording(context, 'ben.mkv', 210);
  // Cem is not in the episode after all. The others keep their colours: blue and pink.
  await openStudio(page, [{ ...anna, name: 'cem.mkv' }, anna, ben]);
  await expect(page.locator('#export-video')).toBeDisabled();
  await page.locator('#tab-video').click();
  page.once('dialog', (dialog) => dialog.accept());
  await page.locator('#remove').click();
  // Ben was late and has an avatar with a blue picture on its hair.
  await page.locator('#heads').getByRole('button', { name: 'Select Ben' }).click();
  await page.locator('#tab-video').click();
  await page.locator('#offset').fill('1.5');
  await page.locator('#offset').press('Enter');
  await page.locator('#tab-face').click();
  const robot = Buffer.from(paintBlue(await readFile('public/models/test-avatar.glb'), 'Hair'));
  await page
    .locator('#figure input')
    .setInputFiles({ name: 'robot.glb', mimeType: 'model/gltf-binary', buffer: robot });
  await expect(page.locator('#figure select')).toHaveValue('robot');
  // What the stage shows does not matter.
  await page.locator('#views').getByRole('button', { name: 'Video', exact: true }).click();
  await page.locator('#title').fill('Tower: talk 12');
  await waitUntilTracked(page);

  const download = await exportVideo(page);
  expect(download.suggestedFilename()).toBe('Tower talk 12.webm');
  const file = await readFile((await download.path())!);
  const both = tiles(2);
  const places = [mouthOf, hairOf, shirtOf, lampOf, nameOf, plateOf];
  const boxes = places.flatMap((place) => both.map(place));
  const video = await readVideo(context, file, boxes);
  expect(video).toMatchObject({ format: 'WebM', codecs: ['vp9', 'opus'], size: [1920, 1080] });
  // A player can jump: the head of the file is complete, and every 2 s there is a picture to start with.
  const length = CLIP_SECONDS + 1.5;
  expect(video.length).toBeCloseTo(length, 1);
  expect(video.keys).toEqual([0, 2, 4]);
  expect(file.length / length).toBeLessThan(600_000);

  expect(video.times).toHaveLength(Math.ceil(length * 30));
  for (const [n, t] of video.times.entries()) expect(Math.abs(t - n / 30)).toBeLessThan(0.001);
  expect(video.sound.length / RATE).toBeGreaterThanOrEqual(length);
  expect(video.sound.length / RATE).toBeLessThan(length + 0.05);

  // The mouth is open from 1 s to 2 s of each recording. Ben's has started 45 pictures later.
  expect(opening(video, 0, 0)).toEqual([30, 60]);
  expect(opening(video, 1, 45)).toEqual([75, 105]);
  const isBlue = video.looks[10]!.slice(2, 6).map(([red, , blue]) => blue! > red!);
  expect(isBlue, 'hair of Anna and Ben, shirt of Anna and Ben').toEqual([false, true, true, false]);
  // A tile is at 88, a shirt above 500. Lamps and letters are in between.
  const light = video.looks[10]!.slice(6).map((look) => look.reduce((sum, v) => sum + v, 0));
  const shades = light.map((sum) => (sum < 110 ? 'dark' : sum < 250 ? 'dim' : 'bright'));
  expect(shades, 'lamps, names, where the name of Anna ends').toEqual([
    ...['dim', 'dim', 'dim', 'dim'],
    ...['dark', 'bright'],
  ]);

  const hum = (n: number, hertz: number) => humAt(n, hertz, SOUND);
  const sum = compare(video, (n) => hum(n, 140) + hum(n - 1.5 * RATE, 210));
  expect(sum.like).toBeGreaterThan(0.99);
  expect(Math.abs(sum.late)).toBeLessThan(0.002);

  // Whoever is muted is still seen.
  await page.getByRole('button', { name: 'Mute Ben' }).click();
  const [second] = await Promise.all([
    exportVideo(page),
    expect(page.locator('#export-video')).toHaveText(/Cancel, [1-9]\d? %/),
  ]);
  await expect(messages(page)).toContainText(
    'Ben cannot be heard right now. The video shows them without a voice.',
  );
  const quiet = await readVideo(context, await readFile((await second.path())!), both.map(mouthOf));
  expect(compare(quiet, (n) => hum(n, 140)).like).toBeGreaterThan(0.99);
  expect(quiet.looks).toHaveLength(video.looks.length);
  await expect.poll(() => locks(page)).toBe(0);
  expect(problems).toEqual([]);
});

test('goes to the place that was chosen, as the kind that its name says', async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Only Chromium has the dialog.');
  await withSaveDialog(page);
  await openStudio(page, [await makeRecording(context, 'anna.mkv', 140)]);
  await waitUntilTracked(page);
  const saved = async (name: string) => {
    await page.locator('#title').fill(name);
    await page.locator('#export-video').click();
    await expect(messages(page)).toHaveText('The video is saved.', { timeout: 60_000 });
    await messages(page).getByRole('button').click();
    const chosen = await page.evaluate(() => window.offered!.name);
    return readVideo(context, await savedFile(page, chosen));
  };
  const webm = await saved('Tower');
  expect(webm).toMatchObject({ format: 'WebM', codecs: ['vp9', 'opus'] });
  const { name, kinds } = await page.evaluate(() => window.offered!);
  expect(name).toBe('Tower.webm');

  const fails = async (name: string, reason: string) => {
    await page.locator('#title').fill(name);
    await page.locator('#export-video').click();
    await expect(messages(page)).toHaveText(`The export failed. ${reason}`);
    await messages(page).getByRole('button').click();
    await expect.poll(() => savedFiles(page)).toEqual(['Tower.webm']);
    await page.unroute('**/export-worker-*.js');
  };
  // On Windows, nobody can replace a file that a player has open. That has to come out at once.
  await prepareWorker(page, () => {
    FileSystemWritableFileStream.prototype.close = () => Promise.reject(new Error('Access denied'));
    VideoEncoder.prototype.encode = () => {
      throw new Error('Too late.');
    };
  });
  await fails('Open', 'The file cannot be replaced. Close it in other programs first.');

  // A video that fails at the very end leaves no piece behind. Mediabunny closes what it writes to
  // all the same, and a file that is closed is there.
  await prepareWorker(page, () => {
    const { close } = WritableStreamDefaultWriter.prototype;
    WritableStreamDefaultWriter.prototype.close = async function () {
      await this.write('a piece');
      await close.call(this);
    };
    VideoEncoder.prototype.flush = () => Promise.reject(new Error('The encoder broke.'));
  });
  await fails('Broken', 'The encoder broke.');

  await page.evaluate(() => (window.ending = '.video'));
  expect(await saved('Tower')).toMatchObject({ format: 'WebM' });

  // Chromium has no AAC on Linux.
  const hasMp4 = process.platform !== 'linux';
  expect(kinds).toEqual(hasMp4 ? ['.webm', '.mp4'] : ['.webm']);
  test.skip(!hasMp4, 'This browser cannot make MP4.');
  await page.evaluate(() => (window.ending = '.MP4'));
  const mp4 = await saved('Tower');
  expect(mp4).toMatchObject({ format: 'MP4', codecs: ['avc', 'aac'], size: [1920, 1080] });
  expect(mp4.times).toHaveLength(webm.times.length);
  const sound = compare(mp4, (n) => humAt(n, 140, SOUND));
  expect(sound.like).toBeGreaterThan(0.99);
  expect(Math.abs(sound.late)).toBeLessThan(0.002);
});

test('can be cancelled, and keeps the computer awake until then', async ({
  page,
  context,
  browserName,
}) => {
  await withSaveDialog(page);
  await page.addInitScript(() => {
    window.screens = [];
    const { wakeLock } = navigator;
    const request = wakeLock.request.bind(wakeLock);
    wakeLock.request = async (type) => {
      const lock = await request(type);
      window.screens!.push(lock);
      return lock;
    };
    window.sounds = [];
    const { start } = AudioScheduledSourceNode.prototype;
    AudioScheduledSourceNode.prototype.start = function () {
      window.sounds!.push(this as ConstantSourceNode);
      start.call(this);
    };
  });
  const anna = await makeRecording(context, 'anna.webm');
  await openStudio(page, [anna]);
  await waitUntilTracked(page);
  // Hours before the voice, so there is time to change one's mind.
  await page.locator('#tab-video').click();
  await page.locator('#offset').fill('40000');
  await page.locator('#offset').press('Enter');
  const button = page.locator('#export-video');
  await button.click();
  await expect(button).toHaveText(/Cancel, \d+ %/);
  await expect(page.locator('#export')).toBeDisabled();
  if (browserName === 'chromium') expect(await savedFiles(page)).toEqual(['Untitled episode.webm']);
  const screens = () => page.evaluate(() => window.screens!.filter((s) => !s.released).length);
  const sounds = () =>
    page.evaluate(() => {
      const isHeard = ({ context, offset }: ConstantSourceNode) =>
        context.state === 'running' && offset.value > 0;
      return window.sounds!.filter(isHeard).length;
    });
  const awake = async () => [await locks(page), await screens(), await sounds()];
  await expect.poll(awake).toEqual([1, 1, 1]);
  // Out of sight, the browser takes the lock for the screen back.
  await page.evaluate(async () => {
    await window.screens![0]!.release();
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(awake).toEqual([1, 1, 1]);
  // Nobody closes the page by mistake.
  const question = page.waitForEvent('dialog');
  await page.close({ runBeforeUnload: true });
  expect((await question).type()).toBe('beforeunload');
  await (await question).dismiss();
  // It can be cancelled whatever happens at the table meanwhile.
  await page.locator('#files').setInputFiles({ ...anna, name: 'ben.webm' });
  await expect(page.locator('#heads li')).toHaveCount(2);
  page.on('dialog', (dialog) => dialog.accept());
  for (let i = 0; i < 2; i++) await page.locator('#remove').click();
  await expect(page.locator('.welcome')).toBeVisible();
  await button.click();
  await expect(button).toBeHidden();
  await expect.poll(awake).toEqual([0, 0, 0]);
  await expect(messages(page)).toBeEmpty();
  // The place that was chosen is as empty as before.
  if (browserName === 'chromium') await expect.poll(() => savedFiles(page)).toEqual([]);
});

test('makes no MP4 where the browser cannot, whatever the name says', async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Only Chromium has the dialog.');
  await withSaveDialog(page);
  // As on Linux.
  await page.addInitScript(() => {
    window.ending = '.mp4';
    AudioEncoder.isConfigSupported = async (config) => ({
      supported: config.codec === 'opus',
      config,
    });
  });
  await openStudio(page, [await makeRecording(context, 'anna.webm')]);
  await waitUntilTracked(page);
  await page.locator('#export-video').click();
  await expect(messages(page)).toHaveText(
    'The export failed. This browser cannot make MP4 files. Choose a name that ends in .webm.',
  );
  expect(await page.evaluate(() => window.offered!.kinds)).toEqual(['.webm']);
  await expect.poll(() => savedFiles(page)).toEqual([]);
});

test('says so when the browser cannot make videos', async ({ page, context }) => {
  await page.addInitScript(() => {
    VideoEncoder.isConfigSupported = async (config) => ({ supported: false, config });
  });
  await openStudio(page, [await makeRecording(context, 'anna.webm')]);
  await waitUntilTracked(page);
  await page.locator('#export-video').click();
  await expect(messages(page)).toHaveText(
    'The export failed. This browser cannot make videos. Use a current Chrome, Edge or Firefox.',
  );
});

test('says what went wrong, and works again', async ({ page, context }) => {
  await withoutSaveDialog(page);
  await openStudio(page, [await makeRecording(context, 'anna.webm')]);
  await waitUntilTracked(page);
  const fails = async (reason: string) => {
    await page.locator('#export-video').click();
    await expect(messages(page)).toHaveText(`The export failed. ${reason}`, { timeout: 60_000 });
    await expect(page.locator('#export-video')).toHaveText('Export video');
    await messages(page).getByRole('button').click();
  };

  await page.route('**/test-avatar.glb', (route) => route.fulfill({ status: 404 }));
  await fails('The avatar of Anna cannot be used. It could not be loaded (404).');
  await page.unroute('**/test-avatar.glb');

  // When the graphics process crashes, the encoder does not answer any more, and then the picture is gone.
  await prepareWorker(page, () => {
    const draw = WebGL2RenderingContext.prototype.drawElements;
    let count = 0;
    WebGL2RenderingContext.prototype.drawElements = function (...args) {
      draw.apply(this, args);
      if (++count !== 200) return;
      VideoEncoder.prototype.encode = () => {};
      Object.defineProperty(VideoEncoder.prototype, 'encodeQueueSize', { value: 9 });
      setTimeout(() => this.getExtension('WEBGL_lose_context')!.loseContext(), 1000);
    };
  });
  await fails('The browser lost its graphics driver.');
  await page.unroute('**/export-worker-*.js');

  const makeRoom = await fillDisk(page);
  await fails('There is not enough room for the file.');
  await makeRoom();

  const video = await readVideo(context, await readFile((await (await exportVideo(page)).path())!));
  expect(video.times).toHaveLength(106);

  // The copy that stays in the private storage is gone with the next visit.
  expect(await savedFiles(page)).toEqual(['export.wav']);
  await page.goto('/');
  await expect.poll(() => savedFiles(page)).toEqual([]);
});
