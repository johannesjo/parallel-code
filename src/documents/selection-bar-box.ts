import { EditorSelection, type Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** A selection that ends at the start of a line does not include that line. */
export function lastSelectedPos(doc: Text, from: number, to: number): number {
  return to > from && doc.lineAt(to).from === to ? to - 1 : to;
}

/**
 * The box, in window coordinates, the editor's selection bar stands on: from
 * the selection start to the end of its first visual line, down to its last
 * line. The bar lines up with the box's right edge, so it stays over the
 * selected text of the first line, never over the text before it.
 */
export function selectionBarBox(
  view: Pick<EditorView, 'state' | 'coordsAtPos' | 'moveToLineBoundary'>,
): Box | null {
  const { from, to, empty } = view.state.selection.main;
  if (empty) return null;
  const last = lastSelectedPos(view.state.doc, from, to);
  const lineEnd = view.moveToLineBoundary(EditorSelection.cursor(from, 1), true).head;
  const start = view.coordsAtPos(from, 1);
  const firstLineEnd = view.coordsAtPos(Math.min(last, lineEnd), -1);
  const end = view.coordsAtPos(last, -1);
  if (!start || !firstLineEnd || !end) return null;
  return { left: start.left, right: firstLineEnd.right, top: start.top, bottom: end.bottom };
}
