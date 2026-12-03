import headless from '@xterm/headless';
import { afterEach, describe, expect, it } from 'vitest';
import { trackPrintWidths } from './terminalPrintWidths';

const terms: headless.Terminal[] = [];

function setUp(cols: number, scrollback = 100) {
  const term = new headless.Terminal({ cols, rows: 4, scrollback, allowProposedApi: true });
  terms.push(term);
  return { term, widths: trackPrintWidths(term) };
}

const write = (term: headless.Terminal, data: string) =>
  new Promise<void>((resolve) => term.write(data, resolve));

afterEach(() => {
  while (terms.length) terms.pop()?.dispose();
});

describe('trackPrintWidths', () => {
  it('knows only the current width before any resize', async () => {
    const { term, widths } = setUp(19);
    await write(term, 'a\r\nb\r\n');
    expect(widths.widthsAt(0)).toEqual([19]);
  });

  it('remembers the width rows were printed at across narrowing and widening', async () => {
    const { term, widths } = setUp(19);
    await write(term, 'printed at nineteen\r\n');
    term.resize(15, 4);
    // Narrowing reflows the 19-cell row over rows 0 and 1.
    expect(term.buffer.active.getLine(1)?.isWrapped).toBe(true);
    expect(widths.widthsAt(1)).toEqual([15, 19]);
    expect(widths.widthsAt(2)).toEqual([15]);
    // More than a screen of output: a TUI can't have redrawn row 0 at 15.
    await write(term, 'at fifteen\r\n\r\n\r\n\r\n\r\n');
    term.resize(30, 4);
    // Widening joins the fragments again.
    await write(term, 'at thirty\r\n');

    expect(widths.widthsAt(0)).toEqual([30, 19]);
    expect(widths.widthsAt(1)).toEqual([30, 15]);
    expect(widths.widthsAt(6)).toEqual([30]);
  });

  it('keeps the width from before a drag of several resizes', async () => {
    const { term, widths } = setUp(19);
    await write(term, 'printed at nineteen\r\n');
    for (const cols of [18, 17, 16, 25]) term.resize(cols, 4);
    expect(widths.widthsAt(0)).toEqual([25, 19]);
  });

  it('forgets a width once its rows leave the scrollback', async () => {
    const { term, widths } = setUp(19, 2);
    await write(term, 'old\r\n');
    term.resize(30, 4);
    expect(widths.widthsAt(0)).toEqual([30, 19]);
    await write(term, '1\r\n2\r\n3\r\n4\r\n5\r\n6\r\n7\r\n8\r\n');
    expect(widths.widthsAt(0)).toEqual([30]);
  });

  it('remembers the width across a resize while the alternate screen is up', async () => {
    const { term, widths } = setUp(19);
    await write(term, 'normal\r\n\x1b[?1049h');
    term.resize(30, 4);
    term.resize(25, 4);
    expect(widths.widthsAt(0)).toEqual([25]);
    await write(term, '\x1b[?1049l');
    expect(widths.widthsAt(0)).toEqual([25, 19]);
  });

  it('keeps the width of rows a TUI redrew in place between two resizes', async () => {
    const { term, widths } = setUp(60);
    await write(term, 'x\r\n');
    term.resize(40, 4);
    // The redraw leaves the cursor on the line it started from.
    await write(term, '\x1b[1A\rredrawn\r\n');
    term.resize(30, 4);
    expect(widths.widthsAt(0)).toEqual([30, 60, 40]);
  });

  it('gives alternate-screen rows only the current width', async () => {
    const { term, widths } = setUp(19);
    await write(term, 'normal\r\n');
    term.resize(30, 4);
    await write(term, '\x1b[?1049h');
    expect(widths.widthsAt(0)).toEqual([30]);
  });

  it('keeps the width of rows a TUI redrew between two resizes', async () => {
    const { term, widths } = setUp(60);
    await write(term, 'x\r\n');
    term.resize(40, 4);
    // Like Ink: move up over the rows it shows and print them again at 40.
    await write(term, '\x1b[1Aredrawn\r\nat forty\r\n');
    term.resize(30, 4);
    expect(widths.widthsAt(0)).toEqual([30, 60, 40]);
  });
});
