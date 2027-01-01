import type { ExportJob, ExportMessage, Kind } from '../export/export-worker';
import { videoKinds } from '../export/formats';
import type { Actor } from '../export/scene';
import { drawStill, tiles } from '../export/still';
import { stayAwake } from './awake';

/** Chromium only, so TypeScript does not know them. */
declare global {
  interface FileSystemFileHandle {
    remove?: () => Promise<void>;
  }
  interface Window {
    showSaveFilePicker?: (options: {
      suggestedName: string;
      types: { description: string; accept: Record<string, string[]> }[];
    }) => Promise<FileSystemFileHandle>;
  }
}

/** Videos lie there under this name, too. Nobody sees it. */
const TEMPORARY = 'export.wav';

const KINDS: Record<Kind, { description: string; mime: string }> = {
  wav: { description: 'WAV audio', mime: 'audio/wav' },
  webm: { description: 'WebM video', mime: 'video/webm' },
  mp4: { description: 'MP4 video', mime: 'video/mp4' },
};

export interface Episode extends Pick<ExportJob, 'voices' | 'length'> {
  /** Who is seen, from left to right. Without them it is a sound file. */
  cast?: Actor[];
}

/** Hand a file to the browser's downloads. */
export function download(content: Blob, name: string): void {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(content);
  link.download = name;
  link.click();
  // The browser reads the content after the click.
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

/** A name every file system accepts. */
export function fileName(title: string, ending: string): string {
  const clean = title.replace(/[\\/:*?"<>|\p{Cc}]+/gu, ' ').replace(/\s+/g, ' ');
  return `${clean.replace(/^[ .]+|[ .]+$/g, '') || 'Untitled episode'}${ending}`;
}

/**
 * Make one file of the episode. Chromium asks where to put it, writes beside that place and puts the
 * file there at the end. Firefox writes to its private storage and hands over the finished file as a
 * download. Returns true when a copy stays there: nobody tells when the browser has read it.
 * Must start with a click. Rejects with an AbortError when the dialog or the export is cancelled.
 */
export async function exportEpisode(
  { voices, length, cast }: Episode,
  title: string,
  signal: AbortSignal,
  onprogress: (done: number) => void,
): Promise<boolean> {
  // Without a dialog, the press has to show at once. Firefox first tries to encode a picture.
  if (!window.showSaveFilePicker) onprogress(0);
  const kinds: Kind[] = cast ? await videoKinds() : ['wav'];
  const [kind] = kinds;
  if (!kind) {
    throw new Error('This browser cannot make videos. Use a current Chrome, Edge or Firefox.');
  }
  const scene = cast && {
    ...drawStill(cast),
    cast: tiles(cast.length).map((box, i) => ({ ...cast[i]!, box })),
  };
  const job = { kind, voices, length, scene };
  const name = fileName(title, `.${kind}`);
  if (window.showSaveFilePicker) {
    const handle = await window.showSaveFilePicker({
      suggestedName: name,
      types: kinds.map((k) => ({
        description: KINDS[k].description,
        accept: { [KINDS[k].mime]: [`.${k}`] },
      })),
    });
    try {
      // The ending is all that the browser tells about the choice.
      const isNamed = (k: Kind) => handle.name.toLowerCase().endsWith(`.${k}`);
      const chosen = kinds.find(isNamed) ?? kind;
      if (cast && chosen !== 'mp4' && isNamed('mp4')) {
        throw new Error('This browser cannot make MP4 files. Choose a name that ends in .webm.');
      }
      await runExport({ ...job, kind: chosen, handle }, signal, onprogress);
    } catch (e) {
      void removeEmpty(handle);
      throw e;
    }
    return false;
  }
  const handle = await temporaryFile();
  const data = await runExport({ ...job, handle }, signal, onprogress);
  const content = handle ? await handle.getFile() : new Blob(data ? [data] : []);
  download(new Blob([content], { type: KINDS[kind].mime }), name);
  return handle !== undefined;
}

/** The dialog has created the file already. Nobody should take an empty one for the episode. */
async function removeEmpty(handle: FileSystemFileHandle): Promise<void> {
  // The browser holds the file until the last write of the stopped worker has reached the disk.
  for (let pause = 50; pause < 20_000; pause *= 2) {
    await new Promise((resolve) => setTimeout(resolve, pause));
    try {
      if ((await handle.getFile()).size === 0) await handle.remove?.();
      return;
    } catch {
      // Once more.
    }
  }
}

/** Private windows of Firefox have no storage. The file is then built in memory. */
async function temporaryFile(): Promise<FileSystemFileHandle | undefined> {
  try {
    const root = await navigator.storage.getDirectory();
    return await root.getFileHandle(TEMPORARY, { create: true });
  } catch {
    return undefined;
  }
}

/** Remove what the last export has left in the private storage. */
export async function clearTemporaryFile(): Promise<void> {
  try {
    await (await navigator.storage.getDirectory()).removeEntry(TEMPORARY);
  } catch {
    // There was none.
  }
}

function runExport(
  job: ExportJob,
  signal: AbortSignal,
  onprogress: (done: number) => void,
): Promise<ArrayBuffer | undefined> {
  signal.throwIfAborted();
  const { promise, resolve, reject } = Promise.withResolvers<ArrayBuffer | undefined>();
  const worker = new Worker(new URL('../export/export-worker.ts', import.meta.url), {
    type: 'module',
  });
  const rest = stayAwake();
  onprogress(0);
  signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  worker.onerror = (e) => reject(new Error(e.message || 'The export stopped.'));
  worker.onmessage = ({ data }: MessageEvent<ExportMessage>) => {
    if (data.type === 'progress') onprogress(data.done);
    else if (data.type === 'done') resolve(data.data);
    else reject(new Error(data.message));
  };
  worker.postMessage(job);
  return promise.finally(() => {
    worker.terminate();
    rest();
  });
}
