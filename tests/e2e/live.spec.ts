import { readFile } from 'node:fs/promises';
import { expect, type Page, test } from '@playwright/test';
import { BLENDSHAPE_NAMES } from '../../src/track/blendshapes';
import type { TrackedFrame, TrackFrame } from '../../src/track/format';
import { poseAngles } from '../../src/track/pose';
import { editGlb } from '../edit-glb';
import { openStudio, playhead, waitUntilTracked } from './studio';
import { makeRecording } from './synthetic-video';
import { plugInWebcam, setWebcam, type Webcam } from './webcam';

/** Notes down what it is asked to do. The real avatar has tests of its own. */
interface FakeAvatar {
  /** When one is made, loaded and closed. */
  calls: string[];
  /** Where the last one came from. */
  source: unknown;
  frames: TrackFrame[];
  /** The times of its pictures. */
  drawn: number[];
}

declare global {
  interface Window {
    fakeAvatar: FakeAvatar;
    /** Why the next one cannot be loaded. */
    avatarProblem?: string;
    /** It is loaded when this is called. */
    finishAvatar(): void;
  }
}

const FAKE_AVATAR = `
const fake = (window.fakeAvatar = { calls: [], frames: [], drawn: [], source: null });
const { calls, frames, drawn } = fake;
export class Avatar {
  constructor() {
    calls.push('new');
  }
  async load(source) {
    fake.source = source;
    if (window.avatarProblem) throw new Error(window.avatarProblem);
    if (window.finishAvatar) await new Promise((done) => (window.finishAvatar = done));
    calls.push('load');
  }
  drive(frame) {
    frames.push(frame);
  }
  draw(now) {
    drawn.push(now);
  }
  close() {
    calls.push('close');
  }
}`;

const useFakeAvatar = (page: Page) =>
  page.route(/\/assets\/avatar-[^/]*\.js$/, (route) =>
    route.fulfill({ contentType: 'text/javascript', body: FAKE_AVATAR }),
  );

const note = (page: Page) => page.locator('#live-note');
const messages = (page: Page) => page.locator('#messages button');
const state = (page: Page) => page.locator('body');
const tracks = (page: Page) => page.evaluate(() => window.webcam.tracks.map((t) => t.readyState));

/** Whether the trackers of recordings have to take turns. */
const takesTurns = (page: Page) => () =>
  page.evaluate(async () => {
    const { held } = await navigator.locks.query();
    return held!.some(({ name }) => name === 'avaturm-webcam');
  });

const entry = (page: Page) => page.getByRole('button', { name: 'Go live with your webcam' });
const clickGoLive = (page: Page) => entry(page).click();
const list = (page: Page) => page.getByRole('combobox', { name: 'Webcam' });
const avatars = (page: Page) => page.getByRole('combobox', { name: 'Avatar' });

/** Everything that the note on the webcam says from now on. */
async function listenToNote(page: Page): Promise<() => Promise<string[]>> {
  const said = await page.evaluateHandle(() => {
    const note = document.getElementById('live-note')!;
    const texts: string[] = [];
    new MutationObserver(() => {
      if (!note.hidden) texts.push(note.textContent!);
    }).observe(note, { attributes: true, childList: true });
    return texts;
  });
  return () => said.jsonValue();
}

/** The webcam is on and the face is found. The first time, the tracker has to be loaded. */
async function expectFace(page: Page): Promise<void> {
  // First the sign. Before the live view is shown, the note is not to be seen either.
  await expect(page.locator('#live-sign')).toHaveText('On air');
  await expect(note(page)).toBeHidden({ timeout: 20_000 });
}

/** Go live from the page without recordings. */
async function goLive(page: Page): Promise<void> {
  await plugInWebcam(page);
  await page.goto('/');
  await clickGoLive(page);
  await expectFace(page);
}

