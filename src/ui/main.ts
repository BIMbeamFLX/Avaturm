import { clearTemporaryFile } from '../studio/save';
import { MAX_SPEAKERS, Session } from '../studio/session';
import { byId, find, fitInput, setText } from './dom';
import { Live } from './live';
import { clamp, clock, onMeter, percent } from './numbers';
import { Panel } from './panel';
import { Stage } from './stage';
import { Timeline } from './timeline';

const JUMP_SECONDS = 5;
/** News from decoders and trackers comes all the time. Showing them this often is enough. */
const PROGRESS_MS = 250;
const READING_MS = 9000;

const session = new Session();
const stage = new Stage(session);
const timeline = new Timeline(session);
const panel = new Panel(session);
const live = new Live();

const files = byId<HTMLInputElement>('files');
const title = byId<HTMLInputElement>('title');
const volume = byId<HTMLInputElement>('volume');
const save = byId<HTMLButtonElement>('save');
const exports = [
  { what: 'audio', button: byId<HTMLButtonElement>('export') },
  { what: 'video', button: byId<HTMLButtonElement>('export-video') },
] as const;
const mix = byId('mix');
const note = byId('invite-note');

if (!('VideoDecoder' in window) || !('AudioWorkletNode' in window)) {
  note.textContent =
    'This browser cannot open videos or webcams here. Use a current Chrome, Edge or Firefox, and an address that starts with https or localhost.';
  files.closest('div')!.hidden = true;
}
const invitation = note.textContent ?? '';

/* ---------- what is shown ---------- */

let changed = true;
let progressed = false;
let renderedAt = 0;
session.onchange = () => {
  changed = true;
};
session.onprogress = () => {
  progressed = true;
};
live.onchange = session.onchange;

function show(text: string): HTMLElement {
  const messages = byId('messages');
  for (const old of [...messages.children]) if (old.textContent === text) old.remove();
  const message = document.createElement('button');
  message.type = 'button';
  message.title = 'Dismiss';
  message.textContent = text;
  message.addEventListener('click', () => message.remove());
  messages.append(message);
  return message;
}
session.onmessage = (text) => {
  const message = show(text);
  // An export may end while nobody is there. The time to read starts with a sign of life.
  for (const sign of ['pointermove', 'keydown']) {
    window.addEventListener(sign, () => setTimeout(() => message.remove(), READING_MS), {
      once: true,
    });
  }
};
/** Why the webcam is off. It stays: to allow a webcam, people may have to leave the page. */
let refusal: HTMLElement | undefined;
live.onmessage = (text) => {
  refusal?.remove();
  refusal = show(text);
};

function setProgress(button: HTMLElement, text: string, share: number): void {
  setText(find(button, 'span'), text);
  button.style.setProperty('--done', share.toFixed(3));
}

function render(): void {
  const { speakers, playing, opening, tracked, exporting: exported } = session;
  const state = live.on ? 'live' : speakers.length > 0 ? 'working' : 'empty';
  if (document.body.dataset.state !== state) {
    document.body.dataset.state = state;
    // What had the focus is gone with the old screen. The title is on two of them. After a click
    // with the mouse nothing had it, and then the space bar must not stop the webcam.
    const first = { live: byId('stop'), working: byId('play'), empty: files }[state];
    if (document.activeElement !== (live.on ? document.body : title)) first.focus();
  }
  if (live.on) refusal?.remove();
  const air = playing || live.running;
  document.body.dataset.speakers = String(speakers.length);
  document.body.dataset.air = air ? 'on' : 'off';
  for (const sign of ['sign', 'live-sign']) setText(byId(sign), air ? 'On air' : 'Off air');
  byId('play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
  find(byId('play'), 'use').setAttribute('href', playing ? '#i-pause' : '#i-play');
  setText(byId('total'), `of ${clock(session.duration)}`);
  byId('add').hidden = speakers.length >= MAX_SPEAKERS;
  setText(find(byId('add'), 'span'), opening ? `Opening ${opening}` : 'Add speaker');
  setText(note, opening ? `Opening ${opening}` : invitation);

  save.disabled = tracked !== null;
  save.hidden = tracked === null && speakers.every((s) => !s.tracking.result);
  setProgress(
    save,
    tracked === null ? 'Save face tracks' : `Tracking ${percent(tracked)}`,
    tracked ?? 0,
  );
  for (const { what, button } of exports) {
    const share = exported?.what === what ? exported.done : null;
    // It goes on when everybody has left the table, and can be cancelled.
    const hasContent = speakers.some((s) => what === 'video' || s.hasSound);
    button.hidden = share === null && !hasContent;
    // Before the faces are tracked, the avatars do not know what to do.
    const isEarly = what === 'video' && tracked !== null;
    button.disabled = share === null && (exported !== null || isEarly);
    button.setAttribute('aria-label', share === null ? `Export ${what}` : 'Cancel the export');
    setProgress(
      button,
      share === null ? `Export ${what}` : `Cancel, ${percent(share)}`,
      share ?? 0,
    );
  }

  stage.render();
  timeline.render();
  panel.render();
}

let before = performance.now();
/** What was heard in the last frame, in seconds of the episode. */
let heard = 0;
let mixLevel = 0;
let mixPeak = 0;
function frame(now: number): void {
  requestAnimationFrame(frame);
  const elapsed = Math.min(0.25, (now - before) / 1000);
  before = now;
  session.tick();
  if (changed || (progressed && now - renderedAt > PROGRESS_MS)) {
    changed = false;
    progressed = false;
    renderedAt = now;
    render();
  }
  if (live.on) return live.tick(now);
  if (session.speakers.length === 0) return;

  const { time } = session;
  if (session.playing) timeline.view.follow(time, heard);
  heard = time;
  const { channels, master } = session.takePeaks();
  stage.tick(channels, elapsed);
  timeline.tick(channels, elapsed);
  panel.tick(elapsed);
  setText(byId('time'), clock(time));
  mixLevel = Math.max(onMeter(master), mixLevel - elapsed * 1.3);
  mixPeak = Math.max(mixLevel, mixPeak - elapsed * 0.12);
  const [bar, peak] = [find(mix, 'i'), find(mix, 'b')];
  bar.style.transform = `scaleX(${mixLevel.toFixed(3)})`;
  peak.style.transform = `translateX(${(mixPeak * (mix.clientWidth - 8)).toFixed(1)}px)`;
}

/* ---------- controls ---------- */

function jump(seconds: number): void {
  session.seek(session.time + seconds);
  timeline.view.follow(session.time);
}

// The second click of a double click on `Stop the webcam` lands on what was behind it: a button or a
// link. It must not do anything there, nor leave the focus on it.
let isStopping = false;
const ignoreSecond = (e: MouseEvent) => {
  if (e.detail < 2) isStopping = e.target === byId('stop');
  else if (isStopping) {
    e.preventDefault();
    e.stopPropagation();
    (document.activeElement as HTMLElement | null)?.blur();
  }
};
document.addEventListener('click', ignoreSecond, { capture: true });
// Nor may a key that is held press the button that gets the focus next.
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.repeat) e.preventDefault();
});

