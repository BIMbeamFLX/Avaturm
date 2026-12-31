import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { BLENDSHAPE_NAMES } from '../../src/track/blendshapes';
import { parseTrack, type TrackedFrame } from '../../src/track/format';
import { poseAngles } from '../../src/track/pose';
import { CLIP, CLIP_FRAMES, makeSyntheticVideo } from './synthetic-video';

for (const delegate of ['GPU', 'CPU'] as const) {
  test(`tracks a video and saves a valid track (${delegate})`, async ({ page, context }, info) => {
    const buffer = await makeSyntheticVideo(context);
    const problems: string[] = [];
    page.on('pageerror', (e) => problems.push(e.message));

    await page.goto(`/?delegate=${delegate}`);
    await page.locator('#file').setInputFiles({ name: 'anna.webm', mimeType: 'video/webm', buffer });
    await expect(page.locator('body')).toHaveAttribute('data-state', 'done', { timeout: 45_000 });
    await info.attach('page', { body: await page.screenshot(), contentType: 'image/png' });
    info.annotations.push({
      type: 'result',
      description: `${await page.locator('body').getAttribute('data-delegate')}: ${await page.locator('#status').textContent()}`,
    });

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('#save').click(),
    ]);
    expect(download.suggestedFilename()).toBe('anna.track.json');
    const track = parseTrack(await readFile(await download.path(), 'utf8'));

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
      expect(frames.every((f) => f.w !== null), `face found in "${name}"`).toBe(true);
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

test('says so when the file is not a video', async ({ page }) => {
  await page.goto('/');
  await page
    .locator('#file')
    .setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
  await expect(page.locator('#status')).toHaveText('This file is not a supported video format.');
  await expect(page.locator('#drop')).toBeVisible();
});
