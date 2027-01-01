/** Large enough to look good on the page. The tracker gets by with less. */
const PICTURE = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } };

export interface Device {
  id: string;
  name: string;
}

/** Switch a webcam on. The browser asks for permission first. Without an id, it chooses one. */
export function openCamera(id = ''): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({
    video: { ...PICTURE, ...(id && { deviceId: { exact: id } }) },
  });
}

/** All webcams. They have names as soon as the browser has permission. */
export async function listCameras(): Promise<Device[]> {
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices
    .filter(({ kind }) => kind === 'videoinput')
    .map(({ deviceId, label }, i) => ({ id: deviceId, name: label || `Webcam ${i + 1}` }));
}

const BUSY =
  'The webcam does not start. Close other programs that use it, check the privacy settings of your system and try again.';
/** What a browser says when it does not hand over a webcam, and what to do about it. */
const PROBLEMS: Record<string, string> = {
  NotAllowedError:
    'The browser may not use the webcam. Allow it beside the address of the page, or for the browser in the privacy settings of your system, and try again.',
  NotFoundError: 'The browser finds no webcam. Plug one in and try again.',
  // Only the choice of a webcam is a must.
  OverconstrainedError: 'This webcam is gone. Go live again to use another one.',
  // Firefox says so, too, when Windows forbids the webcam.
  NotReadableError: BUSY,
  // Chromium has waited for 10 seconds.
  AbortError: BUSY,
};

export function cameraProblem(error: unknown): string {
  return PROBLEMS[(error as Error).name] ?? 'The webcam does not start.';
}
