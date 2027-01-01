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
  it.each([
    ['NotAllowedError', /^The browser may not use the webcam\. Allow it /],
    ['NotFoundError', /^The browser finds no webcam\. Plug one in /],
    ['OverconstrainedError', /^This webcam is gone\./],
    ['NotReadableError', /^The webcam does not start\. Close other programs /],
    ['AbortError', /^The webcam does not start\. Close other programs /],
    ['TypeError', /^The webcam does not start\.$/],
  ])('knows what to do about %s', (name, text) => {
    expect(cameraProblem(Object.assign(new Error('Something in English'), { name }))).toMatch(text);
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
