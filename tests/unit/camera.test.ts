import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cameraProblem, listCameras, openCamera } from '../../src/live/camera';

/** A browser with two webcams. Returns what it is asked for. */
function browser() {
  const asked: MediaStreamConstraints[] = [];
  const mediaDevices = {
    getUserMedia: async (constraints: MediaStreamConstraints) => {
      asked.push(constraints);
      return 'stream';
    },
    enumerateDevices: async () => [
      { kind: 'audioinput', deviceId: 'mic', label: 'Microphone' },
      { kind: 'videoinput', deviceId: 'a', label: 'Front webcam' },
      { kind: 'videoinput', deviceId: 'b', label: '' },
    ],
  };
  vi.stubGlobal('navigator', { mediaDevices });
  return asked;
}
afterEach(() => vi.unstubAllGlobals());

describe('openCamera', () => {
  const wishes = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } };

  it('asks for a picture without sound, and only wishes for a size', async () => {
    const asked = browser();
    expect(await openCamera()).toBe('stream');
    expect(asked).toEqual([{ video: wishes }]);
  });

  it('insists on the webcam that was chosen', async () => {
    const asked = browser();
    await openCamera('b');
    expect(asked).toEqual([{ video: { ...wishes, deviceId: { exact: 'b' } } }]);
  });
});

describe('cameraProblem', () => {
  const textFor = (name: string) => cameraProblem(Object.assign(new Error('In English'), { name }));
  const spec = readFileSync('docs/live-mode.md', 'utf8');
  const rows = [...spec.matchAll(/\| (`\w+Error`.*?) \| `(.+)` \|/g)];
  const texts = rows.flatMap(([, names, text]) =>
    names!.match(/\w+Error/g)!.map((name): [string, string] => [name, text!]),
  );

  it.each(texts)('says about %s what the spec says', (name, text) => {
    expect(textFor(name)).toBe(text);
  });

  it('does not guess', () => {
    expect(texts).toHaveLength(5);
    expect(textFor('TypeError')).toBe('The webcam does not start.');
  });
});

describe('listCameras', () => {
  it('leaves out microphones and names a webcam that has no name', async () => {
    browser();
    expect(await listCameras()).toEqual([
      { id: 'a', name: 'Front webcam' },
      { id: 'b', name: 'Webcam 2' },
    ]);
  });
});