/** The newest frame that the avatar got. */
const newest = (page: Page) =>
  page.evaluate((): TrackFrame => window.fakeAvatar.frames.at(-1) ?? { t: 0, w: null });

const calls = (page: Page) => page.evaluate(() => window.fakeAvatar?.calls);
/** The times at which it was drawn. */
const drawn = (page: Page) => page.evaluate(() => window.fakeAvatar.drawn);

/** Whether the picture of the webcam has lines on it. */
const hasLines = (page: Page) => () =>
  page.locator('#webcam .outline').evaluate((canvas: HTMLCanvasElement) => {
    const { width, height } = canvas;
    return canvas.getContext('2d')!.getImageData(0, 0, width, height).data.some((v) => v > 0);
  });

/** One of its weights, to be asked for again and again. */
const weight = (page: Page, name: (typeof BLENDSHAPE_NAMES)[number]) => async () =>
  (await newest(page)).w?.[BLENDSHAPE_NAMES.indexOf(name)];

/** How much of a picture has changed, in percent. */
async function difference(page: Page, a: Buffer, b: Buffer): Promise<number> {
  return page.evaluate(
    async (pictures) => {
      const [before, after] = await Promise.all(
        pictures.map(async (bytes) => {
          const bitmap = await createImageBitmap(new Blob([Uint8Array.from(bytes)]));
          const c = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
          c.drawImage(bitmap, 0, 0);
          return c.getImageData(0, 0, bitmap.width, bitmap.height).data;
        }),
      );
      const changed = before!.filter((value, i) => Math.abs(value - after![i]!) > 40);
      return (100 * changed.length) / before!.length;
    },
    [[...a], [...b]],
  );
}

test('webcam and avatar move side by side', async ({ page }) => {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  await plugInWebcam(page);
  await page.goto('/');
  await setWebcam(page, { refuse: 'wait' });
  await entry(page).press('Enter');
  await expect(note(page)).toHaveText('Waiting for the webcam');
  await expect(page.locator('#live-sign')).toHaveText('Off air');
  await expect(page.getByRole('button', { name: 'Stop the webcam' })).toBeFocused();

  // However long somebody reads what the browser asks, the webcam is not to blame.
  const said = await listenToNote(page);
  await page.waitForTimeout(1300);
  await page.evaluate(() => window.webcam.answer());
  await expectFace(page);
  expect(await said()).not.toContain('No picture right now');
  const [webcam, avatar] = [page.locator('#webcam .glass'), page.locator('#avatar .glass')];
  for (const size of [
    { width: 1024, height: 640 },
    { width: 1920, height: 1080 },
  ]) {
    await page.setViewportSize(size);
    const [left, right] = [(await webcam.boundingBox())!, (await avatar.boundingBox())!];
    expect(left.width).toBeCloseTo(right.width, 0);
    expect(left.height).toBeCloseTo(right.height, 0);
    expect(left.y).toBeCloseTo(right.y, 0);
    expect(left.x + left.width).toBeLessThanOrEqual(right.x);
    expect(right.x + right.width).toBeLessThanOrEqual(size.width);
    expect(left.width).toBeGreaterThan(0.4 * size.width);
  }

  // The line tells how fast it is. The limits are wide, other tests run at the same time.
  await expect(page.locator('#pace')).toHaveText(
    /^([89]|\d\d) pictures per second, \d{1,3} ms in the page$/,
    { timeout: 15_000 },
  );
  // Whoever runs the tests may have avatars of their own.
  await avatars(page).selectOption('Test avatar');
  const look = () => avatar.locator('canvas').screenshot();
  await page.waitForTimeout(500);
  const closed = await look();
  const changed = async () => difference(page, closed, await look());
  expect(await changed()).toBeLessThan(0.2);
  await setWebcam(page, { jaw: 1 });
  await expect.poll(changed).toBeGreaterThan(1);
  await setWebcam(page, { jaw: 0 });
  await expect.poll(changed).toBeLessThan(0.5);
  expect(problems).toEqual([]);
});

