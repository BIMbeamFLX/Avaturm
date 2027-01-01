import { expect, type Page, test } from '@playwright/test';
import { pitchOf } from '../unit/signals';
import {
  exportAudio,
  openStudio,
  parseWav,
  playhead,
  readWav,
  savedFiles,
  withoutSaveDialog,
  withSaveDialog,
} from './studio';
import { CLIP_SECONDS, humAt, makeRecording, SOUND } from './synthetic-video';

const RATE = SOUND.rate;
/** One step of a 16-bit sample in the 24-bit export. */
const STEP = 256;

/** The largest difference between an export and what is expected, in 24-bit steps. */
function largestError(actual: Int32Array, expected: (n: number) => number): number {
  return actual.reduce((max, v, n) => Math.max(max, Math.abs(v - expected(n))), 0);
}

const onAir = (page: Page) => page.locator('body');

test('plays all speakers, seeks, and stops at the end', async ({ page, context }) => {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  const anna = await makeRecording(context, 'anna.webm');
  await openStudio(page, [anna, { ...anna, name: 'ben.webm' }]);
  await expect(page.locator('#total')).toHaveText('of 0:03');

  // A press counts, also when the page is drawn anew before it ends.
  await page.locator('#play').hover();
  await page.mouse.down();
  await page.keyboard.press('2');
  await expect(page.locator('#name')).toHaveValue('Ben');
  await page.mouse.up();
  await expect(onAir(page)).toHaveAttribute('data-air', 'on');
  await expect(page.locator('#sign')).toHaveText('On air');
  await expect.poll(() => playhead(page)).toBeGreaterThan(1);
  await page.keyboard.press(' ');
  await expect(onAir(page)).toHaveAttribute('data-air', 'off');

  await page.keyboard.press('End');
  await expect.poll(() => playhead(page)).toBe(4);
  await page.keyboard.press('Home');
  await expect.poll(() => playhead(page)).toBe(0);

  await page.keyboard.press(' ');
  await expect(onAir(page)).toHaveAttribute('data-air', 'on');
  await expect(onAir(page)).toHaveAttribute('data-air', 'off', { timeout: 10_000 });
  // The last sound is still on its way to the loudspeaker.
  await expect.poll(() => playhead(page)).toBe(4);
  expect(problems).toEqual([]);
});

test('exports natural voices as they were recorded', async ({ page, context }) => {
  await withoutSaveDialog(page);
  const anna = await makeRecording(context, 'anna.mkv', 140);
  const ben = await makeRecording(context, 'ben.mkv', 210);
  await openStudio(page, [anna, ben]);

  // One alone: every sample is the recorded one.
  await page.getByRole('button', { name: 'Mute Ben' }).click();
  await page.locator('#title').fill('Tower: talk 12');
  const download = await exportAudio(page);
  expect(download.suggestedFilename()).toBe('Tower talk 12.wav');
  const alone = await readWav(download);
  expect(alone.rate).toBe(RATE);
  expect(alone.channels).toHaveLength(2);
  expect(alone.channels[0]).toHaveLength(CLIP_SECONDS * RATE);
  for (const channel of alone.channels) {
    expect(largestError(channel, (n) => STEP * humAt(n, 140, SOUND))).toBe(0);
  }

  // Both, one of them started late: the sum, sample by sample.
  await page.getByRole('button', { name: 'Mute Ben' }).click();
  await page.locator('#heads').getByRole('button', { name: 'Select Ben' }).click();
  await page.locator('#tab-video').click();
  await page.locator('#offset').fill('1.25');
  await page.locator('#offset').press('Enter');
  await expect(page.locator('#total')).toHaveText('of 0:04');
  const [left] = (await readWav(await exportAudio(page))).channels;
  expect(left).toHaveLength((CLIP_SECONDS + 1.25) * RATE);
  const sum = (n: number) => humAt(n, 140, SOUND) + humAt(n - 1.25 * RATE, 210, SOUND);
  expect(largestError(left!, (n) => STEP * sum(n))).toBeLessThanOrEqual(1);
});

