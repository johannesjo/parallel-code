import headless from '@xterm/headless';
import { describe, expect, it, vi } from 'vitest';
import {
  computeTerminalLinks as computeLinks,
  computeThreadLinks,
  createTerminalHttpLinkHandler,
  lookUpTerminalLink,
  type TerminalLink,
  matchBareFileNames,
  matchTerminalPaths,
  normalizeHttpUrl,
  terminalLinkFilePath,
  terminalLinkLine,
} from './terminalLinks';
import type { TerminalBuffer, TerminalBufferCell } from './terminalLinkRows';
import { trackPrintWidths } from './terminalPrintWidths';

/** Links around a row of a buffer that was never resized: rows have their printed width. */
const computeTerminalLinks = (buffer: TerminalBuffer, row: number) =>
  computeLinks(buffer, row, { widthsAt: (r) => [buffer.getLine(r)?.length ?? 0] });

/**
 * Build a fake xterm buffer from ASCII row specs. Each row is padded to `cols`
 * cells (width 1, matching real single-width chars); this exercises the same
 * cell-walking the real provider does without pulling in xterm.
 */
function makeBuffer(rows: { text: string; wrapped?: boolean }[], cols = 20): TerminalBuffer {
  const cell = (ch: string): TerminalBufferCell => ({
    getChars: () => ch,
    getWidth: () => 1,
  });
  const lines = rows.map((r) => ({
    length: cols,
    isWrapped: !!r.wrapped,
    translateToString: (trimRight?: boolean) =>
      trimRight ? r.text.replace(/\s+$/, '') : r.text.padEnd(cols, ' '),
    getCell: (x: number) => (x < cols ? cell(x < r.text.length ? r.text[x] : ' ') : undefined),
  }));
  return {
    getLine: (y: number) => (y >= 0 && y < lines.length ? lines[y] : undefined),
    getNullCell: () => cell(' '),
  };
}

/**
 * Build a fake buffer from explicit cells so wide (2-cell) characters can be
 * modeled. A wide glyph is one width-2 cell followed by a width-0 spacer, and an
 * empty cell is width-1 with `chars: ''` — matching real xterm. `getCell` returns
 * a fresh cell (ignoring the reuse arg); the helpers under test read from the
 * return value and copy `chars` before any re-fetch, so this is faithful enough.
 */
interface FakeCell {
  chars: string;
  width: number;
}
const w1 = (ch: string): FakeCell => ({ chars: ch, width: 1 });
const wide = (ch: string): FakeCell[] => [
  { chars: ch, width: 2 },
  { chars: '', width: 0 },
];
const asCells = (s: string): FakeCell[] => [...s].map(w1);

function cellBuffer(
  rows: { cells: FakeCell[]; wrapped?: boolean }[],
  cols: number,
): TerminalBuffer {
  const EMPTY: FakeCell = { chars: '', width: 1 };
  const toCell = (c: FakeCell): TerminalBufferCell => ({
    getChars: () => c.chars,
    getWidth: () => c.width,
  });
  const lines = rows.map((r) => {
    const cells = r.cells.slice();
    while (cells.length < cols) cells.push(EMPTY);
    return {
      length: cols,
      isWrapped: !!r.wrapped,
      translateToString: (trimRight?: boolean) => {
        const s = cells.map((c) => (c.width === 0 ? '' : c.chars === '' ? ' ' : c.chars)).join('');
        return trimRight ? s.replace(/\s+$/, '') : s;
      },
      getCell: (x: number) => (x < cols ? toCell(cells[x]) : undefined),
    };
  });
  return {
    getLine: (y: number) => (y >= 0 && y < lines.length ? lines[y] : undefined),
    getNullCell: () => toCell(EMPTY),
  };
}

function event(overrides: Partial<MouseEvent> = {}) {
  return {
    ctrlKey: false,
    metaKey: false,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    ...overrides,
  };
}

describe('normalizeHttpUrl', () => {
  it('accepts and normalizes web URLs', () => {
    expect(normalizeHttpUrl('HTTPS://EXAMPLE.COM/pr/1')).toBe('https://example.com/pr/1');
  });

  it('rejects invalid and non-web URLs', () => {
    expect(normalizeHttpUrl('file:///etc/passwd')).toBeNull();
    expect(normalizeHttpUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeHttpUrl('not a url')).toBeNull();
  });
});

