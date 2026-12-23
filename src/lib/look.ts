export type LookPreset =
  | 'parallel-code'
  | 'clean'
  | 'noir'
  | 'obsidian'
  | 'obsidian-light'
  | 'clean-light'
  | 'classic'
  | 'graphite'
  | 'midnight'
  | 'indigo'
  | 'ember'
  | 'glacier'
  | 'minimal'
  | 'zenburnesque'
  | 'catppuccin-mocha'
  | 'islands-dark'
  | 'islands-light'
  | 'hearth-dark'
  | 'hearth-light'
  | 'workbench';

export type AppearanceMode = 'light' | 'dark' | 'system';

export interface LookPresetOption {
  id: LookPreset;
  label: string;
  description: string;
  tone: 'light' | 'dark';
}

export const LOOK_PRESETS: LookPresetOption[] = [
  {
    id: 'parallel-code',
    label: 'Parallel Code',
    description: 'Website-inspired blue-black surfaces, soft cyan accents, and pale text',
    tone: 'dark',
  },
  {
    id: 'clean',
    label: 'Clean',
    description: 'One quiet surface without boxes or lines, color only where it means something',
    tone: 'dark',
  },
  {
    id: 'noir',
    label: 'Noir',
    description: 'Ink-dark surfaces, soft lilac, and quiet controls that follow your focus',
    tone: 'dark',
  },
  {
    id: 'obsidian',
    label: 'Obsidian',
    description: 'Neutral charcoal surfaces, warm amber accent, and clean typography',
    tone: 'dark',
  },
  {
    id: 'obsidian-light',
    label: 'Obsidian Light',
    description: 'Obsidian on warm paper neutrals with a bronze accent',
    tone: 'light',
  },
  {
    id: 'clean-light',
    label: 'Clean Light',
    description: 'Clean on plain white with ink text',
    tone: 'light',
  },
  {
    id: 'islands-dark',
    label: 'Islands Dark',
    description: 'JetBrains-inspired dark panels on a tinted frame',
    tone: 'dark',
  },
  {
    id: 'islands-light',
    label: 'Islands Light',
    description: 'JetBrains-inspired light panels on a soft tinted frame',
    tone: 'light',
  },
  {
    id: 'hearth-dark',
    label: 'Hearth Dark',
    description: 'Warm umber surfaces, copper accent, and a soft rounded composer',
    tone: 'dark',
  },
  {
    id: 'hearth-light',
    label: 'Hearth Light',
    description: 'Hearth on oat-toned paper with a deep copper accent',
    tone: 'light',
  },
  {
    id: 'minimal',
    label: 'Minimal',
    description: 'Flat monochrome with warm off-white accent',
    tone: 'dark',
  },
  {
    id: 'graphite',
    label: 'Graphite',
    description: 'Cool neon blue with subtle glow',
    tone: 'dark',
  },
  {
    id: 'midnight',
    label: 'Midnight',
    description: 'Graphite with pure black terminals',
    tone: 'dark',
  },
  {
    id: 'classic',
    label: 'Classic',
    description: 'Original dark utilitarian look',
    tone: 'dark',
  },
  {
    id: 'indigo',
    label: 'Indigo',
    description: 'Deep indigo base with electric violet accents',
    tone: 'dark',
  },
  {
    id: 'ember',
    label: 'Ember',
    description: 'Warm copper highlights and contrast',
    tone: 'dark',
  },
  {
    id: 'glacier',
    label: 'Glacier',
    description: 'Clean teal accents with softer depth',
    tone: 'dark',
  },
  {
    id: 'zenburnesque',
    label: 'Zenburnesque',
    description: 'Warm sage and muted earth tones',
    tone: 'dark',
  },
  {
    id: 'catppuccin-mocha',
    label: 'Catppuccin Mocha',
    description: 'Pastel mauve accents on the cozy Catppuccin Mocha palette',
    tone: 'dark',
  },
  {
    id: 'workbench',
    label: 'Workbench',
    description: 'VS Code-inspired flat three-tier dark with cobalt blue',
    tone: 'dark',
  },
];

export function presetsForTone(tone: 'light' | 'dark'): LookPresetOption[] {
  return LOOK_PRESETS.filter((p) => p.tone === tone);
}

export function defaultPresetForTone(tone: 'light' | 'dark'): LookPreset {
  return tone === 'light' ? 'obsidian-light' : 'parallel-code';
}

/** True for built-in presets with a light background; false for unknown ids. */
export function isLightPreset(id: string | undefined): boolean {
  return LOOK_PRESETS.find((p) => p.id === id)?.tone === 'light';
}

const LOOK_PRESET_IDS = new Set<string>(LOOK_PRESETS.map((p) => p.id));

/** How strongly columns without focus are drawn until the user picks a value in
 *  Settings, Appearance. */
export const DEFAULT_INACTIVE_COLUMN_OPACITY = 0.9;

export function isLookPreset(value: unknown): value is LookPreset {
  return typeof value === 'string' && LOOK_PRESET_IDS.has(value);
}
