import { EditorSelection, EditorState, type SelectionRange } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { lastSelectedPos, selectionBarBox } from './selection-bar-box';

/**
 * A stand-in layout: 10px characters, 20px lines, and lines that wrap after
 * `wrap` characters. Only the parts of the view the box reads.
 */
function layout(doc: string, [from, to]: [number, number], wrap = 100) {
  const state = EditorState.create({ doc, selection: EditorSelection.single(from, to) });
  /** The visual line a position is on, and where on it, leaning back (-1) or forward (1). */
  const place = (pos: number, side: number) => {
    const line = state.doc.lineAt(pos);
    let row = 0;
    for (let n = 1; n < line.number; n++)
      row += Math.max(1, Math.ceil(state.doc.line(n).length / wrap));
    let col = pos - line.from;
    // At a wrap point, leaning back stays at the end of the earlier row.
    const back = side < 0 && col > 0 && col % wrap === 0;
    const wrapsBefore = Math.floor(col / wrap) - (back ? 1 : 0);
    col -= wrapsBefore * wrap;
    return { line, row: row + wrapsBefore, col, rowStart: pos - col };
  };
  return {
    state,
    coordsAtPos: (pos: number, side = 1) => {
      const { row, col } = place(pos, side);
      return { left: col * 10, right: col * 10, top: row * 20, bottom: row * 20 + 20 };
    },
    moveToLineBoundary: (start: SelectionRange, forward: boolean) => {
      const { line, rowStart } = place(start.head, start.assoc);
      const end = forward ? Math.min(line.to, rowStart + wrap) : rowStart;
      return EditorSelection.cursor(end, forward ? -1 : 1);
    },
  };
}

const LINES = 'alpha beta\ngamma\ndelta epsilon zeta';

describe('the box the editor selection bar stands on', () => {
  it('spans a selection within one line', () => {
    expect(selectionBarBox(layout(LINES, [11, 16]))).toEqual({
      left: 0,
      right: 50,
      top: 20,
      bottom: 40,
    });
  });

  it('runs from the selection start to the end of its first line, down to its last line', () => {
    // From "beta" to the end of "gamma": over "beta", not the text before it.
    expect(selectionBarBox(layout(LINES, [6, 16]))).toEqual({
      left: 60,
      right: 100,
      top: 0,
      bottom: 40,
    });
  });

  it('leaves out the line a selection ends at the start of', () => {
    expect(selectionBarBox(layout(LINES, [6, 17]))).toEqual({
      left: 60,
      right: 100,
      top: 0,
      bottom: 40,
    });
    // A triple-clicked line: the line itself, not the start of the next.
    expect(selectionBarBox(layout(LINES, [0, 11]))).toEqual({
      left: 0,
      right: 100,
      top: 0,
      bottom: 20,
    });
  });

  it('ends its first line where the line wraps', () => {
    const long = 'x'.repeat(30);
    expect(selectionBarBox(layout(long, [5, 25], 20))).toEqual({
      left: 50,
      right: 200,
      top: 0,
      bottom: 40,
    });
  });

  it('has no box without a selection', () => {
    expect(selectionBarBox(layout(LINES, [4, 4]))).toBeNull();
  });
});

describe('the last selected position', () => {
  it('steps back off the start of a line the selection only touches', () => {
    const { doc } = EditorState.create({ doc: LINES });
    expect(lastSelectedPos(doc, 6, 17)).toBe(16);
    expect(lastSelectedPos(doc, 6, 16)).toBe(16);
    expect(lastSelectedPos(doc, 11, 11)).toBe(11);
  });
});