test('changes a voice without moving it', async ({ page, context }) => {
  await withoutSaveDialog(page);
  await openStudio(page, [await makeRecording(context, 'anna.webm', 140)]);
  const presets = page.locator('#presets');
  const pitch = page.locator('#bank').getByLabel('Pitch');
  await expect(presets.getByRole('radio', { name: 'Natural' })).toBeChecked();
  await presets.getByRole('radio', { name: 'Deep' }).click();
  await expect(presets.getByRole('radio', { name: 'Deep' })).toBeChecked();
  // The fader travels there by itself.
  await expect(pitch).toHaveValue('-4');

  const [left] = (await readWav(await exportAudio(page))).channels;
  expect(left!.length / RATE).toBeCloseTo(CLIP_SECONDS, 1);
  for (const [from, to] of SOUND.hums) {
    const expected = 140 * 2 ** (-4 / 12);
    expect(pitchOf(left!.slice((from + 0.15) * RATE, (to - 0.1) * RATE)) / expected).toBeCloseTo(
      1,
      1,
    );
    // It starts and ends when the lips do, also behind the sound that is lost.
    const loud = (t: number) => {
      const part = left!.slice(t * RATE, (t + 0.02) * RATE);
      return part.reduce((max, v) => Math.max(max, Math.abs(v)), 0) > 0.02 * 2 ** 23;
    };
    expect([from - 0.06, from + 0.04, to - 0.06, to + 0.04].map(loud)).toEqual([
      false,
      true,
      true,
      false,
    ]);
  }

  // A fader away from the preset: none is chosen. A double click brings the fader home.
  await pitch.focus();
  await page.keyboard.press('ArrowUp');
  await expect(presets.getByRole('radio', { checked: true })).toHaveCount(0);
  await pitch.dblclick();
  await expect(pitch).toHaveValue('0');
});

test('lets the original through while the button is held', async ({ page, context }) => {
  await openStudio(page, [await makeRecording(context, 'anna.webm')]);
  await page.getByRole('radio', { name: 'Robot' }).click();
  const button = page.locator('#original');
  const robot = page.locator('#bank').getByLabel('Robot');
  await expect(robot).toHaveValue('1');
  await button.hover();
  await page.mouse.down();
  await expect(button).toHaveText('This is the original');
  await expect(robot).toHaveValue('0');
  await page.mouse.up();
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  await expect(robot).toHaveValue('1');
});

test('writes to the place the user has chosen', async ({ page, context, browserName }) => {
  test.skip(browserName !== 'chromium', 'Only Chromium has the dialog.');
  await withSaveDialog(page);
  await openStudio(page, [await makeRecording(context, 'anna.mkv', 140)]);
  await page.locator('#export').click();
  const read = () =>
    page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const file = await (
        await root.getFileHandle('Untitled episode.wav', { create: true })
      ).getFile();
      const bytes = new Uint8Array(await file.arrayBuffer());
      let text = '';
      for (let i = 0; i < bytes.length; i += 0x8000) {
        text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      return btoa(text);
    });
  await expect.poll(async () => (await read()).length, { timeout: 15_000 }).toBeGreaterThan(1000);
  const [left] = parseWav(Buffer.from(await read(), 'base64')).channels;
  expect(largestError(left!, (n) => STEP * humAt(n, 140, SOUND))).toBe(0);
});

test('cancels an export and takes speakers off the table', async ({
  page,
  context,
  browserName,
}) => {
  await withSaveDialog(page);
  await openStudio(page, [await makeRecording(context, 'anna.webm')]);
  // Hours of silence before the voice, so there is time to change one's mind.
  await page.locator('#tab-video').click();
  await page.locator('#offset').fill('40000');
  await page.locator('#offset').press('Enter');
  const button = page.locator('#export');
  await button.click();
  await expect(button).toHaveText(/Cancel, \d+ %/);
  if (browserName === 'chromium') expect(await savedFiles(page)).toEqual(['Untitled episode.wav']);
  await button.click();
  await expect(button).toHaveText('Export audio');
  await expect(page.locator('#messages')).toBeEmpty();
  // The place that was chosen is as empty as before.
  if (browserName === 'chromium') {
    await expect.poll(() => savedFiles(page), { timeout: 15_000 }).toEqual([]);
  }

  page.on('dialog', (dialog) => dialog.accept());
  await page.locator('#remove').click();
  await expect(page.locator('body')).toHaveAttribute('data-state', 'empty');
});

