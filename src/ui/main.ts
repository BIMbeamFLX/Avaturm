import type { Delegate, FromWorker, Preview, ToWorker } from '../track/messages';
import { poseAngles } from '../track/pose';
import { createShapeMeters } from './shapes';

type State = 'idle' | 'loading' | 'tracking' | 'done' | 'error';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const view = $<HTMLCanvasElement>('view');
const drop = $<HTMLLabelElement>('drop');
const fileInput = $<HTMLInputElement>('file');
const progress = $<HTMLProgressElement>('progress');
const status = $('status');
const save = $<HTMLAnchorElement>('save');
const context = view.getContext('2d') as CanvasRenderingContext2D;
const showWeights = createShapeMeters($('shapes'));

/** `?delegate=CPU` forces CPU tracking, for machines with a broken GPU path. */
const delegate: Delegate =
  new URLSearchParams(location.search).get('delegate')?.toUpperCase() === 'CPU' ? 'CPU' : 'GPU';

let worker: Worker | null = null;
let contours = new Uint16Array();

function setState(state: State, text: string) {
  document.body.dataset.state = state;
  status.textContent = text;
}

function stop() {
  worker?.terminate();
  worker = null;
}

function reset() {
  stop();
  URL.revokeObjectURL(save.href);
  save.removeAttribute('href');
  fileInput.value = '';
  progress.value = 0;
  context.clearRect(0, 0, view.width, view.height);
  showPose(null);
  showWeights(null);
  setState('idle', 'No video loaded.');
}

function showPose(angles: ReturnType<typeof poseAngles> | null) {
  for (const key of ['yaw', 'pitch', 'roll'] as const) {
    $(key).textContent = angles ? `${angles[key].toFixed(1)}°` : '–';
  }
}

function showPreview({ image, frame, landmarks }: Preview) {
  if (view.width !== image.width || view.height !== image.height) {
    view.width = image.width;
    view.height = image.height;
  }
  context.drawImage(image, 0, 0);
  image.close();
  if (landmarks) {
    context.beginPath();
    for (let i = 0; i < contours.length; i += 2) {
      const a = (contours[i] as number) * 2;
      const b = (contours[i + 1] as number) * 2;
      context.moveTo((landmarks[a] as number) * view.width, (landmarks[a + 1] as number) * view.height);
      context.lineTo((landmarks[b] as number) * view.width, (landmarks[b + 1] as number) * view.height);
    }
    context.strokeStyle = '#ffd23f';
    context.lineWidth = Math.max(1, view.width / 640);
    context.stroke();
  }
  showWeights(frame.w);
  showPose(frame.w ? poseAngles(frame.q) : null);
}

function clock(seconds: number) {
  const s = Math.floor(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function missedText(missed: number) {
  if (missed === 0) return '';
  return missed === 1 ? ' No face in 1 frame.' : ` No face in ${missed} frames.`;
}

function start(file: File) {
  reset();
  setState('loading', `Opening ${file.name}`);
  let durationS = 0;
  let startedAt = 0;
  const current = new Worker(new URL('../track/worker.ts', import.meta.url), { type: 'module' });
  worker = current;
  const send = (message: ToWorker) => current.postMessage(message);
  const failed = (message: string) => {
    stop();
    setState('error', message);
  };

  current.onerror = (e) => failed(`The tracker could not start. ${e.message ?? ''}`.trim());
  current.onmessage = ({ data }: MessageEvent<FromWorker>) => {
    switch (data.type) {
      case 'info':
        contours = new Uint16Array(data.contours);
        durationS = data.durationS;
        startedAt = performance.now();
        document.body.dataset.delegate = data.delegate;
        setState('tracking', 'Tracking');
        break;
      case 'preview':
        showPreview(data);
        requestAnimationFrame(() => send({ type: 'previewed' }));
        break;
      case 'progress': {
        const fps = data.frames / ((performance.now() - startedAt) / 1000);
        progress.value = durationS > 0 ? data.t / durationS : 0;
        status.textContent =
          `Tracking ${clock(data.t)} of ${clock(durationS)}, ${fps.toFixed(0)} frames/s.` +
          missedText(data.missed);
        break;
      }
      case 'done':
        stop();
        progress.value = 1;
        save.href = URL.createObjectURL(data.json);
        save.download = `${file.name.replace(/\.[^.]+$/, '')}.track.json`;
        setState(
          'done',
          `Tracked ${data.frames} frames in ${clock(data.elapsedS)}.${missedText(data.missed)}`,
        );
        break;
      case 'error':
        failed(data.message);
    }
  };
  send({
    type: 'start',
    file,
    delegate,
    modelUrl: new URL('models/face_landmarker.task', document.baseURI).href,
  });
}

fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  if (file) start(file);
});
$('cancel').addEventListener('click', reset);
$('again').addEventListener('click', reset);

// Without this, a file dropped beside the target would replace the page.
for (const type of ['dragover', 'drop']) {
  window.addEventListener(type, (e) => e.preventDefault());
}
drop.addEventListener('dragenter', () => drop.classList.add('over'));
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => {
  drop.classList.remove('over');
  const file = e.dataTransfer?.files[0];
  if (file) start(file);
});
