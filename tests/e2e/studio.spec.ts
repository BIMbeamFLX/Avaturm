import { expect, type Page, test } from '@playwright/test';
import { exportAudio, openStudio, parseWav, playhead, readWav, withoutSaveDialog } from './studio';
import { CLIP_SECONDS, humAt, makeRecording, SOUND } from './synthetic-video';

const RATE = SOUND.rate;
/** One step of a 16-bit sample in the 24-bit export. */
const STEP = 256;

/** The largest difference between an export and what is expected, in 24-bit steps. */
function largestError(actual: Int32Array, expected: (n: number) => number): number {
  return actual.reduce((max, v, n) => Math.max(max, Math.abs(v - expected(n))), 0);
}

/** Pitch of a voice between two moments, from the distance of its repetitions. */
function pitchOf(sound: Int32Array, from: number, to: number): number {
  const part = sound.slice(from * RATE, to * RATE);
  const alike = (lag: number) => {
    let sum = 0;
    for (let i = 0; i + 1000 < part.length; i++) sum += part[i]! * part[i + lag]!;
    return sum;
  };
  let best = 60;
  // 48 Hz to 800 Hz, the shortest of nearly equal ones.
  for (let lag = 61; lag < 1000; lag++) if (alike(lag) > alike(best) * 1.03) best = lag;
  return RATE / best;
}

const onAir = (page: Page) => page.locator('body');

test('plays all speakers, seeks, and stops at the end', async ({ page, context }) => {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  const anna = await makeRecording(context, 'anna.webm');
  await openStudio(page, [anna, { ...anna, name: 'ben.webm' }]);
  await expect(page.locator('#total')).toHaveText('of 0:03');

  await page.locator('#play').click();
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
  expect(await playhead(page)).toBe(4);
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
  await openStudio(page, [await makeRecording(context, 'anna.mkv', 140)]);
  const presets = page.locator('#presets');
  const pitch = page.locator('#bank').getByLabel('Pitch');
  await expect(presets.getByRole('radio', { name: 'Natural' })).toBeChecked();
  await presets.getByRole('radio', { name: 'Deep' }).click();
  await expect(presets.getByRole('radio', { name: 'Deep' })).toBeChecked();
  // The fader travels there by itself.
  await expect(pitch).toHaveValue('-4');

  const [left] = (await readWav(await exportAudio(page))).channels;
  expect(left).toHaveLength(CLIP_SECONDS * RATE);
  for (const [from, to] of SOUND.hums) {
    const expected = 140 * 2 ** (-4 / 12);
    expect(pitchOf(left!, from + 0.15, to - 0.1) / expected).toBeCloseTo(1, 1);
    // It starts and ends when the lips do.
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
  // The dialog itself cannot be used in a test. A file in private storage stands in for the choice.
  await page.addInitScript(() => {
    window.showSaveFilePicker = async ({ suggestedName }) =>
      (await navigator.storage.getDirectory()).getFileHandle(suggestedName, { create: true });
  });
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

test('cancels an export and takes speakers off the table', async ({ page, context }) => {
  await withoutSaveDialog(page);
  await openStudio(page, [await makeRecording(context, 'anna.webm')]);
  // Hours of silence before the voice, so there is time to change one's mind.
  await page.locator('#tab-video').click();
  await page.locator('#offset').fill('40000');
  await page.locator('#offset').press('Enter');
  const button = page.locator('#export');
  await button.click();
  await expect(button).toHaveText(/Cancel, \d+ %/);
  await button.click();
  await expect(button).toHaveText('Export audio');
  await expect(page.locator('#messages')).toBeEmpty();

  page.on('dialog', (dialog) => dialog.accept());
  await page.locator('#remove').click();
  await expect(page.locator('body')).toHaveAttribute('data-state', 'empty');
});

test('keeps to four speakers when files arrive in a hurry', async ({ page, context }) => {
  const anna = await makeRecording(context, 'anna.webm');
  await page.goto('/');
  const files = page.locator('#files');
  await files.setInputFiles([anna, { ...anna, name: 'ben.webm' }]);
  const others = ['cem', 'dora', 'emil', 'fay'].map((n) => ({ ...anna, name: `${n}.webm` }));
  await files.setInputFiles(others);
  await expect(page.locator('#messages')).toContainText('emil.webm and 1 more were not added.');
  const heads = page.locator('#heads li');
  await expect(heads).toHaveCount(4);
  const colours = await heads.evaluateAll((all) => all.map((h) => h.dataset.colour));
  expect(colours).toEqual(['0', '1', '2', '3']);
  await expect(page.locator('#add')).toBeHidden();
});
