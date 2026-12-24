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
import { afterEach, describe, it, expect, vi } from 'vitest';
import { checkThemeContrast } from './custom-theme';
import type { CssVar } from './custom-theme';
import { CSS_VARS } from './custom-theme';
import { LOOK_PRESETS } from './look';
import { highlightLines } from './shiki-highlighter';
import { diffTextColor } from './status-colors';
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
const boardCss = readFileSync(resolve(__dirname, '../components/task-board.css'), 'utf8');
const sidebarCss = readFileSync(resolve(__dirname, '../components/sidebar.css'), 'utf8');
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

/** The percentage after `before` in a rule, so the test follows the stylesheet. */
function percentIn(sheet: string, selector: string, before: string): number {
  const start = sheet.indexOf(`\n${selector} {`);
  const body = sheet.slice(start, sheet.indexOf('}', start));
  const at = body.indexOf(` ${before}`);
  const percent = /^[\d.]+(?=%)/.exec(body.slice(at + before.length + 1).trimStart());
  if (start < 0 || at < 0 || !percent) throw new Error(`${selector}: no percentage in ${before}`);
  return Number(percent[0]) / 100;
}

/** The share of one colour a declaration mixes in. */
const shareIn = (sheet: string, selector: string, property: string, mixed: CssVar): number =>
  percentIn(sheet, selector, `${property}: color-mix(in srgb, var(${mixed})`);

describe('small text on the surfaces it sits on', () => {
  const SURFACES: CssVar[] = [
    '--island-bg',
    '--task-container-bg',
    '--task-panel-bg',
    '--bg-elevated',
    '--bg-input',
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
  const trayTint = shareIn(sidebarCss, '.sidebar-attention-tray', 'background', '--warning');
  const trayRow = '.sidebar-attention-reason,\n.sidebar-attention-more';
  const trayText = shareIn(sidebarCss, trayRow, 'color', '--fg');
  const CARDS = [
    { card: '.task-board-card', tint: '--fg' },
    { card: '.task-board-card:hover', tint: '--fg' },
    { card: '.task-board-card.shown', tint: '--accent' },
    { card: '.task-board-card.shown:hover', tint: '--accent' },
  ] as const;
  const cards = CARDS.map(({ card, tint }) => ({
    card,
    tint,
    share: shareIn(boardCss, card, 'background', tint),
    step: percentIn(boardCss, card, '--step:'),
  }));
  const failedTint = shareIn(boardCss, '.task-board-card.close-failed', 'background', '--error');
  const atRest = /\n:is\(\.task-canvas-panel, \.diff-task-notes\) \{\s*opacity: ([\d.]+);/.exec(
    css,
  );
  const diffShare = {
    '--success': shareIn(boardCss, '.task-board-diff .add', 'color', '--success'),
    '--error': shareIn(boardCss, '.task-board-diff .rem', 'color', '--error'),
  };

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

    it(`${name}: a canvas that does not have the keyboard`, () => {
      const [a, panel] = [Number(atRest?.[1]), of('--task-panel-bg')];
      expect(a).toBeGreaterThan(0);
      const muted = paint({ ...of('--fg-muted'), a }, panel);
      expect(tooFaint([['--fg-muted', muted, panel]])).toEqual([]);
    });

    // The sidebar and the board have no surface of their own, except in the Islands looks: they
    // sit on the app background, where any stop of the gradient can be behind them.
    const stops = name.startsWith('islands-')
      ? [of('--island-bg')]
      : (vars['--bg']?.match(/#[\da-f]{3,8}\b/gi) ?? []).map(colour);

    it(`${name}: sidebar and its "Needs you" tray`, () => {
      expect(stops.length).toBeGreaterThan(0);
      const [fg, muted, amber] = [of('--fg'), of('--fg-muted'), of('--warning')];
      const secondary = paint({ ...fg, a: trayText }, muted);
      const pairs = stops.flatMap((stop, i): [string, Rgba, Rgba][] => {
        const tray = paint({ ...amber, a: trayTint }, stop);
        const selected = paint(of('--bg-selected-subtle'), tray);
        return [
          ...TEXT.map((text): [string, Rgba, Rgba] => [`${text} on stop ${i}`, of(text), stop]),
          [`secondary text in the tray on stop ${i}`, secondary, tray],
          [`--warning in the tray on stop ${i}`, amber, tray],
          [`--warning on a selected row in the tray on stop ${i}`, amber, selected],
        ];
      });
      expect(tooFaint(pairs)).toEqual([]);
    });

    it(`${name}: board cards`, () => {
      const stepped = (text: CssVar, step: number) => paint({ ...of('--fg'), a: step }, of(text));
      const small = stops.flatMap((stop, i) =>
        cards.flatMap(({ card, tint, share, step }) => {
          const surface = paint({ ...of(tint), a: share }, stop);
          return (['--fg-muted', '--fg-subtle'] as const).map((text): [string, Rgba, Rgba] => [
            `${text} on ${card} on stop ${i}`,
            stepped(text, step),
            surface,
          ]);
        }),
      );
      const [plain] = cards;
      const lines = (colour: '--success' | '--error') =>
        paint({ ...of(colour), a: diffShare[colour] }, stepped('--fg-muted', plain.step));
      const status = stops.flatMap((stop, i): [string, Rgba, Rgba][] => {
        const card = paint({ ...of('--fg'), a: plain.share }, stop);
        const failed = paint({ ...of('--error'), a: failedTint }, stop);
        return [
          [`--warning on stop ${i}`, of('--warning'), card],
          [`--error on stop ${i}`, of('--error'), card],
          [`lines added on stop ${i}`, lines('--success'), card],
          [`lines removed on stop ${i}`, lines('--error'), card],
          [`--error on a failed card on stop ${i}`, of('--error'), failed],
          [`--fg-muted on a failed card on stop ${i}`, stepped('--fg-muted', plain.step), failed],
          [`--fg-subtle on a failed card on stop ${i}`, stepped('--fg-subtle', plain.step), failed],
        ];
      });
      expect(tooFaint([...small, ...status])).toEqual([]);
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
    const plain = vars['--bg-elevated'] ?? '';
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

  it.each(Object.entries(themes))(
    '%s — readable numbers, signs and counts in a diff',
    (_, vars) => {
      const share = Number(/(\d+)%/.exec(diffTextColor(''))?.[1]) / 100;
      const text = (name: CssVar) => over(vars[name] ?? '', vars['--fg'] ?? '', share);
      const plain = vars['--bg-elevated'] ?? '';
      const header = over(plain, '#ffffff', 0.96);
      const added = over(vars['--diff-add-bg'] ?? '', plain);
      const removed = over(vars['--diff-remove-bg'] ?? '', plain);
      const pairs: [string, string, string][] = [
        ...[plain, added, removed].map((line): [string, string, string] => [
          'line number',
          text('--fg-subtle'),
          line,
        ]),
        ['+ sign', text('--success'), added],
        ['− sign', text('--error'), removed],
        ['added', text('--success'), header],
        ['removed', text('--error'), header],
        ['modified', text('--warning'), header],
      ];
      const faint = pairs
        .map(([label, color, background]) => [label, colord(color).contrast(background)] as const)
        .filter(([, ratio]) => ratio < 4.5);
      expect(faint).toEqual([]);
    },
  );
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