test('the avatar gets the face as it is, whatever the mirror shows', async ({ page }) => {
  await useFakeAvatar(page);
  await page.addInitScript(() => {
    window.finishAvatar = () => {};
  });
  await goLive(page);
  const missing = page.locator('#avatar-note');
  await expect(missing).toBeVisible();
  await expect(missing).toHaveText('Loading the avatar');
  await expect(avatars(page)).toBeHidden();
  await expect.poll(() => calls(page)).toEqual(['new']);
  expect(await page.evaluate(() => window.fakeAvatar.frames)).toEqual([]);
  expect(await drawn(page)).toEqual([]);
  await page.evaluate(() => window.finishAvatar());
  await expect(missing).toBeHidden();

  const jaw = weight(page, 'jawOpen');
  const roll = async () => poseAngles(((await newest(page)) as TrackedFrame).q ?? [0, 0, 0, 1]).roll;
  await expect.poll(jaw).toBeLessThan(0.1);

  await setWebcam(page, { jaw: 1, roll: 18 });
  await expect.poll(jaw).toBeGreaterThan(0.3);
  // To the right shoulder, which is on the left of a picture that is not mirrored.
  await expect.poll(roll).toBeGreaterThan(12);
  const turned = () =>
    page
      .locator('.live .glass')
      .evaluateAll((all) => all.map((tile) => new DOMMatrix(getComputedStyle(tile).transform).a));
  expect(await turned()).toEqual([-1, -1]);
  await page.getByText('Mirror').click();
  expect(await turned()).toEqual([1, 1]);
  await page.waitForTimeout(300);
  expect(await roll()).toBeGreaterThan(12);

  await expect.poll(hasLines(page)).toBe(true);
  await page.locator('#live').getByText('Face lines').click();
  await expect.poll(hasLines(page)).toBe(false);

  const times = await page.evaluate(() =>
    window.fakeAvatar.frames.filter(({ w }) => w).map(({ t }) => t),
  );
  expect(times).toEqual([...times].sort((a, b) => a - b));
  expect(new Set(times).size).toBe(times.length);
  const pauses = (await drawn(page)).map((at, i, all) => at - (all[i - 1] ?? 0));
  expect(Math.min(...pauses)).toBeGreaterThanOrEqual(13);

  // It goes to rest with the webcam, and is still there for the next time.
  await page.getByRole('button', { name: 'Stop the webcam' }).click();
  // A time that falls is what starts it again.
  expect(await newest(page)).toEqual({ t: 0, w: null });
  const pictures = (await drawn(page)).length;
  await page.waitForTimeout(200);
  expect(await drawn(page)).toHaveLength(pictures);
  await clickGoLive(page);
  await expectFace(page);
  expect((await newest(page)).t).toBeGreaterThan(0);
  expect(await calls(page)).toEqual(['new', 'load']);
});