describe('createTerminalHttpLinkHandler', () => {
  it('does nothing for unmodified desktop clicks when a modifier is required', () => {
    const openExternal = vi.fn();
    const e = event();
    const handler = createTerminalHttpLinkHandler({
      isMac: false,
      requireModifier: true,
      openExternal,
    });

    handler(e, 'https://example.com/');

    expect(openExternal).not.toHaveBeenCalled();
    expect(e.preventDefault).not.toHaveBeenCalled();
  });

  it('opens with Ctrl on non-mac platforms', () => {
    const openExternal = vi.fn();
    const e = event({ ctrlKey: true });
    const handler = createTerminalHttpLinkHandler({
      isMac: false,
      requireModifier: true,
      openExternal,
    });

    handler(e, 'HTTPS://EXAMPLE.COM/pr/1');

    expect(openExternal).toHaveBeenCalledWith('https://example.com/pr/1');
    expect(e.preventDefault).toHaveBeenCalledTimes(1);
    expect(e.stopPropagation).not.toHaveBeenCalled();
  });

  it('opens with Cmd on macOS', () => {
    const openExternal = vi.fn();
    const e = event({ metaKey: true });
    const handler = createTerminalHttpLinkHandler({
      isMac: true,
      requireModifier: true,
      openExternal,
    });

    handler(e, 'https://example.com/');

    expect(openExternal).toHaveBeenCalledWith('https://example.com/');
  });

  it('blocks invalid URLs after taking over the click', () => {
    const openExternal = vi.fn();
    const e = event({ ctrlKey: true });
    const handler = createTerminalHttpLinkHandler({
      isMac: false,
      requireModifier: true,
      openExternal,
    });

    handler(e, 'javascript:alert(1)');

    expect(openExternal).not.toHaveBeenCalled();
    expect(e.preventDefault).toHaveBeenCalledTimes(1);
  });

  it('reports opener failures without throwing', async () => {
    const onOpenError = vi.fn();
    const handler = createTerminalHttpLinkHandler({
      isMac: false,
      openExternal: () => Promise.reject(new Error('failed')),
      onOpenError,
    });

    handler(event(), 'https://example.com/');
    await Promise.resolve();

    expect(onOpenError).toHaveBeenCalledTimes(1);
  });
});

describe('matchTerminalPaths', () => {
  it('never links a network path', () => {
    expect(matchTerminalPaths('see //attacker.example/share/x.txt now')).toEqual([]);
    expect(matchTerminalPaths('open file:////attacker.example/share/x.txt')).toEqual([]);
    expect(matchTerminalPaths('edit /tmp/x.txt')).toEqual([{ index: 5, text: '/tmp/x.txt' }]);
  });

  it('matches absolute, relative, and bare paths with line:col suffixes', () => {
    expect(matchTerminalPaths('see /home/a/b.ts:42:10 now')).toEqual([
      { index: 4, text: '/home/a/b.ts:42:10' },
    ]);
    expect(matchTerminalPaths('open ./src/foo.tsx here')).toEqual([
      { index: 5, text: './src/foo.tsx' },
    ]);
    expect(matchTerminalPaths('edit src/store/tasks.ts')).toEqual([
      { index: 5, text: 'src/store/tasks.ts' },
    ]);
  });

  it('includes the leading dot in paths that start with a hidden directory', () => {
    expect(matchTerminalPaths('open .generated/file.html')).toEqual([
      { index: 5, text: '.generated/file.html' },
    ]);
  });

  it('keeps the leading tilde of home-relative paths', () => {
    expect(matchTerminalPaths('wrote ~/notes/plan.md:3')).toEqual([
      { index: 6, text: '~/notes/plan.md:3' },
    ]);
  });

  it('strips trailing punctuation and ignores dot-less directories', () => {
    expect(matchTerminalPaths('at (src/a.ts).')).toEqual([{ index: 4, text: 'src/a.ts' }]);
    expect(matchTerminalPaths('cd src/store/ then')).toEqual([]);
  });

  it('keeps the file:// scheme as part of the link', () => {
    expect(matchTerminalPaths('open file:///home/a/.tmp/index.html now')).toEqual([
      { index: 5, text: 'file:///home/a/.tmp/index.html' },
    ]);
  });

  it('starts a path right after the line suffix of the one before it', () => {
    expect(matchTerminalPaths('x/y.md:3:4-x/z.md')).toEqual([
      { index: 0, text: 'x/y.md:3:4' },
      { index: 11, text: 'x/z.md' },
    ]);
    expect(matchTerminalPaths('a/b.ts:12x/c.ts')).toEqual([
      { index: 0, text: 'a/b.ts:12' },
      { index: 9, text: 'x/c.ts' },
    ]);
  });

  // The pattern was once retried from every letter of a long word, and the
  // trailing punctuation from every dot of a long run: seconds for such a line.
  it('scans a very long line in linear time', { timeout: 10_000 }, () => {
    const word = 'a'.repeat(200_000);
    expect(matchTerminalPaths(`${word} src/a.ts`)).toEqual([{ index: 200_001, text: 'src/a.ts' }]);
    expect(matchTerminalPaths(`see ${word}-${word}`)).toEqual([]);
    const dots = '.'.repeat(200_000);
    expect(matchTerminalPaths(`/${dots}a`)).toEqual([{ index: 0, text: `/${dots}a` }]);
  });
});

