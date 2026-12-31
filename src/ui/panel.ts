import type { Session } from '../studio/session';
import type { Speaker } from '../studio/speaker';
import {
  NATURAL,
  PRESET_NAMES,
  presetOf,
  VOICE_LIMITS,
  VOICE_PRESETS,
  type VoiceKey,
} from '../voice/settings';
import { byId, find, fitInput, setText } from './dom';
import { FaceValues } from './face-values';
import { clock, percent, signed } from './numbers';

interface SliderText {
  key: VoiceKey;
  label: string;
  step: number;
  text: (value: number) => string;
  /** What the two ends mean. */
  ends?: [low: string, high: string];
}

const semitones = (v: number) => `${signed(v)} semitones`;

const SLIDERS: readonly SliderText[] = [
  { key: 'pitch', label: 'Pitch', step: 0.5, text: semitones },
  {
    key: 'formant',
    label: 'Formant',
    step: 0.5,
    text: semitones,
    ends: ['big throat', 'small throat'],
  },
  { key: 'robot', label: 'Robot', step: 0.01, text: percent },
  { key: 'radio', label: 'Radio', step: 0.01, text: percent },
  { key: 'room', label: 'Room', step: 0.01, text: percent },
  { key: 'level', label: 'Level', step: 0.5, text: (v) => `${signed(v)} dB` },
];

/** Move the focus inside a group of buttons with the arrow keys, and press what it lands on. */
function arrowKeys(root: HTMLElement): void {
  root.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const buttons = [...root.querySelectorAll('button')].filter((b) => b.offsetParent);
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = buttons[(at + step + buttons.length) % buttons.length];
    next?.focus();
    next?.click();
  });
}

/** Everything about the selected speaker: voice, face and video. */
export class Panel {
  private readonly root = byId('panel');
  private readonly name = byId<HTMLInputElement>('name');
  private readonly offset = byId<HTMLInputElement>('offset');
  private readonly original = byId('original');
  private readonly face = byId('face');
  private readonly values = new FaceValues();
  private readonly presets: ReadonlyMap<string, HTMLElement>;
  private readonly sliders: { slider: SliderText; input: HTMLInputElement; output: HTMLElement }[];
  private speaker: Speaker | null = null;
  private lamp = '';

  constructor(private readonly session: Session) {
    this.presets = new Map(PRESET_NAMES.map((name) => [name, this.buildPreset(name)]));
    byId('presets').append(...this.presets.values());
    this.sliders = SLIDERS.map((slider) => this.buildSlider(slider));
    arrowKeys(byId('presets'));
    arrowKeys(byId('tabs'));
    for (const tab of this.tabs) tab.addEventListener('click', () => this.open(tab.dataset.tab!));
    this.open('voice');
    this.listen();
  }

  /** Something on the desk has changed. */
  render(): void {
    const { selected: speaker, bypassed } = this.session;
    if (!speaker) return;
    if (speaker !== this.speaker) {
      this.speaker = speaker;
      this.root.dataset.colour = String(speaker.colour);
      this.lamp = getComputedStyle(this.root).getPropertyValue('--lamp').trim();
      this.name.value = speaker.name;
      this.offset.value = String(speaker.offset);
      const { file, duration } = speaker;
      setText(byId('file-name'), file.name);
      setText(byId('file-length'), clock(duration));
      setText(byId('file-size'), `${speaker.width} \u00d7 ${speaker.height}`);
      byId('file-name').title = file.name;
    }
    fitInput(this.name);
    for (const owner of this.root.querySelectorAll('.sides b')) setText(owner, speaker.name);

    const preset = presetOf(speaker.voice);
    for (const [name, button] of this.presets) {
      button.setAttribute('aria-checked', String(name === preset));
      button.tabIndex = name === (preset ?? PRESET_NAMES[0]) ? 0 : -1;
    }
    for (const { slider, input, output } of this.sliders) {
      const value = speaker.voice[slider.key];
      const { min, max } = VOICE_LIMITS[slider.key];
      input.value = String(value);
      input.style.setProperty('--value', String((value - min) / (max - min)));
      input.setAttribute('aria-valuetext', slider.text(value));
      setText(output, slider.text(value));
    }
    const held = bypassed === speaker;
    this.root.dataset.original = held ? 'on' : 'off';
    this.original.setAttribute('aria-pressed', String(held));
    setText(
      find(this.original, 'span'),
      held ? 'This is the original' : 'Hold to hear the original',
    );
    this.tick();
  }