test('the avatar can be changed while the webcam is on', async ({ page }) => {
  await goLive(page);
  // The first one in the list.
  await expect(avatars(page)).toHaveValue(
    (await avatars(page).locator('option').first().getAttribute('value'))!,
  );
  await avatars(page).selectOption('Test avatar');
  const canvas = page.locator('#avatar canvas');
  /** Whether its cheek is green. */
  const isGreen = async () => {
    const [r, g] = await page.evaluate(async (base64) => {
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const image = await createImageBitmap(new Blob([bytes]));
      const c = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
      c.drawImage(image, 0, 0);
      return [...c.getImageData(image.width / 2, image.height * 0.33, 1, 1).data];
    }, (await canvas.screenshot()).toString('base64'));
    return g! > 1.5 * r!;
  };
  expect(await isGreen()).toBe(false);

  const good = await readFile('public/models/test-avatar.glb');
  const green = editGlb(good, (gltf) => {
    const [skin] = (gltf as { materials: { pbrMetallicRoughness: object }[] }).materials;
    Object.assign(skin!.pbrMetallicRoughness, { baseColorFactor: [0.05, 0.6, 0.05, 1] });
  });
  const open = (name: string, bytes: Uint8Array) =>
    page
      .locator('#avatar input')
      .setInputFiles({ name, mimeType: 'model/gltf-binary', buffer: Buffer.from(bytes) });
  await open('robot.glb', green);
  await expect.poll(isGreen).toBe(true);
  await expect(avatars(page)).toHaveValue('robot');

  await open('half.glb', good.subarray(0, 1000));
  await expect(messages(page)).toHaveText([/^half cannot be used\. \S/]);
  await expect(avatars(page)).toHaveValue('robot');
  expect(await isGreen()).toBe(true);
  expect(await tracks(page)).toEqual(['live']);

  // It is still there for the next time.
  await page.getByRole('button', { name: 'Stop the webcam' }).click();
  await clickGoLive(page);
  await expectFace(page);
  await expect(avatars(page)).toHaveValue('robot');
  expect(await isGreen()).toBe(true);
});

test('says what is missing, and the avatar goes to rest', async ({ page }) => {
  await useFakeAvatar(page);
  await goLive(page);
  // A hand before the face is no news.
  const said = await listenToNote(page);
  const gaps = () =>
    page.evaluate(() => window.fakeAvatar.frames.filter(({ t, w }) => t > 0 && !w).length);
  await setWebcam(page, { gaps: true });
  await expect.poll(gaps).toBeGreaterThan(2);
  expect(await said()).toEqual([]);
  await setWebcam(page, { gaps: false, face: false });
  await expect(note(page)).toHaveText('No face right now');
  await expect.poll(async () => (await newest(page)).w).toBeNull();
  await setWebcam(page, { face: true });
  await expect(note(page)).toBeHidden();
  await expect.poll(async () => (await newest(page)).w).not.toBeNull();

  // Firefox does not tell when a webcam sends nothing any more.
  await setWebcam(page, { frozen: true });
  await expect(note(page)).toHaveText('No picture right now');
  await expect.poll(async () => (await newest(page)).w).toBeNull();
  expect((await newest(page)).t).toBeGreaterThan(0);
  await expect(page.locator('#pace')).toHaveText('0 pictures per second');
  await expect(page.locator('#live-sign')).toHaveText('On air');
  await setWebcam(page, { frozen: false });
  await expect(note(page)).toBeHidden();

  // In the background a page draws nothing. That time is not held against anybody.
  await expect(page.locator('#pace')).toHaveText(/ms in the page$/);
  const silent = await listenToNote(page);
  const [before, after] = await page.evaluate(async () => {
    const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
    const pace = document.getElementById('pace')!;
    const draw = window.requestAnimationFrame;
    const held: FrameRequestCallback[] = [];
    window.requestAnimationFrame = (f) => held.push(f);
    await wait(3000);
    const text = pace.textContent;
    window.requestAnimationFrame = draw;
    for (const f of held) requestAnimationFrame(f);
    await wait(500);
    return [text, pace.textContent];
  });
  expect(after).toBe(before);
  expect(await silent()).toEqual([]);
});

test('offers another webcam when the first one sends nothing', async ({ page }) => {
  await useFakeAvatar(page);
  await plugInWebcam(page);
  await page.goto('/');
  await setWebcam(page, { frozen: true });
  await clickGoLive(page);
  await expect(note(page)).toHaveText('No picture right now');
  await list(page).selectOption('Second webcam');
  await setWebcam(page, { frozen: false });
  await expectFace(page);
  await expect(list(page)).toHaveValue('webcam-1');
});

