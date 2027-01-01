import { readFile } from 'node:fs/promises';
import { type Download, expect, type Page } from '@playwright/test';
import type { Recording } from './synthetic-video';

/** Open the studio with these recordings on the table. */
export async function openStudio(page: Page, recordings: Recording[], query = ''): Promise<void> {
  await page.goto(`/${query}`);
  await page.locator('#files').setInputFiles(recordings);
  await expect(page.locator('#heads li')).toHaveCount(recordings.length);
}

/** Takes seconds, but a minute in the GPU mode on a computer without a graphics card. */
export async function waitUntilTracked(page: Page): Promise<void> {
  await expect(page.locator('#save')).toHaveText('Save face tracks', { timeout: 100_000 });
}

/** Seconds at which the playhead stands. */
export async function playhead(page: Page): Promise<number> {
  return Number(await page.locator('#score').getAttribute('aria-valuenow'));
}

/**
 * Start an export in a browser that has no dialog for the place, and take what it downloads.
 * With a double click, as some people do. That must not cancel it at once.
 */
export async function exportAudio(page: Page): Promise<Download> {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#export').dblclick(),
  ]);
  return download;
}

/** Chromium asks where to save, and a test cannot answer. Without the dialog it downloads. */
export async function withoutSaveDialog(page: Page): Promise<void> {
  await page.addInitScript(() => Reflect.deleteProperty(window, 'showSaveFilePicker'));
}

/** A file in private storage stands in for the place somebody chooses in the dialog of Chromium. */
export async function withSaveDialog(page: Page): Promise<void> {
  await page.addInitScript(() => {
    if (!window.showSaveFilePicker) return;
    window.showSaveFilePicker = async ({ suggestedName }) =>
      (await navigator.storage.getDirectory()).getFileHandle(suggestedName, { create: true });
  });
}

/** What lies at that place. */
export async function savedFiles(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const names: string[] = [];
    for await (const name of (await navigator.storage.getDirectory()).keys()) names.push(name);
    return names.filter((name) => !name.endsWith('.crswap'));
  });
}

export interface Wav {
  rate: number;
  /** One array per channel, 24-bit integers. */
  channels: Int32Array[];
}

export function parseWav(file: Buffer): Wav {
  expect(file.toString('latin1', 0, 4)).toBe('RIFF');
  let rate = 0;
  let count = 0;
  for (let at = 12; at < file.length; ) {
    const [name, size] = [file.toString('latin1', at, at + 4), file.readUInt32LE(at + 4)];
    const body = at + 8;
    if (name === 'fmt ') {
      count = file.readUInt16LE(body + 2);
      rate = file.readUInt32LE(body + 4);
      expect(file.readUInt16LE(body + 14), 'bits per sample').toBe(24);
    }
    if (name === 'data') {
      const frames = size / (3 * count);
      const channel = (c: number) =>
        Int32Array.from({ length: frames }, (_, n) =>
          file.readIntLE(body + 3 * (n * count + c), 3),
        );
      return { rate, channels: Array.from({ length: count }, (_, c) => channel(c)) };
    }
    at = body + size + (size % 2);
  }
  throw new Error('The file has no sound.');
}

export async function readWav(download: Download): Promise<Wav> {
  return parseWav(await readFile(await download.path()));
}
