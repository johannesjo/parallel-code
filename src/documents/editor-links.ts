import { syntaxTree } from '@codemirror/language';
import type { EditorState, Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { isMac } from '../lib/platform';

type SyntaxNode = ReturnType<ReturnType<typeof syntaxTree>['resolveInner']>;

/** The `href` of the link or bare URL at a position, or null when it is not on one. */
export function linkAt(state: EditorState, pos: number): string | null {
  const text = (node: SyntaxNode) => state.sliceDoc(node.from, node.to).replace(/^<(.*)>$/, '$1');
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1);
  for (; node; node = node.parent) {
    if (node.name === 'URL') return text(node);
    if (node.name === 'Link') {
      const url = node.getChild('URL');
      return url ? text(url) : null;
    }
  }
  return null;
}

/**
 * Cmd/Ctrl+click on a link opens it. A plain click puts the caret in the
 * link's text to edit it, so following one needs the modifier.
 */
export function openLinksOnModifierClick(open: (href: string) => void): Extension {
  return EditorView.domEventHandlers({
    click: (event, view) => {
      if (event.button !== 0 || !(isMac ? event.metaKey : event.ctrlKey)) return false;
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
      const href = pos === null ? null : linkAt(view.state, pos);
      if (!href) return false;
      event.preventDefault();
      open(href);
      return true;
    },
  });
}
