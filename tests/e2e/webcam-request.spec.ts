import { expect, test } from '@playwright/test';

// The other tests replace the request for a webcam. Here each browser answers it itself, with the
// webcam that it has for tests. It shows no face.
test.use({
  launchOptions: [
    async ({ browserName }, use) => {
      await use(
        browserName === 'firefox'
          ? {
              firefoxUserPrefs: {
                'media.navigator.streams.fake': true,
                'media.navigator.permission.disabled': true,
              },
            }
          : // With the graphics card of one laptop, the process for the webcam crashed in every fifth
            // start, without the app, too.
            { args: ['--use-fake-device-for-media-stream', '--disable-gpu'] },
      );
    },
    { scope: 'worker' },
  ],
});

test('shows the webcam that the browser hands over', async ({ page, context, browserName }) => {
  // Firefox has no permission that a test could grant. There, the settings above are enough.
  if (browserName === 'chromium') await context.grantPermissions(['camera']);
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  await page.goto('/');
  await page.getByRole('button', { name: 'Go live with your webcam' }).click();
  await expect(page.locator('#live-note')).toHaveText('No face right now', { timeout: 20_000 });
  await expect(page.locator('#live-sign')).toHaveText('On air');
  await expect(page.locator('#pace')).not.toBeEmpty();
  const list = page.getByRole('combobox', { name: 'Webcam' });
  expect(await list.locator('option:checked').innerText()).not.toBe('');

  const video = page.locator('#webcam video');
  const shown = () => video.evaluate((v: HTMLVideoElement) => v.videoWidth * v.videoHeight);
  expect(await shown()).toBeGreaterThan(0);
  const track = await video.evaluateHandle(
    (v: HTMLVideoElement) => (v.srcObject as MediaStream).getTracks()[0]!,
  );
  await page.getByRole('button', { name: 'Stop the webcam' }).click();
  expect(await track.evaluate(({ readyState }) => readyState)).toBe('ended');
  expect(problems).toEqual([]);
});

test('says how to allow a webcam that was denied', async ({ page, context, browserName }) => {
  test.skip(browserName === 'firefox', 'Playwright cannot deny permissions in Firefox.');
  await context.grantPermissions([]);
  await page.goto('/');
  await page.getByRole('button', { name: 'Go live with your webcam' }).click();
  await expect(page.locator('#messages button')).toHaveText(/^The browser may not use the web/);
  await expect(page.locator('body')).toHaveAttribute('data-state', 'empty');
});