  /** Call once per animation frame: shows the face of the moment on the picture. */
  tick(): void {
    const { speaker } = this;
    if (!speaker || this.face.offsetParent === null) return;
    const { face, id, shownAt } = speaker;
    const state = face ? 'seen' : String(face);
    this.values.show(face, `${id} ${shownAt} ${state}`, this.lamp);
  }

  private get tabs(): HTMLButtonElement[] {
    return [...byId('tabs').querySelectorAll('button')];
  }

  private open(name: string): void {
    this.root.dataset.tab = name;
    for (const tab of this.tabs) {
      const open = tab.dataset.tab === name;
      tab.setAttribute('aria-selected', String(open));
      tab.tabIndex = open ? 0 : -1;
    }
  }

  private buildPreset(name: (typeof PRESET_NAMES)[number]): HTMLElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('role', 'radio');
    button.textContent = name;
    button.addEventListener('click', () => {
      if (!this.speaker) return;
      const { level } = this.speaker.voice;
      this.session.setVoice(this.speaker, { ...VOICE_PRESETS[name], level });
    });
    return button;
  }

  private buildSlider(slider: SliderText) {
    const { key, label, step, ends } = slider;
    const { min, max } = VOICE_LIMITS[key];
    const row = document.createElement('label');
    row.className = 'slider';
    const title = document.createElement('span');
    title.textContent = label;
    const input = document.createElement('input');
    Object.assign(input, { type: 'range', min, max, step, title: 'Double-click for neutral' });
    input.dataset.from = min < 0 ? 'middle' : 'edge';
    input.style.setProperty('--neutral', String((NATURAL[key] - min) / (max - min)));
    const output = document.createElement('output');
    row.append(title, input, output);
    if (ends) {
      const small = document.createElement('small');
      small.append(
        ...ends.map((text) => Object.assign(document.createElement('span'), { textContent: text })),
      );
      row.append(small);
    }
    const set = (value: number) => {
      if (this.speaker) this.session.setVoice(this.speaker, { [key]: value });
    };
    input.addEventListener('input', () => set(input.valueAsNumber));
    input.addEventListener('dblclick', () => set(NATURAL[key]));
    byId('sliders').append(row);
    return { slider, input, output };
  }

  private listen(): void {
    const { session, name, offset, original } = this;
    name.addEventListener('input', () => fitInput(name));
    name.addEventListener('change', () => {
      if (this.speaker) session.rename(this.speaker, name.value);
      name.value = this.speaker?.name ?? '';
      fitInput(name);
    });
    offset.addEventListener('change', () => {
      if (this.speaker) session.setOffset(this.speaker, offset.valueAsNumber || 0);
      offset.value = String(this.speaker?.offset ?? 0);
    });
    byId('remove').addEventListener('click', () => {
      if (this.speaker) session.remove(this.speaker);
    });

    const hold = (down: boolean) => {
      if (down !== (session.bypassed !== null)) session.bypass(down ? this.speaker : null);
    };
    original.addEventListener('pointerdown', (e) => {
      original.setPointerCapture(e.pointerId);
      hold(true);
    });
    for (const type of ['pointerup', 'pointercancel', 'blur', 'keyup']) {
      original.addEventListener(type, () => hold(false));
    }
    original.addEventListener('keydown', (e) => {
      if (e.key !== ' ' && e.key !== 'Enter') return;
      e.preventDefault();
      hold(true);
    });
  }
}
