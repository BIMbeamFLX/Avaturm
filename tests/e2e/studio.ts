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
async function press(page: Page, button: string): Promise<Download> {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator(button).dblclick(),
  ]);
  return download;
}
export const exportAudio = (page: Page) => press(page, '#export');
export const exportVideo = (page: Page) => press(page, '#export-video');

/** Chromium asks where to save, and a test cannot answer. Without the dialog it downloads. */
export async function withoutSaveDialog(page: Page): Promise<void> {
  await page.addInitScript(() => Reflect.deleteProperty(window, 'showSaveFilePicker'));
}

declare global {
  interface Window {
    /** What the last dialog has offered, and the name that was chosen in it. */
    offered?: { name: string; kinds: string[] };
    /** The ending that is chosen in the next dialogs, instead of the suggested one. */
    ending?: string;
  }
}

/** A file in private storage stands in for the place somebody chooses in the dialog of Chromium. */
export async function withSaveDialog(page: Page): Promise<void> {
  await page.addInitScript(() => {
    if (!window.showSaveFilePicker) return;
    window.showSaveFilePicker = async ({ suggestedName, types }) => {
      const name = window.ending
        ? suggestedName.replace(/\.[^.]+$/, window.ending)
        : suggestedName;
      window.offered = { name, kinds: types.flatMap(({ accept }) => Object.values(accept).flat()) };
      const root = await navigator.storage.getDirectory();
      const handle = await root.getFileHandle(name, { create: true });
      // A file that was there before is empty when the page gets it.
      await (await handle.createWritable()).close();
      return handle;
    };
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

/** What is in a file at that place. */
export async function savedFile(page: Page, name: string): Promise<Buffer> {
  const content = await page.evaluate(async (name) => {
    const root = await navigator.storage.getDirectory();
    const file = await (await root.getFileHandle(name)).getFile();
    return new Uint8Array(await file.arrayBuffer());
  }, name);
  return Buffer.from(content);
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