test('a neutral face takes out what the tracker sees in every face', async ({ page }) => {
  await useFakeAvatar(page);
  await plugInWebcam(page);
  await page.goto('/');
  await setWebcam(page, { refuse: 'wait' });
  await clickGoLive(page);
  const button = page.locator('#neutral');
  await expect(button).toBeDisabled();
  await page.evaluate(() => window.webcam.answer());
  await expectFace(page);
  const brows = weight(page, 'browInnerUp');
  await expect.poll(brows).toBeGreaterThan(0.3);

  await button.click();
  for (const text of ['Look straight ahead: 3', 'Look straight ahead: 1', 'Neutral face is set']) {
    await expect(button).toHaveText(text);
  }
  await expect.poll(brows).toBeLessThan(0.1);

  // Without a face, the last one stays.
  await setWebcam(page, { face: false });
  await button.click();
  await expect(button).toHaveText('No face, try again');
  await setWebcam(page, { face: true });
  await expect.poll(brows).toBeLessThan(0.1);

  await page.getByRole('button', { name: 'Stop the webcam' }).click();
  await clickGoLive(page);
  await expect(button).toHaveText('Set neutral face');
  await expect.poll(brows).toBeGreaterThan(0.3);
  const kept = await page.evaluate(async () => [
    localStorage.length,
    sessionStorage.length,
    (await indexedDB.databases()).length,
  ]);
  expect(kept).toEqual([0, 0, 0]);
});

test('ends without a tracker or an avatar, says why and can be tried again', async ({ page }) => {
  await useFakeAvatar(page);
  await plugInWebcam(page);
  await page.goto('/');
  await page.evaluate(() => {
    window.avatarProblem = 'It has no head.';
  });
  await clickGoLive(page);
  await expect(messages(page)).toHaveText(['The avatar cannot be shown. It has no head.']);
  await expect(state(page)).toHaveAttribute('data-state', 'empty');
  expect(await calls(page)).toEqual(['new', 'close']);
  // One of your own that is damaged would be in the way every time.
  await clickGoLive(page);
  await expect(messages(page)).toHaveText(['The avatar cannot be shown. It has no head.']);
  await expect
    .poll(() => page.evaluate(() => window.fakeAvatar.source))
    .toBe('models/test-avatar.glb');
  await page.evaluate(() => delete window.avatarProblem);

  const worker = /\/assets\/live-worker-[^/]*\.js$/;
  const useFakeTracker = (answer: string) =>
    page.route(worker, (route) =>
      route.fulfill({
        contentType: 'text/javascript',
        body: `onmessage = ({ data }) => { ${answer} };`,
      }),
    );
  // One that is there, but finds nothing out.
  await useFakeTracker(`if (data.type === 'start') postMessage({ type: 'ready', lines: [] });`);
  await clickGoLive(page);
  await expect(note(page)).toHaveText('Looking for your face');
  await page.getByRole('button', { name: 'Stop the webcam' }).click();
  await page.unroute(worker);

  // It is tried three times, and the webcam is on meanwhile.
  await useFakeTracker(`postMessage({ type: 'error', message: 'It is out of memory.' });`);
  await clickGoLive(page);
  await expect(page.locator('#live-sign')).toHaveText('On air');
  await expect(page.locator('#avatar-note')).toBeHidden();
  await expect(note(page)).toHaveText('Loading the face tracker');
  await expect(messages(page)).toHaveText(['The face tracker stopped. It is out of memory.']);
  await expect(state(page)).toHaveAttribute('data-state', 'empty');
  expect(await tracks(page)).not.toContain('live');

  await page.unroute(worker);
  await clickGoLive(page);
  await expectFace(page);
});