const on = (id: string, action: () => unknown) => byId(id).addEventListener('click', action);
on('play', () => session.togglePlay());
on('start', () => jump(-Infinity));
on('back', () => jump(-JUMP_SECONDS));
on('forward', () => jump(JUMP_SECONDS));
on('zoom-in', () => timeline.view.zoom(0.6, session.time));
on('zoom-out', () => timeline.view.zoom(1 / 0.6, session.time));
on('zoom-fit', () => timeline.view.show(0, session.duration));
on('add', () => files.click());
on('save', () => session.saveTracks());
for (const id of ['go-live', 'invite-live']) {
  on(id, () => {
    if (session.playing) session.togglePlay();
    void live.open();
  });
}
for (const { what, button } of exports) {
  button.addEventListener('click', (e) => {
    // The second click of a double click must not cancel what the first one has started.
    if (e.detail > 1) return;
    void (session.exporting === null ? session.export(what) : session.cancelExport());
  });
}

const KEYS: Record<string, () => unknown> = {
  ' ': () => session.togglePlay(),
  ArrowLeft: () => jump(-JUMP_SECONDS),
  ArrowRight: () => jump(JUMP_SECONDS),
  Home: () => jump(-Infinity),
  End: () => jump(Infinity),
  a: () => session.showAvatars(!session.avatars),
  m: () => session.selected && session.setMuted(session.selected, !session.selected.muted),
  s: () => session.selected && session.setSolo(session.selected, !session.selected.solo),
};
document.addEventListener('keydown', (e) => {
  if (live.on || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
  const target = e.target as HTMLElement;
  // Text fields need every key. Behind Enter, the keys work the desk again.
  if (target.matches('[type="text"], [type="number"]')) {
    if (e.key === 'Enter' || e.key === 'Escape') target.blur();
    return;
  }
  // So do lists.
  if (target.matches('select')) return;
  if (session.speakers.length === 0) return;
  // Buttons need the space bar, the volume its arrows. Faders stand upright: up and down will do.
  if (target.matches('button, [type="checkbox"]') && e.key === ' ') return;
  if (target === volume && /^(Arrow|Home|End)/.test(e.key)) return;
  const speaker = session.speakers[Number(e.key) - 1];
  const action = speaker
    ? () => session.select(speaker)
    : KEYS[e.key.length === 1 ? e.key.toLowerCase() : e.key];
  if (!action) return;
  e.preventDefault();
  // A key that is held goes on jumping, but does not switch on and off.
  if (!e.repeat || e.key.startsWith('Arrow')) action();
});
// A click with the mouse does not keep the focus, so the keys go on to work the desk.
document.addEventListener('click', (e) => {
  const focused = document.activeElement as HTMLElement | null;
  if (e.detail > 0 && focused?.matches('button, [type="checkbox"], #volume')) focused.blur();
});

title.addEventListener('input', () => {
  session.title = title.value;
  fitInput(title);
});
fitInput(title);

const setVolume = () => {
  const share = volume.valueAsNumber / 100;
  volume.style.setProperty('--value', String(share));
  // Squared, because hearing is not linear.
  session.setVolume(clamp(share) ** 2);
};
volume.addEventListener('input', setVolume);
setVolume();

/* ---------- files ---------- */

files.addEventListener('change', () => {
  void session.add([...(files.files ?? [])]);
  files.value = '';
});
const drag = (over: boolean) => {
  document.body.dataset.drag = over ? 'on' : 'off';
};
window.addEventListener('dragover', (e) => {
  e.preventDefault();
  drag(!live.on);
});
window.addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) drag(false);
});
window.addEventListener('drop', (e) => {
  e.preventDefault();
  drag(false);
  if (!live.on && e.dataTransfer?.files.length) void session.add([...e.dataTransfer.files]);
});
window.addEventListener('beforeunload', (e) => {
  if (session.unsaved) e.preventDefault();
});

void clearTemporaryFile();
// The timeline draws text, so the font has to be there.
document.fonts.load("450 13px 'Radio Canada'").finally(() => requestAnimationFrame(frame));
