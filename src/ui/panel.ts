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
import { byId, find, fitInput, fromTemplate, setText } from './dom';
import { FaceValues } from './face-values';
import { clamp, clock, signed } from './numbers';

/** The faders in the order of the signal. Marks are written beside the first one of a group. */
const BANK: readonly { unit: string; marks: number[]; faders: [VoiceKey, string, string?][] }[] = [
  {
    unit: 'semitones',
    marks: [12, 6, 0, -6, -12],
    faders: [
      ['pitch', 'Pitch'],
      ['formant', 'Formant', 'Down for a bigger throat, up for a smaller one. '],
    ],
  },
  {
    unit: 'percent',
    marks: [],
    faders: [
      ['robot', 'Robot'],
      ['radio', 'Radio'],
      ['room', 'Room'],
    ],
  },
  { unit: 'decibels', marks: [12, 0, -12, -24], faders: [['level', 'Level']] },
];
const STEPS: Record<VoiceKey, number> = {
  pitch: 0.5,
  formant: 0.5,
  robot: 0.01,
  radio: 0.01,
  room: 0.01,
  level: 0.5,
};
/** How much of its way a fader goes per second at most: about as fast as the motor of a desk. */
const MOTOR = 3;

interface Fader {
  key: VoiceKey;
  unit: string;
  slot: HTMLElement;
  input: HTMLInputElement;
  output: HTMLElement;
  /** Where the cap is right now. */
  shown: number;
}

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

const SVG = 'http://www.w3.org/2000/svg';

const textIn = (tag: string, text: string) =>
  Object.assign(document.createElement(tag), { textContent: text });

/** Everything about the selected speaker: voice, face and video. */
export class Panel {
  private readonly root = byId('panel');
  private readonly name = byId<HTMLInputElement>('name');
  private readonly offset = byId<HTMLInputElement>('offset');
  private readonly glb = byId<HTMLInputElement>('glb');
  private readonly original = byId('original');
  private readonly face = byId('face');
  private readonly values = new FaceValues();
  private readonly presets: ReadonlyMap<string, HTMLElement>;
  private readonly faders: Fader[] = [];
  private readonly calm = matchMedia('(prefers-reduced-motion: reduce)');
  private speaker: Speaker | null = null;
  private lamp = '';

  constructor(private readonly session: Session) {
    this.presets = new Map(PRESET_NAMES.map((name) => [name, this.buildPreset(name)]));
    byId('presets').append(...this.presets.values());
    for (const group of BANK) this.buildGroup(group);
    arrowKeys(byId('presets'));
    arrowKeys(byId('tabs'));
    for (const tab of this.tabs) tab.addEventListener('click', () => this.open(tab.dataset.tab!));
    this.open('voice');
    window.addEventListener('resize', () => {
      // A large window has room for the face beside the voice, and no tab for it.
      const gone = getComputedStyle(byId('tab-face')).display === 'none';
      if (this.root.dataset.tab === 'face' && gone) this.open('voice');
    });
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
    const { file, problem } = speaker.puppet;
    setText(byId('glb-name'), file?.name ?? 'Test avatar');
    setText(find(byId('glb-problem'), 'p'), problem);
    byId('glb-problem').hidden = !problem;
    byId('drop-glb').hidden = !file;

    const preset = presetOf(speaker.voice);
    for (const [name, button] of this.presets) {
      button.setAttribute('aria-checked', String(name === preset));
      button.tabIndex = name === (preset ?? PRESET_NAMES[0]) ? 0 : -1;
    }
    const held = bypassed === speaker;
    this.root.dataset.original = held ? 'on' : 'off';
    this.original.setAttribute('aria-pressed', String(held));
    setText(
      find(this.original, 'span'),
      held ? 'This is the original' : 'Hold to hear the original',
    );
  }

  /** Call once per animation frame: shows the face of the moment on the picture. */
  tick(elapsed: number): void {
    const { speaker } = this;
    if (!speaker) return;
    this.moveFaders(speaker, elapsed);
    if (this.face.offsetParent === null) return;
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
    const use = document.createElementNS(SVG, 'use');
    use.setAttribute('href', `#v-${name.toLowerCase()}`);
    const picture = document.createElementNS(SVG, 'svg');
    picture.setAttribute('aria-hidden', 'true');
    picture.append(use);
    button.append(picture, name);
    button.addEventListener('click', () => {
      if (!this.speaker) return;
      const { level } = this.speaker.voice;
      this.session.setVoice(this.speaker, { ...VOICE_PRESETS[name], level });
    });
    return button;
  }