test('leaves the recordings alone and comes back to them', async ({ page, context }) => {
  await plugInWebcam(page);
  await openStudio(page, [await makeRecording(context, 'anna.webm')]);
  const tab = page.getByRole('tab', { name: 'Face' });
  await tab.click();
  await page.locator('#play').click();
  await expect(state(page)).toHaveAttribute('data-air', 'on');
  await page.getByRole('button', { name: 'Webcam', exact: true }).click();
  await expect(state(page)).toHaveAttribute('data-state', 'live');
  await expectFace(page);
  expect(await takesTurns(page)()).toBe(true);
  // Behind it, the tracker goes on with the recording.
  await waitUntilTracked(page);
  for (const key of ['End', ' ']) await page.keyboard.press(key);
  await page.waitForTimeout(300);
  await expect(state(page)).toHaveAttribute('data-state', 'live');
  await page.setViewportSize({ width: 1200, height: 700 });

  // Files that are dropped here belong to nobody.
  await page.evaluate(() => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(['x'], 'eva.webm', { type: 'video/webm' }));
    document.body.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer }));
  });

  // The webcam is off when the click returns, not some time later.
  const stopped = await page.locator('#stop').evaluate((button: HTMLElement) => {
    button.click();
    return window.webcam.tracks.map(({ readyState }) => readyState);
  });
  expect(stopped).toEqual(['ended']);
  await expect.poll(takesTurns(page)).toBe(false);
  await expect(state(page)).toHaveAttribute('data-state', 'working');
  await expect(state(page)).toHaveAttribute('data-air', 'off');
  // The recording has waited where it was. At its end, this would be 4.
  expect(await playhead(page)).toBeLessThan(4);
  await expect(page.locator('#heads li')).toHaveCount(1);
  await expect(messages(page)).toHaveCount(0);
  await expect(page.locator('#heads').getByRole('button', { name: 'Select Anna' })).toBeVisible();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press(' ');
  await expect(state(page)).toHaveAttribute('data-air', 'on');

  // Two quick clicks pause and play again.
  const at = () => playhead(page);
  await expect.poll(at).toBeGreaterThan(0.3);
  await page.locator('#play').dblclick();
  const paused = await at();
  await expect.poll(at).toBeGreaterThan(paused + 0.3);

  // A double click on the button to stop. Those to play and to jump are in the same place.
  await page.keyboard.press(' ');
  await expect(state(page)).toHaveAttribute('data-air', 'off');
  await page.waitForTimeout(300);
  const before = await at();
  for (const behind of ['#play', '#back']) {
    const { x, y, width, height } = (await page.locator(behind).boundingBox())!;
    await page.getByRole('button', { name: 'Webcam', exact: true }).click();
    await expectFace(page);
    await page.mouse.click(x + width / 2, y + height / 2);
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(done)));
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
    await expect(state(page)).toHaveAttribute('data-state', 'working');
    await page.waitForTimeout(300);
    await expect(state(page)).toHaveAttribute('data-air', 'off');
    expect(await at()).toBe(before);
  }

  // A key that is held works one button, and not the one that comes in its place.
  await page.getByRole('button', { name: 'Webcam', exact: true }).focus();
  for (const next of ['live', 'working']) {
    await page.keyboard.down('Enter');
    await expect(state(page)).toHaveAttribute('data-state', next);
    await page.keyboard.down('Enter');
    await page.waitForTimeout(300);
    await expect(state(page)).toHaveAttribute('data-state', next);
    await page.keyboard.up('Enter');
  }
  await expect(state(page)).toHaveAttribute('data-air', 'off');
});

