import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render } from 'solid-js/web';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CSS_VARS } from '../../lib/custom-theme';
import { LOOK_PRESETS } from '../../lib/look';
import { setStore } from '../../store/core';
import { ThemeGrid, type ThemeSlot } from './ThemeCards';

vi.mock('../../lib/ipc', () => ({ invoke: vi.fn() }));

const css = readFileSync(resolve(__dirname, '../../styles.css'), 'utf8');
let dispose: (() => void) | undefined;

beforeEach(() => {
  const style = document.createElement('style');
  style.textContent = css;
  document.head.append(style);
});

afterEach(() => {
  dispose?.();
  document.head.replaceChildren();
  document.body.replaceChildren();
  setStore('customThemes', {});
});

function mount(...slots: ThemeSlot[]) {
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(
    () =>
      slots.map((slot) => <ThemeGrid slot={slot} onClonePreset={vi.fn()} onEditCustom={vi.fn()} />),
    host,
  );
}

/** The colours the preview of a theme is drawn in. */
function previewOf(name: string): Record<string, string> {
  const card = [...document.querySelectorAll('.settings-theme-card')].find((element) =>
    element.querySelector('.settings-theme-title')?.textContent?.startsWith(name),
  );
  const preview = card?.querySelector<SVGElement>('.settings-theme-preview');
  if (!preview) throw new Error(`No preview of ${name}`);
  return Object.fromEntries(CSS_VARS.map((name) => [name, preview.style.getPropertyValue(name)]));
}

it('previews every preset in the colours that styles.css gives it', () => {
  mount('dark', 'light');
  for (const preset of LOOK_PRESETS) {
    const colors = previewOf(preset.label);
    for (const name of ['--bg', '--island-bg', '--task-panel-bg', '--fg', '--fg-muted', '--accent'])
      expect(colors[name], `${name} of ${preset.label}`).toMatch(/^(#|radial-gradient)/);
  }
  // Midnight shares its rule with Graphite and overrides one colour further down.
  expect(previewOf('Midnight')['--task-panel-bg']).toBe('#000000');
  expect({ ...previewOf('Graphite'), '--task-panel-bg': '#000000' }).toEqual(previewOf('Midnight'));
});

it('previews an own theme over the preset it is based on', () => {
  setStore('darkThemePreset', 'ember');
  setStore('customThemes', {
    mine: {
      id: 'mine',
      name: 'Mine',
      description: '',
      terminalBackground: '#101010',
      vars: { '--bg': '#101010', '--accent': '#00ff00' },
    },
  });
  mount('dark');
  expect(previewOf('Mine')).toEqual({
    ...previewOf('Ember'),
    '--bg': '#101010',
    '--accent': '#00ff00',
  });
  setStore('darkThemePreset', 'parallel-code');
});