describe('matchBareFileNames', () => {
  it('matches a file name printed without a folder, with its line suffix', () => {
    expect(matchBareFileNames('Updated random-notes.md and app.test.ts:12.')).toEqual([
      { index: 8, text: 'random-notes.md' },
      { index: 28, text: 'app.test.ts:12' },
    ]);
  });

  it('leaves paths, URLs, dotfiles and numbers to others or alone', () => {
    expect(matchBareFileNames('see src/a.ts, ./b.md, ~/c.md and a.b/c.ts')).toEqual([]);
    expect(matchBareFileNames('https://example.com/x and .env and v1.2 or 3.14')).toEqual([]);
  });
});

describe('terminalLinkFilePath', () => {
  it('strips line:col suffixes', () => {
    expect(terminalLinkFilePath('/home/a/b.ts:42:10')).toBe('/home/a/b.ts');
    expect(terminalLinkFilePath('src/a.ts:3')).toBe('src/a.ts');
  });

  it('turns file:// URLs into absolute paths', () => {
    expect(terminalLinkFilePath('file:///home/a/.tmp/index.html')).toBe('/home/a/.tmp/index.html');
  });
});

describe('terminalLinkLine', () => {
  it('reads the cited line, ignoring the column', () => {
    expect(terminalLinkLine('/home/a/b.ts:42:10')).toBe(42);
    expect(terminalLinkLine('src/a.ts:3')).toBe(3);
  });

  it('has no line without a suffix or for line 0', () => {
    expect(terminalLinkLine('src/a.ts')).toBeUndefined();
    expect(terminalLinkLine('src/a.ts:0')).toBeUndefined();
  });
});