test('goes on with the keys after typing and after the mouse', async ({ page, context }) => {
  const anna = await makeRecording(context, 'anna.webm');
  await page.goto('/');
  // Files that arrive do not disturb whoever writes the title.
  const title = page.locator('#title');
  await title.focus();
  await page.locator('#files').setInputFiles([anna, { ...anna, name: 'ben.webm' }]);
  await expect(page.locator('#heads li')).toHaveCount(2);
  await expect(title).toBeFocused();
  await page.keyboard.type('12 songs');
  await page.keyboard.press('Enter');
  await expect(title).toHaveValue('12 songs');

  const name = page.locator('#name');
  await page.keyboard.press('2');
  await expect(name).toHaveValue('Ben');
  await page.locator('#tab-video').click();
  await page.locator('#offset').fill('1');
  await page.keyboard.press('Enter');
  await page.keyboard.press('1');
  await expect(name).toHaveValue('Anna');
  await name.fill('Anna K');
  await page.keyboard.press('Enter');
  await page.keyboard.press('m');
  await expect(page.getByRole('button', { name: 'Mute Anna K' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.keyboard.press('2');
  await expect(page.locator('#offset')).toHaveValue('1');

  // The keys go to the next speaker while the caps are still on their way there.
  await page.locator('#tab-voice').click();
  await page.getByRole('radio', { name: 'Giant' }).click();
  const pitch = page.locator('#bank').getByLabel('Pitch');
  await expect(pitch).toHaveValue('-8');
  await pitch.focus();
  await page.keyboard.press('1');
  await expect(name).toHaveValue('Anna K');
  await page.keyboard.press('ArrowUp');
  await expect(pitch).toHaveValue('0.5');

  // The mouse has left a fader, the volume or the lines: the keys move the playhead and play.
  await page.keyboard.press('End');
  await expect.poll(() => playhead(page)).toBe(5);
  for (const slider of [pitch, page.locator('#volume')]) {
    await slider.click();
    const value = await slider.inputValue();
    await page.keyboard.press('Home');
    await expect.poll(() => playhead(page)).toBe(0);
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => playhead(page)).toBe(5);
    await expect(slider).toHaveValue(value);
  }
  await page.locator('#stage').getByText('Face lines').click();
  await expect(page.locator('#lines')).not.toBeChecked();
  await expect(page.locator('#lines')).not.toBeFocused();
  await page.keyboard.press(' ');
  await expect(onAir(page)).toHaveAttribute('data-air', 'on');
  await expect(page.locator('#lines')).not.toBeChecked();
});

test('turns the page when the playhead leaves the view', async ({ page, context }) => {
  await openStudio(page, [await makeRecording(context, 'anna.webm')]);
  await page.locator('#tab-video').click();
  const offset = page.locator('#offset');
  await offset.fill('20');
  await offset.press('Enter');
  await expect(page.locator('#total')).toHaveText('of 0:23');
  // No number, no change.
  await offset.fill('');
  await offset.press('Enter');
  await expect(offset).toHaveValue('20');

  for (let i = 0; i < 4; i++) await page.locator('#zoom-in').click();
  await page.locator('#play').click();
  await expect(onAir(page)).toHaveAttribute('data-air', 'on');
  // The edge shows what lies a little beyond the view.
  const score = page.locator('#score');
  const { width, height } = (await score.boundingBox())!;
  await score.click({ position: { x: width - 2, y: height / 2 } });
  const place = () =>
    page
      .locator('#playhead')
      .evaluate((mark) => new DOMMatrix(getComputedStyle(mark).transform).e + 12);
  await expect.poll(place).toBeLessThan(width / 2);
  expect(await place()).toBeGreaterThan(0);
});

test('removes one speaker at a time, and asks when a track would be lost', async ({
  page,
  context,
}) => {
  const anna = await makeRecording(context, 'anna.webm');
  const names = ['anna', 'ben', 'cem'];
  await openStudio(
    page,
    names.map((name) => ({ ...anna, name: `${name}.webm` })),
  );
  await page.locator('#tab-video').click();
  const heads = page.locator('#heads li');
  page.once('dialog', (dialog) => dialog.dismiss());
  await page.locator('#remove').click();
  await expect(heads).toHaveCount(3);
  page.on('dialog', (dialog) => dialog.accept());
  await page.locator('#remove').dblclick();
  await expect(heads).toHaveCount(2);
  await expect(heads.first()).toContainText('Ben');
});

test('keeps to four speakers when files arrive in a hurry', async ({ page, context }) => {
  const anna = await makeRecording(context, 'anna.webm');
  await page.goto('/');
  const files = page.locator('#files');
  await files.setInputFiles([anna, { ...anna, name: 'ben.webm' }]);
  const mute = page.getByRole('button', { name: 'Mute Anna' });
  await mute.focus();
  const others = ['cem', 'dora', 'emil', 'fay'].map((n) => ({ ...anna, name: `${n}.webm` }));
  await files.setInputFiles(others);
  await expect(page.locator('#messages')).toContainText('emil.webm and 1 more were not added.');
  const heads = page.locator('#heads li');
  await expect(heads).toHaveCount(4);
  const colours = await heads.evaluateAll((all) => all.map((h) => h.dataset.colour));
  expect(colours).toEqual(['0', '1', '2', '3']);
  // Whoever works with the keyboard keeps their place.
  await expect(mute).toBeFocused();
  await expect(page.locator('#add')).toBeHidden();
});
