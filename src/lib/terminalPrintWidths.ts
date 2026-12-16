import type { IMarker, Terminal } from '@xterm/xterm';

// An agent breaks a long token at its own wrap width, which follows the terminal
// width at the time it prints. After a resize the rows keep that width, but xterm
// forgets it: narrowing reflows each row into soft-wrapped fragments and widening
// leaves it short of the new edge. A marker set at each resize remembers it.

/** The widths a buffer row may have been printed at. */
export interface PrintWidths {
  /** The current width plus the widths row `row` (0-based) may have been printed at before resizes. */
  widthsAt(row: number): number[];
}

interface WidthMark {
  /** The first row printed after the resize; markers follow reflow and scrollback trimming. */
  marker: IMarker;
  /** The width every row above the marker was printed at. */
  cols: number;
}

type TrackedTerminal = Pick<
  Terminal,
  'cols' | 'rows' | 'buffer' | 'onResize' | 'onWriteParsed' | 'registerMarker'
>;

/** Remember the width earlier rows were printed at each time `term` resizes. */
export function trackPrintWidths(term: TrackedTerminal): PrintWidths {
  const marks: WidthMark[] = [];
  let lastCols = term.cols;
  // xterm reflows the hidden normal buffer while the alternate screen is up, but
  // a marker can only be set on the active buffer: mark it once that closes.
  let hiddenSince: number | undefined;
  // Resizes with no output between them, like a drag, share one mark: rows above
  // it were printed at the width before the first of them. Any output may be a
  // TUI redrawing rows in place at the width between, so it ends the run.
  let wroteSinceMark = true;
  term.onWriteParsed(() => (wroteSinceMark = true));
  const mark = (printedAt: number) => {
    if (!wroteSinceMark && marks.length) return;
    wroteSinceMark = false;
    const added = { marker: term.registerMarker(0), cols: printedAt };
    marks.push(added);
    added.marker.onDispose(() => marks.splice(marks.indexOf(added), 1));
  };
  term.onResize(({ cols }) => {
    // A height change, like each step of a drag in a long pane, reflows nothing.
    if (cols === lastCols) return;
    if (term.buffer.active.type === 'normal') mark(lastCols);
    else hiddenSince ??= lastCols;
    lastCols = cols;
  });
  term.buffer.onBufferChange((buffer) => {
    if (buffer.type !== 'normal' || hiddenSince === undefined) return;
    mark(hiddenSince);
    hiddenSince = undefined;
  });
  return {
    widthsAt(row) {
      // The marks hold rows of the normal buffer; a full-screen program draws at the current width.
      if (term.buffer.active.type !== 'normal') return [term.cols];
      const widths = new Set([term.cols]);
      // The nearest mark below the row holds the width it was printed at, unless
      // a TUI redrew it after a later resize; it can only redraw rows on screen,
      // so marks within a screen below the row count as well.
      let nearest: WidthMark | undefined;
      for (const m of marks) {
        if (m.marker.line <= row) continue;
        if (m.marker.line - row <= term.rows) widths.add(m.cols);
        if (!nearest || m.marker.line < nearest.marker.line) nearest = m;
      }
      if (nearest) widths.add(nearest.cols);
      return [...widths];
    },
  };
}
