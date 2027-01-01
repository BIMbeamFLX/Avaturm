import { readFile } from 'node:fs/promises';
import { type Download, expect, test } from '@playwright/test';
import { BLENDSHAPE_NAMES } from '../../src/track/blendshapes';
import { parseTrack, type TrackedFrame } from '../../src/track/format';
import { poseAngles } from '../../src/track/pose';
import { openStudio, waitUntilTracked } from './studio';
import { CLIP, CLIP_FRAMES, CLIP_SECONDS, makeRecording } from './synthetic-video';

for (const delegate of ['GPU', 'CPU'] as const) {
  test(`tracks a video and saves a valid track (${delegate})`, async ({ page, context }, info) => {
    const problems: string[] = [];
    page.on('pageerror', (e) => problems.push(e.message));
    await openStudio(page, [await makeRecording(context, 'anna.webm')], `?delegate=${delegate}`);
    await waitUntilTracked(page);
    await expect(page.locator('#heads li')).toContainText('Face tracked, 1 gap');
    await info.attach('page', { body: await page.screenshot(), contentType: 'image/png' });

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('#save').click(),
    ]);
    expect(download.suggestedFilename()).toBe('anna.track.json');
    const track = parseTrack(await readFile(await download.path(), 'utf8'));
    info.annotations.push({ type: 'delegate', description: track.tracker.delegate });
    expect(track.source).toMatchObject({
      name: 'anna.webm',
      width: CLIP.width,
      height: CLIP.height,
    });
    expect(track.source.durationS).toBeCloseTo(CLIP_SECONDS, 1);

    expect(track.frames).toHaveLength(CLIP_FRAMES);
    expect(track.frames.map((f) => f.t)).toEqual(
      track.frames.map((_, i) => expect.closeTo(i / CLIP.fps, 2)),
    );

    // Skip the frames around a cut, the tracker smooths over them.
    const segment = (name: string) => {
      const s = CLIP.segments.find((x) => x.name === name)!;
      return track.frames.filter((f) => f.t > s.from + 0.4 && f.t < s.to - 0.05);
    };
    const tracked = (name: string) => {
      const frames = segment(name);
      expect(
        frames.every((f) => f.w !== null),
        `face found in "${name}"`,
      ).toBe(true);
      return frames as TrackedFrame[];
    };
    const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
    const jaw = BLENDSHAPE_NAMES.indexOf('jawOpen');
    const jawOpen = (name: string) => mean(tracked(name).map((f) => f.w[jaw]!));
    const roll = (name: string) => mean(tracked(name).map((f) => poseAngles(f.q).roll));

    expect(jawOpen('jawOpen')).toBeGreaterThan(jawOpen('neutral') + 0.2);
    expect(roll('roll') - roll('neutral')).toBeGreaterThan(10);
    expect(roll('roll') - roll('neutral')).toBeLessThan(20);
    expect(segment('noFace').every((f) => f.w === null)).toBe(true);
    expect(problems).toEqual([]);
  });
}

test('tracks a speaker on a transparent background', async ({ page, context }) => {
  await openStudio(page, [await makeRecording(context, 'anna.webm', 140, true)]);
  await waitUntilTracked(page);
  // The gap is the end without a face. The last face does not shine through there.
  await expect(page.locator('#heads li')).toContainText('Face tracked, 1 gap');
});

test('shows the values of the moment and saves one track per speaker', async ({
  page,
  context,
}) => {
  const anna = await makeRecording(context, 'anna.webm');
  // Three of them, so that the tiles are narrower than the pictures.
  await openStudio(page, [anna, { ...anna, name: 'ben.webm' }, { ...anna, name: 'cleo.webm' }]);
  await waitUntilTracked(page);

  // The mouth is open from 1 s to 2 s.
  await page.locator('#tab-face').click();
  const score = page.locator('#score');
  const { width } = (await score.boundingBox())!;
  const jaw = page.locator('[data-shape="jawOpen"]');
  const lookAt = (time: number) =>
    score.click({ position: { x: 14 + (width - 28) * (time / CLIP_SECONDS), y: 10 } });
  await lookAt(1.7);
  await expect.poll(async () => Number(await jaw.textContent())).toBeGreaterThan(0.3);
  await lookAt(0.7);
  await expect.poll(async () => Number(await jaw.textContent())).toBeLessThan(0.1);
  await lookAt(3.3);
  await expect(jaw).toHaveText('\u2013');

  // From 2 s to 3 s the head is further to the right. The tile follows it.
  const moved = () =>
    page
      .locator('.frame')
      .first()
      .evaluate((e) => new DOMMatrix((e as HTMLElement).style.transform).e);
  const before = await moved();
  await lookAt(2.7);
  await expect.poll(moved).toBeLessThan(before - 50);

  const downloads: Download[] = [];
  page.on('download', (d) => downloads.push(d));
  await page.locator('#save').click();
  await expect
    .poll(() => downloads.map((d) => d.suggestedFilename()).sort())
    .toEqual(['anna.track.json', 'ben.track.json', 'cleo.track.json']);
});

test('says so when a file is not a video', async ({ page, context }) => {
  const notes = { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') };
  await page.goto('/');
  await page.locator('#files').setInputFiles([notes]);
  await expect(page.locator('#messages')).toContainText(
    'notes.txt was not added. It is not a video.',
  );
  await expect(page.locator('#invite-note')).toBeVisible();

  // The good ones are added all the same.
  const anna = await makeRecording(context, 'anna.webm');
  await page.locator('#files').setInputFiles([notes, anna]);
  await expect(page.locator('#heads li')).toHaveCount(1);
});
