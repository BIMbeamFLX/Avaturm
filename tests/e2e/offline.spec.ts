import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type BrowserContext, expect, test } from '@playwright/test';
import { makeSyntheticVideo } from './synthetic-video';

const FOREIGN = 'https://foreign.invalid/';

/** Record and block every request that leaves our origin, from pages and from workers. */
async function watchForeignRequests(context: BrowserContext, baseURL: string): Promise<string[]> {
  const foreign: string[] = [];
  const isForeign = (url: URL) =>
    /^(https?|wss?):$/.test(url.protocol) && url.origin !== new URL(baseURL).origin;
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
    const buffer = await makeSyntheticVideo(context);
    // The worker's policy comes from its response header, bypassCSP does not cover it.
    await context.route('**/assets/worker-*.js', async (route) => {
      const response = await route.fetch();
      const headers = response.headers();
      delete headers['content-security-policy'];
      await route.fulfill({ response, headers });
    });
    const foreign = await watchForeignRequests(context, baseURL!);

    await page.goto('/');
    await page.locator('#file').setInputFiles({ name: 'a.webm', mimeType: 'video/webm', buffer });
    await expect(page.locator('body')).toHaveAttribute('data-state', 'done', { timeout: 45_000 });
    expect(foreign).toEqual([]);
  });

  test('the check notices a foreign request from page and worker', async ({ page, context, baseURL }) => {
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

test('the policy blocks foreign requests in page and worker', async ({ page, request }) => {
  await page.goto('/');
  const blocked = await page.evaluate(
    (url) =>
      new Promise<string>((resolve) => {
        document.addEventListener('securitypolicyviolation', (e) => resolve(e.effectiveDirective));
        fetch(url).catch(() => {});
      }),
    FOREIGN,
  );
  expect(blocked).toBe('connect-src');

  const assets = await readdir('dist/assets');
  const worker = assets.find((name) => /^worker-.*\.js$/.test(name));
  const response = await request.get(`/assets/${worker}`);
  expect(response.headers()['content-security-policy']).toContain("connect-src 'self'");
});

test('the build contains no known telemetry or CDN address', async () => {
  const known =
    /odml\.pa\.googleapis|play\.googleapis|google-analytics|googletagmanager|gstatic|jsdelivr|unpkg|cdnjs|sentry\.io/;
  const files = await readdir('dist', { recursive: true });
  const text = files.filter((name) => /\.(js|html|css|wasm)$/.test(name));
  expect(text.length).toBeGreaterThan(4);
  for (const name of text) {
    const found = known.exec(await readFile(join('dist', name), 'latin1'));
    expect(found?.[0], name).toBeUndefined();
  }
});