test('a webcam that is refused says why, and can be asked for again', async ({ page }) => {
  await useFakeAvatar(page);
  await plugInWebcam(page);
  await page.goto('/');
  const refusals: [NonNullable<Webcam['refuse']>, RegExp][] = [
    [['NotAllowedError', 'Permission denied'], /^The browser may not use the webcam\./],
    [['NotAllowedError', 'Permission denied by system'], /^The browser may not use the webcam\./],
    [['NotFoundError'], /^The browser finds no webcam\./],
    [['OverconstrainedError'], /^This webcam is gone\./],
    [['NotReadableError', 'Device in use'], /^The webcam does not start\. Close other programs/],
    [['AbortError'], /^The webcam does not start\. Close other programs/],
    [['TypeError', 'Something else'], /^The webcam does not start\.$/],
  ];
  for (const [refuse, text] of refusals) {
    await setWebcam(page, { refuse });
    await clickGoLive(page);
    // One message. That of the last time is gone.
    await expect(messages(page)).toHaveText([text]);
    await expect(state(page)).toHaveAttribute('data-state', 'empty');
  }
  // Whoever asks again has read it.
  await setWebcam(page, { refuse: 'wait' });
  await clickGoLive(page);
  await expect(note(page)).toHaveText('Waiting for the webcam');
  await expect(messages(page)).toHaveCount(0);
  await page.evaluate(() => window.webcam.answer(['NotAllowedError']));
  await messages(page).click();
  await expect(messages(page)).toHaveCount(0);

  await setWebcam(page, { refuse: null });
  await clickGoLive(page);
  await expectFace(page);
});

test('offers nothing that the browser cannot do', async ({ page }) => {
  // Without https, and in a Firefox that hides itself from pages (privacy.resistFingerprinting).
  await page.addInitScript(() => Reflect.deleteProperty(window, 'VideoDecoder'));
  await page.goto('/');
  await expect(page.locator('#invite-note')).toHaveText(/^This browser cannot open videos or web/);
  const ways = await page.locator('.invite :is(button, label)').all();
  expect(ways).toHaveLength(2);
  for (const way of ways) await expect(way).toBeHidden();
});

test('never keeps a webcam on that nobody wants any more', async ({ page }) => {
  await useFakeAvatar(page);
  await goLive(page);
  await expect(list(page)).toHaveValue('webcam-0');
  await page.evaluate(() => window.webcam.plugIn('Third webcam'));
  const names = ['Front webcam', 'Second webcam', 'Third webcam'];
  await expect(list(page).locator('option')).toHaveText(names);
  await list(page).selectOption('Second webcam');
  await expect(list(page)).toHaveValue('webcam-1');
  await expectFace(page);
  await expect.poll(() => tracks(page)).toEqual(['ended', 'live']);
  // Its picture has another shape.
  const video = page.locator('#webcam video');
  const shape = () => video.evaluate((v) => v.clientWidth / v.clientHeight);
  await expect.poll(shape).toBeCloseTo(4 / 3, 1);
  const asked = await page.evaluate(() => window.webcam.asked);
  const wishes = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } };
  // No word about sound.
  expect(asked).toEqual([
    { video: wishes },
    { video: { ...wishes, deviceId: { exact: 'webcam-1' } } },
  ]);

  // Unplugged.
  await page.evaluate(() => window.webcam.unplug());
  const stopped =
    'The webcam has stopped. It was unplugged, switched off or is no longer allowed.';
  await expect(messages(page)).toHaveText([stopped]);
  await expect(state(page)).toHaveAttribute('data-state', 'empty');

  // Stopped before the browser has answered.
  await setWebcam(page, { refuse: 'wait' });
  await clickGoLive(page);
  await expect(note(page)).toHaveText('Waiting for the webcam');
  await page.getByRole('button', { name: 'Stop the webcam' }).click();
  await page.evaluate(() => window.webcam.answer());
  await expect.poll(() => tracks(page)).toEqual(['ended', 'ended', 'ended']);
  await expect(state(page)).toHaveAttribute('data-air', 'off');

  // Refused when nobody wants it any more: no news.
  await setWebcam(page, { refuse: 'wait' });
  await clickGoLive(page);
  await expect(note(page)).toHaveText('Waiting for the webcam');
  await page.getByRole('button', { name: 'Stop the webcam' }).click();
  await page.evaluate(() => window.webcam.answer(['NotAllowedError']));
  await page.waitForTimeout(300);
  await expect(messages(page)).toHaveCount(0);
  await expect(state(page)).toHaveAttribute('data-state', 'empty');
});