describe('computeTerminalLinks', () => {
  it('links a path on a single unwrapped row', () => {
    const buffer = makeBuffer([{ text: '  src/a/b.ts' }]);
    const links = computeTerminalLinks(buffer, 0);
    expect(links).toHaveLength(1);
    expect(links[0].text).toBe('src/a/b.ts');
    // 1-based, inclusive: starts at the 's' (col 3), ends at the last char.
    expect(links[0].range).toEqual({ start: { x: 3, y: 1 }, end: { x: 12, y: 1 } });
  });

  it('links a path that wraps across two rows as one multi-row range', () => {
    // "src/components/TerminalView.tsx" hard-wrapped at 20 cols.
    const buffer = makeBuffer(
      [{ text: 'src/components/Termi' }, { text: 'nalView.tsx', wrapped: true }],
      20,
    );
    // Hovering either the first or the wrapped continuation row yields the link.
    for (const row of [0, 1]) {
      const links = computeTerminalLinks(buffer, row);
      expect(links).toHaveLength(1);
      expect(links[0].text).toBe('src/components/TerminalView.tsx');
      expect(links[0].range.start).toEqual({ x: 1, y: 1 });
      expect(links[0].range.end.y).toBe(2);
      // Ends at the 11th char ("x") of the continuation row.
      expect(links[0].range.end.x).toBe(11);
    }
  });

  // Agent TUIs break a token too long for a row with a real line break and indent
  // the rest, so xterm doesn't mark the next row as wrapped. Rows below are copied
  // from Claude Code 2.1.333 rendering in a 50-column terminal.
  it('joins a path an agent broke at the edge and indented on the next row', () => {
    const buffer = makeBuffer(
      [
        { text: '  File: src/components/some-deeply/nested/folder/T' },
        { text: '  erminalView.tsx:215' },
      ],
      50,
    );
    for (const row of [0, 1]) {
      expect(computeTerminalLinks(buffer, row)).toMatchObject([
        {
          text: 'src/components/some-deeply/nested/folder/TerminalView.tsx:215',
          kind: 'path',
          range: { start: { x: 9, y: 1 }, end: { x: 21, y: 2 } },
        },
      ]);
    }
  });

  it('joins a path broken a few cells short of the edge, as tool output and Codex do', () => {
    // Claude Code wraps tool output 5 cells short of the edge, under a 5-cell gutter.
    const buffer = makeBuffer(
      [
        { text: '  ⎿  src/components/some-deeply/nested/folder' },
        { text: '     /TerminalView.tsx' },
      ],
      50,
    );
    expect(computeTerminalLinks(buffer, 1).map((l) => l.text)).toEqual([
      'src/components/some-deeply/nested/folder/TerminalView.tsx',
    ]);
  });

  it.each([
    [
      'a slash',
      '(/home/johannes/',
      'tmp/lances-down-frozen-lake-948b61/dark-ice/before-and-after.jpg)',
    ],
    [
      'a hyphen',
      '(/home/johannes/tmp/lances-down-frozen-',
      'lake-948b61/dark-ice/before-and-after.jpg)',
    ],
  ])('joins a path Codex word-wrapped after %s onto an unindented row', (_, head, tail) => {
    // Codex wraps prose at word breaks, which include a path's "/" and "-", so
    // the row stops short of the edge and the rest starts flush left.
    const upper = `white cracks stand out before the ice breaks. Before and after ${head}`;
    const buffer = makeBuffer(
      [{ text: upper }, { text: `${tail} · Ice breaking` }],
      upper.length + 3,
    );
    for (const row of [0, 1]) {
      expect(computeTerminalLinks(buffer, row)).toMatchObject([
        {
          text: '/home/johannes/tmp/lances-down-frozen-lake-948b61/dark-ice/before-and-after.jpg',
          kind: 'path',
          range: { start: { x: upper.indexOf('/') + 1, y: 1 }, end: { x: tail.length - 1, y: 2 } },
        },
      ]);
    }
  });

  it('keeps a row ending in a slash apart from a next word that would have fitted after it', () => {
    const buffer = makeBuffer([{ text: 'saved to out/' }, { text: 'logs.txt and more' }], 40);
    expect(computeTerminalLinks(buffer, 1).map((l) => l.text)).toEqual(['logs.txt']);
  });

  it('keeps word-wrapped text apart when a path just happens to end at the edge', () => {
    // "and" would have fitted on the first row with the path, so no tool broke a
    // token here: the wrapper moved the next word down.
    const buffer = makeBuffer(
      [{ text: '  then open src/store/x.ts' }, { text: '  and run it' }],
      26,
    );
    expect(computeTerminalLinks(buffer, 0).map((l) => l.text)).toEqual(['src/store/x.ts']);
  });

  it('keeps a folder at the edge apart from an indented word that would have fitted', () => {
    // Filled to the wrap width and ending in "/", but "logs.txt" would have fit
    // where "out/" starts, so the wrapper moved it down whole.
    const buffer = makeBuffer([{ text: '  saved to out/' }, { text: '  logs.txt and more' }], 15);
    expect(computeTerminalLinks(buffer, 1).map((l) => l.text)).toEqual(['logs.txt']);
  });

  it('keeps a soft-wrapped row ending in a slash apart from a word that would have fitted', () => {
    const buffer = makeBuffer(
      [{ text: 'a'.repeat(20) }, { text: 'bb out/', wrapped: true }, { text: 'notes.md here' }],
      20,
    );
    expect(computeTerminalLinks(buffer, 2).map((l) => l.text)).toEqual(['notes.md']);
  });

  // Hovering a line soft-wrapped over many rows, or the row below it, once
  // rescanned the rows read around it from every character.
  it('reads a line soft-wrapped over many rows in linear time', { timeout: 10_000 }, () => {
    const cols = 4000;
    const text = `${'a'.repeat(cols * 60)} out/`;
    const rows = [];
    for (let i = 0; i < text.length; i += cols) {
      rows.push({ text: text.slice(i, i + cols), wrapped: i > 0 });
    }
    rows.push({ text: 'notes.md here' });
    const buffer = makeBuffer(rows, cols);
    expect(computeTerminalLinks(buffer, 0)).toEqual([]);
    expect(computeTerminalLinks(buffer, rows.length - 1).map((l) => l.text)).toEqual(['notes.md']);
  });

  it('keeps a URL ending in a slash apart from the next row', () => {
    const buffer = makeBuffer(
      [{ text: 'docs at https://example.com/' }, { text: 'guide/intro.md is next' }],
      30,
    );
    expect(computeTerminalLinks(buffer, 0).map((l) => l.text)).toEqual(['https://example.com/']);
  });

  it('keeps a lone dash at the end of a row apart from the next word', () => {
    const buffer = makeBuffer(
      [{ text: 'compare old and new -' }, { text: 'notes.md shows it' }],
      23,
    );
    expect(computeTerminalLinks(buffer, 1).map((l) => l.text)).toEqual(['notes.md']);
  });

  it('does not join a row that stops well short of the edge', () => {
    const buffer = makeBuffer(
      [
        { text: '  File: src/components/some-deeply/nested/f' },
        { text: '  older/TerminalView.tsx' },
      ],
      50,
    );
    expect(computeTerminalLinks(buffer, 0)).toEqual([]);
    expect(computeTerminalLinks(buffer, 1).map((l) => l.text)).toEqual(['older/TerminalView.tsx']);
  });

  it('joins a URL an agent broke, as Codex prints links it does not tag', () => {
    // Codex wraps one cell short of the edge and indents the rest by two.
    const buffer = makeBuffer(
      [
        { text: '• Open https://github.com/johannesjo/parallel-code/pull/351#iss' },
        { text: '  uecomment-1234567890 to see it' },
      ],
      64,
    );
    expect(computeTerminalLinks(buffer, 1)).toEqual([
      {
        text: 'https://github.com/johannesjo/parallel-code/pull/351#issuecomment-1234567890',
        kind: 'url',
        range: { start: { x: 8, y: 1 }, end: { x: 22, y: 2 } },
      },
    ]);
  });

  it('joins a URL in tool output, broken five cells short of the edge', () => {
    // Copied from Claude Code 2.1.333 at 50 columns.
    const buffer = makeBuffer(
      [
        { text: '  ⎿  https://github.com/johannesjo/parallel-c' },
        { text: '     ode/pull/351#issuecomment-1234567890' },
      ],
      50,
    );
    expect(computeTerminalLinks(buffer, 0)).toEqual([
      {
        text: 'https://github.com/johannesjo/parallel-code/pull/351#issuecomment-1234567890',
        kind: 'url',
        range: { start: { x: 6, y: 1 }, end: { x: 41, y: 2 } },
      },
    ]);
  });

  it('joins a URL an agent broke across three rows, from any of them', () => {
    const buffer = makeBuffer(
      [
        { text: '  See https://example.com/aaaa' },
        { text: '  bbbbbbbbbbbbbbbbbbbbbbbbbbbb' },
        { text: '  cccc/end for details' },
      ],
      30,
    );
    for (const row of [0, 1, 2]) {
      expect(computeTerminalLinks(buffer, row)).toEqual([
        {
          text: 'https://example.com/aaaabbbbbbbbbbbbbbbbbbbbbbbbbbbbcccc/end',
          kind: 'url',
          range: { start: { x: 7, y: 1 }, end: { x: 10, y: 3 } },
        },
      ]);
    }
  });

  it('joins rows xterm wrapped to an agent break, as after narrowing the pane', () => {
    const buffer = makeBuffer(
      [
        { text: '  File: src/componen' },
        { text: 'ts/terminal/Terminal', wrapped: true },
        { text: '  View.tsx:42' },
      ],
      20,
    );
    for (const row of [0, 1, 2]) {
      expect(computeTerminalLinks(buffer, row)).toMatchObject([
        {
          text: 'src/components/terminal/TerminalView.tsx:42',
          kind: 'path',
          range: { start: { x: 9, y: 1 }, end: { x: 13, y: 3 } },
        },
      ]);
    }
  });

  // Rows an agent broke at 19 columns, read back at another width.
  const printedAt19 = { widthsAt: (row: number) => [row < 4 ? 19 : 0] };
  const fullPath = '/home/u/screenshots/2026/a.png';

  it('joins an agent break printed at a width the pane was widened from', () => {
    const buffer = makeBuffer(
      [{ text: '  see /home/u/scree' }, { text: '  nshots/2026/a.png' }],
      30,
    );
    for (const row of [0, 1]) {
      expect(computeLinks(buffer, row, printedAt19)).toMatchObject([
        { text: fullPath, range: { start: { x: 7, y: 1 }, end: { x: 19, y: 2 } } },
      ]);
    }
  });

  it('joins an agent break the pane reflowed when it was narrowed', () => {
    // Explicit cells: the blank cells after a reflowed fragment hold nothing.
    const buffer = cellBuffer(
      [
        { cells: asCells('  see /home/u/s') },
        { cells: asCells('cree'), wrapped: true },
        { cells: asCells('  nshots/2026/a') },
        { cells: asCells('.png'), wrapped: true },
      ],
      15,
    );
    for (const row of [0, 1, 2, 3]) {
      expect(computeLinks(buffer, row, printedAt19), `row ${row}`).toMatchObject([
        { text: fullPath, range: { start: { x: 7, y: 1 }, end: { x: 4, y: 4 } } },
      ]);
    }
  });

  it('joins an agent break after narrowing pushed a wide character to the next row', async () => {
    const term = new headless.Terminal({ cols: 19, rows: 6, allowProposedApi: true });
    const widths = trackPrintWidths(term);
    await new Promise<void>((resolve) =>
      term.write('aaaaaaaaaaaaa写 /bb\r\n  cccccccccc/x.png\r\n', resolve),
    );
    // At 14 columns 写 no longer fits after the 13 a's: xterm leaves the cell blank.
    term.resize(14, 6);
    // Rows 1-3 hold the link; row 0 holds the a's.
    for (const row of [1, 2, 3]) {
      expect(computeLinks(term.buffer.active, row, widths), `row ${row}`).toMatchObject([
        { text: '/bbcccccccccc/x.png', range: { start: { x: 4, y: 2 }, end: { x: 4, y: 4 } } },
      ]);
    }
    term.dispose();
  });

  it('keeps indented rows apart when they end short of the width they were printed at', () => {
    const buffer = makeBuffer(
      [{ text: '  see src/a/b.ts' }, { text: '  src/lib/terminal.ts' }],
      30,
    );
    expect(computeLinks(buffer, 0, printedAt19)).toEqual([
      { text: 'src/a/b.ts', kind: 'path', range: { start: { x: 7, y: 1 }, end: { x: 16, y: 1 } } },
    ]);
  });

  it("offers each row's own links in case a joined path was two paths", () => {
    // The first path fills its row, so it may be the head of one long path or a
    // whole path above another; only the file system can tell.
    const buffer = makeBuffer(
      [
        { text: '  src/components/terminal/TerminalView.tsx' },
        { text: '  src/lib/terminalLinks.ts' },
      ],
      42,
    );
    expect(computeTerminalLinks(buffer, 0)).toEqual([
      {
        text: 'src/components/terminal/TerminalView.tsxsrc/lib/terminalLinks.ts',
        kind: 'path',
        range: { start: { x: 3, y: 1 }, end: { x: 26, y: 2 } },
        fallback: [
          {
            text: 'src/components/terminal/TerminalView.tsx',
            kind: 'path',
            range: { start: { x: 3, y: 1 }, end: { x: 42, y: 1 } },
          },
        ],
      },
    ]);
  });

  it('keeps flush-left rows apart, as shell listings print them', () => {
    const buffer = makeBuffer(
      [{ text: 'src/components/terminal/TerminalView.tsx' }, { text: 'src/lib/terminalLinks.ts' }],
      40,
    );
    expect(computeTerminalLinks(buffer, 0)).toEqual([
      {
        text: 'src/components/terminal/TerminalView.tsx',
        kind: 'path',
        range: { start: { x: 1, y: 1 }, end: { x: 40, y: 1 } },
      },
    ]);
  });

  it('keeps URLs printed one under the other apart', () => {
    const buffer = makeBuffer(
      [{ text: '  https://example.com/aaaa/bbbb' }, { text: '  https://example.com/cccc' }],
      31,
    );
    expect(computeTerminalLinks(buffer, 0).map((l) => l.text)).toEqual([
      'https://example.com/aaaa/bbbb',
    ]);
  });

  it('keeps a URL apart from the next row when it stops short of any wrap width', () => {
    // Three cells short of the edge is no agent's wrap width, so the wrapper
    // moved the URL down whole and "Done" did not fit after it.
    const buffer = makeBuffer(
      [{ text: '  https://example.com/aaaaaaaaaaaaaaa' }, { text: '  Done' }],
      40,
    );
    expect(computeTerminalLinks(buffer, 0)).toEqual([
      {
        text: 'https://example.com/aaaaaaaaaaaaaaa',
        kind: 'url',
        range: { start: { x: 3, y: 1 }, end: { x: 37, y: 1 } },
      },
    ]);
    expect(computeTerminalLinks(buffer, 1)).toEqual([]);
  });

  it("keeps the next row's own path under a URL that stops short of the edge", () => {
    const buffer = makeBuffer(
      [{ text: '- https://example.com/aaaaaaaaaaaaaaaaaa' }, { text: '  src/lib/a.ts changed' }],
      42,
    );
    expect(computeTerminalLinks(buffer, 1)).toEqual([
      {
        text: 'src/lib/a.ts',
        kind: 'path',
        range: { start: { x: 3, y: 2 }, end: { x: 14, y: 2 } },
      },
    ]);
  });

  it('links a URL once, not also the file path inside it', () => {
    const buffer = makeBuffer([{ text: 'see https://github.com/o/r/blob/main/src/a.ts' }], 50);
    expect(computeTerminalLinks(buffer, 0)).toEqual([
      {
        text: 'https://github.com/o/r/blob/main/src/a.ts',
        kind: 'url',
        range: { start: { x: 5, y: 1 }, end: { x: 45, y: 1 } },
      },
    ]);
  });

  it('marks bare file names, which need finding before they can link', () => {
    const buffer = makeBuffer([{ text: 'see notes.md' }]);
    expect(computeTerminalLinks(buffer, 0)).toEqual([
      { text: 'notes.md', kind: 'bare', range: { start: { x: 5, y: 1 }, end: { x: 12, y: 1 } } },
    ]);
  });

  it('does not join across a non-wrapped boundary', () => {
    const buffer = makeBuffer([{ text: 'src/a.ts' }, { text: 'other/b.ts', wrapped: false }]);
    const links = computeTerminalLinks(buffer, 0);
    expect(links.map((l) => l.text)).toEqual(['src/a.ts']);
  });

  it('offsets columns past a wide (2-cell) character before the path', () => {
    // "中 src/a.ts": the CJK glyph spans two cells, so the path's 's' sits at
    // column 4, not 3. A naive one-cell-per-char mapping would report column 3.
    const buffer = cellBuffer([{ cells: [...wide('中'), w1(' '), ...asCells('src/a.ts')] }], 20);
    const links = computeTerminalLinks(buffer, 0);
    expect(links).toHaveLength(1);
    expect(links[0].text).toBe('src/a.ts');
    expect(links[0].range).toEqual({ start: { x: 4, y: 1 }, end: { x: 11, y: 1 } });
  });

  it('skips the phantom cell left when a wide char wraps to the next row', () => {
    // Row 0 fills 7 cells then leaves an empty last cell because the wide glyph
    // couldn't fit; the glyph wraps to row 1, followed by the path. The empty
    // trailing cell must not consume a string position, or the path start would
    // land a cell early (on the glyph instead of the '/').
    const buffer = cellBuffer(
      [
        { cells: asCells('abcdefg') }, // 7 chars + 1 empty pad cell (the phantom)
        { cells: [...wide('中'), ...asCells('/x.ts')], wrapped: true },
      ],
      8,
    );
    const links = computeTerminalLinks(buffer, 0);
    expect(links).toHaveLength(1);
    expect(links[0].text).toBe('/x.ts');
    expect(links[0].range).toEqual({ start: { x: 3, y: 2 }, end: { x: 7, y: 2 } });
  });
});

