/**
 * Contrast audit for all built-in themes.
 * Parses styles.css, extracts CSS variable values per theme, and runs
 * checkThemeContrast() against each. Any warning fails the test so built-in
 * presets cannot regress below the supported contrast thresholds.
 * Highlighted code is checked the same way, on the backgrounds of diff lines.
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { colord } from 'colord';
import { describe, it, expect } from 'vitest';
import { checkThemeContrast } from './custom-theme';
import type { CssVar } from './custom-theme';
import { CSS_VARS } from './custom-theme';
import { LOOK_PRESETS } from './look';
import { highlightLines } from './shiki-highlighter';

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

type Rgba = { r: number; g: number; b: number; a: number };

/** Paints one colour over an opaque one, as the translucent tints are. */
function paint(top: Rgba, under: Rgba): Rgba {
  const channel = (key: 'r' | 'g' | 'b') => top[key] * top.a + under[key] * (1 - top.a);
  return { r: channel('r'), g: channel('g'), b: channel('b'), a: 1 };
}

/** The share a declaration in styles.css mixes in, so the test follows the stylesheet. */
function shareIn(selector: string, property: string, mixed: CssVar): number {
  const start = css.indexOf(`\n${selector} {`);
  const body = css.slice(start, css.indexOf('}', start));
  const share = new RegExp(`\\s${property}: color-mix\\(in srgb, var\\(${mixed}\\) (\\d+)%`).exec(
    body,
  );
  if (start < 0 || !share) throw new Error(`${selector}: ${property} no longer mixes ${mixed}`);
  return Number(share[1]) / 100;
}

describe('small text on the surfaces it sits on', () => {
  const SURFACES: CssVar[] = [
    '--island-bg',
    '--task-container-bg',
    '--task-panel-bg',
    '--bg-elevated',
  ];
  // Contrast is the same both ways round, so this also covers badges and filled
  // buttons, which put --island-bg on a status colour.
  const TEXT: CssVar[] = [
    '--fg-muted',
    '--fg-subtle',
    '--link',
    '--error',
    '--warning',
    '--success',
    '--review',
  ];
  const trayTint = shareIn('.sidebar-attention-tray', 'background', '--warning');
  const trayText = shareIn('.sidebar-attention-row > :not(.task-item-head)', '--fg-subtle', '--fg');

  for (const [name, vars] of Object.entries(themes)) {
    const colour = (value: string): Rgba => {
      const reference = /^var\((--[\w-]+)\)$/.exec(value);
      return reference ? of(reference[1] as CssVar) : colord(value).toRgb();
    };
    const of = (name: CssVar): Rgba => colour(vars[name] ?? '');
    const tooFaint = (pairs: [string, Rgba, Rgba][]) =>
      pairs
        .map(([label, text, surface]) => [label, colord(text).contrast(colord(surface))] as const)
        .filter(([, ratio]) => ratio < 4.5)
        .map(([label, ratio]) => `${label} ${ratio.toFixed(2)}`);

    it(`${name}: panels and dialogs`, () => {
      const pairs = SURFACES.flatMap((surface) =>
        TEXT.map((text): [string, Rgba, Rgba] => [`${text} on ${surface}`, of(text), of(surface)]),
      );
      expect(tooFaint(pairs)).toEqual([]);
    });

    it(`${name}: sidebar and its "Needs you" tray`, () => {
      // The sidebar has no surface of its own, except in the Islands looks: it
      // sits on the app background, where any stop of the gradient can be behind it.
      const stops = name.startsWith('islands-')
        ? [of('--island-bg')]
        : (vars['--bg']?.match(/#[\da-f]{3,8}\b/gi) ?? []).map(colour);
      expect(stops.length).toBeGreaterThan(0);
      const [fg, muted, amber] = [of('--fg'), of('--fg-muted'), of('--warning')];
      const secondary = paint({ ...fg, a: trayText }, muted);
      const pairs = stops.flatMap((stop, i): [string, Rgba, Rgba][] => {
        const tray = paint({ ...amber, a: trayTint }, stop);
        const selected = paint(of('--bg-selected-subtle'), tray);
        return [
          [`--fg-subtle on stop ${i}`, of('--fg-subtle'), stop],
          [`secondary text in the tray on stop ${i}`, secondary, tray],
          [`--warning in the tray on stop ${i}`, amber, tray],
          [`--warning on a selected row in the tray on stop ${i}`, amber, selected],
        ];
      });
      expect(tooFaint(pairs)).toEqual([]);
    });
  }
});

describe('code colours', () => {
  const rule = /((?:html\[data-look='[^']+'\],?\s*)+)\{(\s*--code-[^}]*)\}/.exec(css);
  const lightLooks = Array.from(rule?.[1].matchAll(/data-look='([^']+)'/g) ?? [], (m) => m[1]);
  const lightColors = new Map(
    Array.from(rule?.[2].matchAll(/(--code-\w+):\s*(#\w{6})/g) ?? [], (m) => [m[1], m[2]]),
  );

  /** The variables highlighted code is coloured with, each with its colour on dark looks. */
  async function codeColors(): Promise<Map<string, string>> {
    const samples = [
      ['tsx', '// Converted once.\nexport const Wind = (props) => <b id="a">{label(12)}</b>;'],
      ['tsx', 'const metric = /^(km|m)\\.$/.test(`${unit}`);'],
      ['json', '{"km" 12}'],
    ];
    const html = await Promise.all(samples.map(([lang, code]) => highlightLines(code, lang)));
    const styles =
      html
        .flat()
        .join('')
        .match(/(?<=style="color:)[^"]*/g) ?? [];
    return new Map(
      styles.map((style) => {
        const variable = /^var\((--code-\w+), (#\w{6})\)$/.exec(style);
        if (!variable) throw new Error(`Not a code colour: ${style}`);
        return [variable[1], variable[2]];
      }),
    );
  }

  it('are set for every light look, and only there', async () => {
    const light = LOOK_PRESETS.filter(({ tone }) => tone === 'light').map(({ id }) => id);
    expect(lightLooks.sort()).toEqual(light.sort());
    expect([...lightColors.keys()].sort()).toEqual([...(await codeColors()).keys()].sort());
  });

  /** What a tint shows as over an opaque colour. */
  const over = (tint: string, backdrop: string, a = colord(tint).alpha()): string =>
    colord(paint({ ...colord(tint).toRgb(), a }, colord(backdrop).toRgb())).toHex();

  it.each(Object.entries(themes))('%s — readable on diff lines', async (look, vars) => {
    const colors = lightLooks.includes(look) ? lightColors : await codeColors();
    // The backgrounds ScrollingDiffView draws lines on.
    const plain = over(vars['--fg'] ?? '', vars['--bg-elevated'] ?? '', 0.06);
    const lines = {
      plain,
      added: over(vars['--diff-add-bg'] ?? '', plain),
      removed: over(vars['--diff-remove-bg'] ?? '', plain),
    };
    const faint = Object.entries(lines).flatMap(([line, background]) =>
      Array.from(colors, ([name, color]) => ({
        line,
        name,
        ratio: colord(color).contrast(background),
      })).filter(({ ratio }) => ratio < 4.5),
    );
    expect(faint).toEqual([]);
  });
});
