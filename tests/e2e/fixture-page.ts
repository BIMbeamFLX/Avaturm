import type { BrowserContext, Page } from '@playwright/test';

/** An empty page that can load Mediabunny to write or read files. `a.video` is this file. */
export async function openFixture(context: BrowserContext, file?: Buffer): Promise<Page> {
  const page = await context.newPage();
  await page.route('**/__fixture/**', (route) => {
    const name = route.request().url().split('/').at(-1);
    if (name === 'a.video') return route.fulfill({ body: file });
    return name === 'mediabunny.js'
      ? route.fulfill({
          path: 'node_modules/mediabunny/dist/bundles/mediabunny.min.mjs',
          contentType: 'text/javascript',
        })
      : route.fulfill({ body: '<!doctype html><title>fixture</title>', contentType: 'text/html' });
  });
  await page.goto('/__fixture/');
  return page;
}