  private buildGroup({ unit, marks, faders }: (typeof BANK)[number]): void {
    const group = document.createElement('div');
    group.className = 'group';
    for (const [i, [key, label, hint = '']] of faders.entries()) {
      const fader = fromTemplate('fader');
      const { min, max } = VOICE_LIMITS[key];
      const [input, slot] = [find<HTMLInputElement>(fader, 'input'), find(fader, '.slot')];
      Object.assign(input, {
        min,
        max,
        step: STEPS[key],
        title: `${hint}Double-click for neutral.`,
      });
      setText(find(fader, 'span'), label);
      slot.style.setProperty('--neutral', String((NATURAL[key] - min) / (max - min)));
      slot.style.setProperty('--steps', String(marks.length ? marks.length - 1 : 4));
      const own: Fader = { key, unit, slot, input, output: find(fader, 'output'), shown: NaN };
      const set = (value: number) => {
        // The hand is faster than the motor.
        own.shown = value;
        this.showFader(own);
        if (this.speaker) this.session.setVoice(this.speaker, { [key]: value });
      };
      input.addEventListener('input', () => {
        // Whoever is faster than the motor finds the cap between two steps.
        input.step = String(STEPS[key]);
        input.value = String(input.valueAsNumber);
        set(input.valueAsNumber);
      });
      input.addEventListener('dblclick', () => set(NATURAL[key]));
      this.faders.push(own);
      group.append(fader);
      if (i > 0 || !marks.length) continue;
      const scale = document.createElement('div');
      scale.className = 'marks';
      scale.append(...marks.map((m) => textIn('span', signed(m))));
      group.append(scale);
    }
    group.append(textIn('small', unit));
    byId('bank').append(group);
  }

  /** The caps travel: to a preset, to another speaker, and home while the original is heard. */
  private moveFaders(speaker: Speaker, elapsed: number): void {
    const held = this.session.bypassed === speaker;
    for (const fader of this.faders) {
      const { key, input, shown } = fader;
      const goal = held && key !== 'level' ? NATURAL[key] : speaker.voice[key];
      if (shown === goal) continue;
      const { min, max } = VOICE_LIMITS[key];
      const way = (goal - shown) / (max - min);
      const step = clamp(way * (1 - Math.exp(-14 * elapsed)), -MOTOR * elapsed, MOTOR * elapsed);
      // Under the focus it is there at once: the next key press starts from where it is.
      const atOnce = Number.isNaN(shown) || this.calm.matches || input === document.activeElement;
      const there = atOnce || Math.abs(way - step) < 0.003;
      fader.shown = there ? goal : shown + step * (max - min);
      // On its way the cap also stops between the steps.
      input.step = there ? String(STEPS[key]) : 'any';
      this.showFader(fader);
    }
  }

  private showFader({ key, unit, slot, input, output, shown }: Fader): void {
    const { min, max } = VOICE_LIMITS[key];
    input.value = String(shown);
    slot.style.setProperty('--value', String((shown - min) / (max - min)));
    const text =
      unit === 'percent' ? String(Math.round(shown * 100)) : signed(Math.round(shown * 2) / 2);
    setText(output, text);
    input.setAttribute('aria-valuetext', `${text} ${unit}`);
  }

  private listen(): void {
    const { session, name, offset, original, glb } = this;
    name.addEventListener('input', () => fitInput(name));
    name.addEventListener('change', () => {
      if (this.speaker) session.rename(this.speaker, name.value);
      name.value = this.speaker?.name ?? '';
      fitInput(name);
    });
    offset.addEventListener('change', () => {
      if (this.speaker && !Number.isNaN(offset.valueAsNumber)) {
        session.setOffset(this.speaker, offset.valueAsNumber);
      }
      offset.value = String(this.speaker?.offset ?? 0);
    });
    byId('load-glb').addEventListener('click', () => glb.click());
    glb.addEventListener('change', () => {
      const [file] = glb.files ?? [];
      if (this.speaker && file) void session.dress(this.speaker, file);
      // The same file can be chosen again when it has been exported anew.
      glb.value = '';
    });
    byId('drop-glb').addEventListener('click', () => {
      if (this.speaker) void session.dress(this.speaker, null);
    });
    find(byId('glb-problem'), 'button').addEventListener('click', () => {
      if (this.speaker) this.speaker.puppet.problem = '';
      this.render();
    });
    byId('remove').addEventListener('click', (e) => {
      const { speaker } = this;
      // The second click of a double click would hit the next speaker.
      if (!speaker || e.detail > 1) return;
      const question = `Remove ${speaker.name}? Voice, start and any unsaved face track will be lost.`;
      if (!session.isUnsaved(speaker) || confirm(question)) session.remove(speaker);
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
