/** How one speaker's voice is changed. All zero means: the original, untouched. */
export interface VoiceSettings {
  /** Semitones. Moves the melody of the voice, not its character. */
  pitch: number;
  /** Semitones. Moves the resonances: down is a bigger throat, up a smaller one. */
  formant: number;
  /** 0..1. Replaces the melody with one fixed tone. */
  robot: number;
  /** 0..1. Narrow band and a little drive, like a walkie-talkie. */
  radio: number;
  /** 0..1. From a small room to a cathedral. */
  room: number;
  /** Decibels. */
  level: number;
}

export type VoiceKey = keyof VoiceSettings;

export const VOICE_LIMITS: Record<VoiceKey, { min: number; max: number }> = {
  pitch: { min: -12, max: 12 },
  formant: { min: -12, max: 12 },
  robot: { min: 0, max: 1 },
  radio: { min: 0, max: 1 },
  room: { min: 0, max: 1 },
  level: { min: -24, max: 12 },
};

export const VOICE_KEYS = Object.keys(VOICE_LIMITS) as VoiceKey[];

export const NATURAL: Readonly<VoiceSettings> = {
  pitch: 0,
  formant: 0,
  robot: 0,
  radio: 0,
  room: 0,
  level: 0,
};

/** Presets set everything but the level, which belongs to the recording, not to the character. */
export const VOICE_PRESETS = {
  Natural: NATURAL,
  Deep: { ...NATURAL, pitch: -4, formant: -2 },
  Bright: { ...NATURAL, pitch: 3, formant: 2 },
  Giant: { ...NATURAL, pitch: -8, formant: -6, room: 0.15 },
  Tiny: { ...NATURAL, pitch: 8, formant: 6 },
  Robot: { ...NATURAL, robot: 1 },
  Radio: { ...NATURAL, radio: 1 },
  Cathedral: { ...NATURAL, room: 0.8 },
} as const satisfies Record<string, Readonly<VoiceSettings>>;

export type PresetName = keyof typeof VOICE_PRESETS;
export const PRESET_NAMES = Object.keys(VOICE_PRESETS) as PresetName[];

/** The preset these settings match, ignoring the level, or null for a custom voice. */
export function presetOf(v: VoiceSettings): PresetName | null {
  const same = (p: Readonly<VoiceSettings>) =>
    VOICE_KEYS.every((k) => k === 'level' || Math.abs(p[k] - v[k]) < 1e-6);
  return PRESET_NAMES.find((name) => same(VOICE_PRESETS[name])) ?? null;
}

/** Keep every value inside its limits. Anything that is not a number becomes neutral. */
export function clampVoice(v: Partial<Record<VoiceKey, unknown>>): VoiceSettings {
  const result = { ...NATURAL };
  for (const key of VOICE_KEYS) {
    const value = v[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) continue;
    result[key] = Math.min(VOICE_LIMITS[key].max, Math.max(VOICE_LIMITS[key].min, value));
  }
  return result;
}
