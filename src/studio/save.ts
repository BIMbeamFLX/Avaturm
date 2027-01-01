import type { ExportJob, ExportMessage } from '../audio/export-worker';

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

const TEMPORARY = 'export.wav';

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
 * Mix the voices into a WAV file. Chromium asks where to put it and writes straight to that place.
 * Firefox writes to its private storage and hands over the finished file as a download. Returns
 * true when a copy stays there: nobody tells when the browser has read it.
 * Must start with a click. Rejects with an AbortError when the dialog or the export is cancelled.
 */
export async function exportAudio(
  job: Omit<ExportJob, 'handle'>,
  name: string,
  signal: AbortSignal,
  onprogress: (done: number) => void,
): Promise<boolean> {
  if (window.showSaveFilePicker) {
    const handle = await window.showSaveFilePicker({
      suggestedName: name,
      types: [{ description: 'WAV audio', accept: { 'audio/wav': ['.wav'] } }],
    });
    try {
      await runExport({ ...job, handle }, signal, onprogress);
    } catch (e) {
      void removeEmpty(handle);
      throw e;
    }
    return false;
  }
  const handle = await temporaryFile();
  const data = await runExport({ ...job, handle }, signal, onprogress);
  const content = handle ? await handle.getFile() : new Blob(data ? [data] : []);
  download(new Blob([content], { type: 'audio/wav' }), name);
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
  const { promise, resolve, reject } = Promise.withResolvers<ArrayBuffer | undefined>();
  const worker = new Worker(new URL('../audio/export-worker.ts', import.meta.url), {
    type: 'module',
  });
  signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  worker.onerror = (e) => reject(new Error(e.message || 'The export stopped.'));
  worker.onmessage = ({ data }: MessageEvent<ExportMessage>) => {
    if (data.type === 'progress') onprogress(data.done);
    else if (data.type === 'done') resolve(data.data);
    else reject(new Error(data.message));
  };
  worker.postMessage(job);
  return promise.finally(() => worker.terminate());
}