describe('lookUpTerminalLink', () => {
  const range = { start: { x: 1, y: 1 }, end: { x: 9, y: 2 } };
  const rowRange = { start: { x: 1, y: 1 }, end: { x: 4, y: 1 } };
  const joined: TerminalLink = {
    text: 'a/b.tsnotes.md',
    kind: 'path',
    range,
    fallback: [
      { text: 'a/b.ts', kind: 'path', range: rowRange },
      { text: 'notes.md', kind: 'bare', range: rowRange },
    ],
  };
  const lookups = (existing: string[]) => ({
    resolvePath: (text: string) => `/repo/${text}`,
    findBareFile: (name: string) =>
      Promise.resolve(name === 'notes.md' ? '/repo/docs/notes.md' : undefined),
    pathExists: (path: string) => Promise.resolve(existing.includes(path)),
  });

  it('opens a URL as printed', async () => {
    const link: TerminalLink = { text: 'https://example.com', kind: 'url', range };
    expect(await lookUpTerminalLink(link, lookups([]))).toEqual([
      { link, target: 'https://example.com' },
    ]);
  });

  it('links a joined path whose file exists', async () => {
    const found = await lookUpTerminalLink(joined, lookups(['/repo/a/b.tsnotes.md']));
    expect(found).toEqual([{ link: joined, target: '/repo/a/b.tsnotes.md' }]);
  });

  it("links each row's own matches when the joined path does not exist", async () => {
    const found = await lookUpTerminalLink(joined, lookups([]));
    expect(found.map(({ link, target }) => [link.text, target])).toEqual([
      ['a/b.ts', '/repo/a/b.ts'],
      ['notes.md', '/repo/docs/notes.md'],
    ]);
  });

  it("links each row's own names when a joined bare name is not found", async () => {
    // README.md fills its row, so the agent broke one name or printed two.
    const buffer = makeBuffer([{ text: '  README.md' }, { text: '  todo.md' }], 11);
    const [name] = computeTerminalLinks(buffer, 0);
    const found = await lookUpTerminalLink(name, {
      ...lookups([]),
      findBareFile: (file) => Promise.resolve(file === 'README.md' ? '/repo/README.md' : undefined),
    });
    expect(found.map(({ link, target }) => [link.text, target])).toEqual([
      ['README.md', '/repo/README.md'],
    ]);
  });

  it('drops a bare name that is not found', async () => {
    const link: TerminalLink = { text: 'missing.md', kind: 'bare', range };
    expect(await lookUpTerminalLink(link, lookups([]))).toEqual([]);
  });
});

describe('computeThreadLinks', () => {
  const threads = [{ id: 'task-1', name: 'Login fix' }];

  it('links a task name to its task', () => {
    const buffer = makeBuffer([{ text: 'Started Login fix' }]);
    expect(computeThreadLinks(buffer, 0, threads)).toEqual([
      {
        text: 'Login fix',
        taskId: 'task-1',
        range: { start: { x: 9, y: 1 }, end: { x: 17, y: 1 } },
      },
    ]);
  });

  it('leaves out a mention that overlaps another link', () => {
    const buffer = makeBuffer([{ text: 'see Login fix' }]);
    const path = { range: { start: { x: 5, y: 1 }, end: { x: 9, y: 1 } } };
    expect(computeThreadLinks(buffer, 0, threads, [path])).toEqual([]);
  });
});
