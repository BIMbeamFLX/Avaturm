import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type BrowserContext, expect, test } from '@playwright/test';
import {
  exportAudio,
  exportVideo,
  openStudio,
  playhead,
  waitUntilTracked,
  withoutSaveDialog,
} from './studio';
import { makeRecording } from './synthetic-video';
import { plugInWebcam } from './webcam';

const FOREIGN = 'https://foreign.invalid/';
const POLICY = 'content-security-policy';

/** Record and block every request that leaves our origin, from pages and from workers. */
async function watchForeignRequests(context: BrowserContext, baseURL: string): Promise<string[]> {
  const foreign: string[] = [];
  const isForeign = (url: URL) =>
    /^https?:$/.test(url.protocol) && url.origin !== new URL(baseURL).origin;
  await context.route(isForeign, async (route) => {
    foreign.push(route.request().url());
    await route.abort();
  });
  return foreign;
}

// The policy is off here on purpose: it would block a request before we could see it.
test.describe('without the policy as a safety net', () => {
  test.use({ bypassCSP: true });

  test('a full run asks no other origin for anything', async ({ page, context, baseURL }) => {
    await withoutSaveDialog(page);
    await plugInWebcam(page);
    const anna = await makeRecording(context, 'anna.webm');
    // A worker has the policy of its own response, bypassCSP does not cover it.
    const scripts = new Set<string>();
    await context.route('**/assets/*.js', async (route) => {
      const response = await route.fetch();
      const headers = response.headers();
      delete headers[POLICY];
      scripts.add(new URL(route.request().url()).pathname.replace(/^.*\/|-.{8}\.js$/g, ''));
      await route.fulfill({ response, headers });
    });
    const foreign = await watchForeignRequests(context, baseURL!);

    await openStudio(page, [anna]);
    await page.getByRole('radio', { name: 'Cathedral' }).click();
    await page.locator('#play').click();
    // The first sound of a cold browser can take a while.
    await expect.poll(() => playhead(page), { timeout: 20_000 }).toBeGreaterThan(1);
    await exportAudio(page);
    await page.keyboard.press('a');
    await expect(page.locator('.puppet')).toBeVisible();
    await waitUntilTracked(page);
    await page.locator('#save').click();
    await exportVideo(page);
    await page.getByRole('button', { name: 'Webcam', exact: true }).click();
    await expect(page.locator('#pace')).toContainText('ms in the page', { timeout: 20_000 });
    // Every worker has run. Chromium does not show the audio worklet here, but that one has no
    // way to ask for anything: no fetch, no sockets, and the policy covers its imports.
    expect([...scripts]).toEqual(
      expect.arrayContaining([
        'worker',
        'feed-worker',
        'waveform-worker',
        'picture-worker',
        'export-worker',
        'scene',
        'live-worker',
        'avatar',
      ]),
    );
    // Whoever reports home may do so late, or when the page is left.
    await page.goto('about:blank');
    await page.waitForTimeout(1000);
    expect(foreign).toEqual([]);
  });

  test('the check notices a foreign request from page and worker', async ({
    page,
    context,
    baseURL,
  }) => {
    await context.route('**/__probe-worker.js', (route) =>
      route.fulfill({
        contentType: 'text/javascript',
        body: `fetch('${FOREIGN}worker').catch(() => {}).finally(() => postMessage('sent'));`,
      }),
    );
    const foreign = await watchForeignRequests(context, baseURL!);
    await page.goto('/');
    await page.evaluate(async (url) => {
      await fetch(`${url}page`).catch(() => {});
      await new Promise((resolve) => {
        new Worker('/__probe-worker.js', { type: 'module' }).onmessage = resolve;
      });
    }, FOREIGN);
    expect(foreign.sort()).toEqual([`${FOREIGN}page`, `${FOREIGN}worker`]);
  });
});

test('the policy blocks foreign requests in page and workers', async ({ page, request }) => {
  await page.goto('/');
  const blocked = await page.evaluate((url) => {
    const ask = (to: string) =>
      new Promise<string>((resolve) => {
        addEventListener('securitypolicyviolation', (e) => resolve(e.effectiveDirective));
        fetch(to).catch(() => {});
      });
    // A worker made from a blob has the policy of the page.
    const code = new Blob([`(${ask})('${url}').then(postMessage)`]);
    const helper = new Worker(URL.createObjectURL(code));
    const helped = new Promise<string>((resolve) => {
      helper.onmessage = ({ data }) => resolve(data);
    });
    return Promise.all([ask(url), helped]);
  }, FOREIGN);
  expect(blocked).toEqual(['connect-src', 'connect-src']);

  // All others have that of their own file.
  const scripts = (await readdir('dist/assets')).filter((name) => name.endsWith('.js'));
  expect(scripts.length).toBeGreaterThan(5);
  for (const name of scripts) {
    const response = await request.get(`/assets/${name}`);
    expect(response.headers()[POLICY], name).toContain("connect-src 'self'");
  }
});

test('the build contains no known telemetry or CDN address, and no sockets', async () => {
  // The first test does not see sockets, so there must be none.
  const known =
    /odml\.pa\.googleapis|play\.googleapis|google-analytics|googletagmanager|gstatic|jsdelivr|unpkg|cdnjs|sentry\.io|WebSocket|WebTransport|RTCPeerConnection/;
  const files = await readdir('dist', { recursive: true });
  const text = files.filter((name) => /\.(js|html|css|wasm)$/.test(name));
  expect(text.length).toBeGreaterThan(4);
  for (const name of text) {
    const found = known.exec(await readFile(join('dist', name), 'latin1'));
    expect(found?.[0], name).toBeUndefined();
  }
});
