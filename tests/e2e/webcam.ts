import type { Page } from '@playwright/test';
import { drawFace } from './synthetic-video';

/** The drawn webcam inside the page. A test changes what it shows while it runs. */
export interface Webcam {
  face: boolean;
  /** Some pictures show no face, as when a hand is before it. */
  gaps: boolean;
  jaw: number;
  /** Degrees. Positive turns the top of the head to the left of the picture. */
  roll: number;
  /** It stays on, but sends no new pictures. */
  frozen: boolean;
  /** Name and message of the error that the next request gets, or `wait` for no answer. */
  refuse: [name: string, message?: string] | 'wait' | null;
  /** Every request, and every picture track that was handed out. */
  asked: MediaStreamConstraints[];
  tracks: MediaStreamTrack[];
  /** Answers all requests that wait, with an error if there is one. */
  answer(refuse?: [name: string]): void;
  /** Another webcam is there. */
  plugIn(label: string): void;
  /** All that are on are gone. */
  unplug(): void;
}

declare global {
  interface Window {
    webcam: Webcam;
  }
}

/**
 * Put a webcam with a drawn face behind the page's request for one. Works in both browsers and
 * needs no permission. Call it before the page is opened.
 */
export async function plugInWebcam(page: Page): Promise<void> {
  // As source text: the policy of the page forbids to make functions from text.
  await page.addInitScript({ content: `(${install})(${drawFace})` });
}

/** Change what the webcam shows or does. */
export async function setWebcam(page: Page, change: Partial<Webcam>): Promise<void> {
  await page.evaluate((c) => void Object.assign(window.webcam, c), change);
}

function install(draw: typeof drawFace): void {
  /** The face is drawn for pictures of 480 pixels. */
  const zoom = 720 / 480;
  const device = (label: string, i: number) => ({
    kind: 'videoinput',
    deviceId: `webcam-${i}`,
    label,
  });
  const devices = ['Front webcam', 'Second webcam'].map(device);
  let waiting: (() => void)[] = [];
  const webcam: Webcam = {
    face: true,
    gaps: false,
    jaw: 0,
    roll: 0,
    frozen: false,
    refuse: null,
    asked: [],
    tracks: [],
    answer(refuse) {
      webcam.refuse = refuse ?? null;
      for (const go of waiting) go();
      waiting = [];
    },
    plugIn(label) {
      devices.push(device(label, devices.length));
      navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
    },
    unplug() {
      // stop() alone is what a page does itself, and then there is no event.
      for (const track of webcam.tracks) {
        track.stop();
        track.dispatchEvent(new Event('ended'));
      }
    },
  };
  window.webcam = webcam;

  navigator.mediaDevices.enumerateDevices = async () => devices as unknown as MediaDeviceInfo[];
  navigator.mediaDevices.getUserMedia = async (constraints = {}) => {
    webcam.asked.push(constraints);
    if (webcam.tracks.some(({ readyState }) => readyState === 'live')) throw new Error('Two at once');
    if (webcam.refuse === 'wait') await new Promise<void>((resolve) => waiting.push(resolve));
    if (Array.isArray(webcam.refuse)) {
      throw new DOMException(webcam.refuse[1] ?? '', webcam.refuse[0]);
    }

    const { deviceId } = constraints.video as { deviceId?: { exact: string } };
    const used = deviceId?.exact ?? devices[0]!.deviceId;
    // The second one has a picture of another shape.
    const size = { width: used === 'webcam-1' ? 960 : 1280, height: 720 };
    const canvas = Object.assign(document.createElement('canvas'), size);
    const c = canvas.getContext('2d')!;
    const stream = canvas.captureStream();
    const track = stream.getVideoTracks()[0]!;
    track.getSettings = () => ({ ...size, deviceId: used });
    webcam.tracks.push(track);
    // A canvas sends a picture only after something was drawn.
    let pictures = 0;
    const paint = () => {
      if (track.readyState === 'ended') return;
      requestAnimationFrame(paint);
      if (webcam.frozen) return;
      c.fillStyle = '#8fa3ad';
      c.fillRect(0, 0, size.width, size.height);
      if (!webcam.face || (webcam.gaps && ++pictures % 20 < 2)) return;
      c.save();
      c.translate((size.width / 2) * (1 - zoom), (size.height / 2) * (1 - zoom));
      c.scale(zoom, zoom);
      draw(c, size, webcam.jaw, webcam.roll, 0);
      c.restore();
    };
    paint();
    return stream;
  };
}
