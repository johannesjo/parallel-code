/**
 * Contrast audit for all built-in themes.
 * Parses styles.css, extracts CSS variable values per theme, and runs
 * checkThemeContrast() against each. Any warning fails the test so built-in
 * presets cannot regress below the supported contrast thresholds.
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { colord } from 'colord';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { checkThemeContrast } from './custom-theme';
import type { CssVar } from './custom-theme';
import { CSS_VARS } from './custom-theme';
import { getTerminalTheme, resetTerminalThemeCacheForTest } from './theme';

const CSS_VAR_SET = new Set<string>(CSS_VARS);
const VAR_RE = /^\s*(--[\w-]+)\s*:\s*(.+?)\s*;?\s*$/;

function parseVars(body: string): Partial<Record<CssVar, string>> {
  const vars: Partial<Record<CssVar, string>> = {};
  for (const line of body.split('\n')) {
    const match = VAR_RE.exec(line);
    if (match && CSS_VAR_SET.has(match[1])) {
      vars[match[1] as CssVar] = match[2].trim();
    }
  }
  return vars;
}

function parseThemesFromCss(css: string): Record<string, Partial<Record<CssVar, string>>> {
  const themes: Record<string, Partial<Record<CssVar, string>>> = {};
  const rootMatch = /:root\s*\{([^}]*)\}/.exec(css);
  const rootVars = rootMatch ? parseVars(rootMatch[1]) : {};

  // Match blocks like: html[data-look='name'] { ... } or html[data-look='a'], html[data-look='b'] { ... }
  const blockRe = /(html\[data-look='[^']+'\](?:\s*,\s*html\[data-look='[^']+'\])*)\s*\{([^}]*)\}/g;
  const nameRe = /data-look='([^']+)'/g;

  let blockMatch: RegExpExecArray | null;
  while ((blockMatch = blockRe.exec(css)) !== null) {
    const selector = blockMatch[1];
    const body = blockMatch[2];

    // Extract all theme names from the selector (handles comma-separated groups)
    const names: string[] = [];
    nameRe.lastIndex = 0;
    let nameMatch: RegExpExecArray | null;
    while ((nameMatch = nameRe.exec(selector)) !== null) {
      names.push(nameMatch[1]);
    }

    // Parse CSS variable declarations from the block body
    const vars = parseVars(body);

    // Assign vars to each named theme (later blocks override earlier ones)
    for (const name of names) {
      themes[name] = { ...rootVars, ...(themes[name] ?? {}), ...vars };
    }
  }

  return themes;
}

const cssPath = resolve(__dirname, '../styles.css');
const css = readFileSync(cssPath, 'utf8');
const themes = parseThemesFromCss(css);

describe('built-in theme contrast audit', () => {
  it('parses at least 10 themes from styles.css', () => {
    expect(Object.keys(themes).length).toBeGreaterThanOrEqual(10);
  });

  it('applies root defaults to every parsed theme', () => {
    for (const vars of Object.values(themes)) {
      expect(CSS_VARS.every((name) => vars[name] !== undefined)).toBe(true);
    }
  });

  for (const [name, vars] of Object.entries(themes)) {
    it(`${name} — contrast check`, () => {
      const warnings = checkThemeContrast(vars);
      if (warnings.length > 0) {
        console.warn(`\n⚠  ${name}:`);
        for (const w of warnings) {
          console.warn(
            `   ${w.fgVar} on ${w.bgVar}: ${w.ratio.toFixed(2)}:1 (need ${w.required}:1)  fg=${w.fg} bg=${w.bg}`,
          );
        }
      }
      expect(warnings).toEqual([]);
    });
  }
});

/** Hearth promises AA for accent and status text too, on every resting surface. */
describe('Hearth contrast', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    resetTerminalThemeCacheForTest();
  });

  const color = (look: string, name: CssVar): string => {
    const value = themes[look]?.[name];
    if (!value || !colord(value).isValid()) throw new Error(`${look} has no plain ${name}`);
    return value;
  };

  const TEXT: CssVar[] = [
    '--accent',
    '--link',
    '--success',
    '--error',
    '--warning',
    '--review',
    '--info',
  ];
  const SURFACES: CssVar[] = ['--bg', '--island-bg', '--bg-elevated', '--bg-input'];

  it.each(['hearth-dark', 'hearth-light'])('%s keeps accent and status text readable', (look) => {
    for (const text of TEXT) {
      for (const surface of SURFACES) {
        const ratio = colord(color(look, text)).contrast(color(look, surface));
        expect(ratio, `${text} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('keeps Hearth Dark terminal text readable and distinct from its accent', () => {
    const panel = color('hearth-dark', '--task-panel-bg');
    vi.stubGlobal('document', { documentElement: { dataset: {} }, getElementById: () => null });
    vi.stubGlobal('getComputedStyle', () => ({
      getPropertyValue: (name: string) => (name === '--task-panel-bg' ? panel : ''),
    }));

    const hearth = getTerminalTheme('hearth-dark');
    if (!('brightBlack' in hearth)) throw new Error('Hearth Dark terminal palette is missing');
    expect(hearth).toMatchObject({ background: panel, cursor: color('hearth-dark', '--accent') });
    // Fills rather than text: TUIs paint these behind other colors.
    const fills = ['background', 'cursorAccent', 'selectionBackground', 'black'];
    for (const [name, value] of Object.entries(hearth)) {
      if (fills.includes(name)) continue;
      expect(colord(value).contrast(panel), name).toBeGreaterThanOrEqual(4.5);
    }
    // Errors and warnings must not be mistaken for the copper focus accent.
    const accentHue = colord(hearth.cursor).hue();
    expect(colord(hearth.yellow).hue() - accentHue).toBeGreaterThan(15);
    expect((accentHue - colord(hearth.red).hue() + 360) % 360).toBeGreaterThan(20);
  });
});
