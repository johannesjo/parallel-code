/**
 * Comment marks for the document's live editor: the commented passage, or the
 * words picked in it, gets a small number at its end, the number the Comments
 * panel gives it. The text itself stays plain to read; it is shaded only while
 * its comment is pointed at (see lightCommentMark). Positions map through
 * edits, so a mark follows its text as the reader types above it.
 */
import { EditorState, Facet, StateEffect, StateField, type Extension } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, WidgetType } from '@codemirror/view';
import { normalizeLineEndings } from '../lib/canvas-blocks';
import type { AnchorExcerpt } from './types';

/** A comment's passage as the lines the rendered document puts it on. */
export interface CommentLines {
  id: string;
  startLine: number;
  endLine: number;
  /** The words the comment was made on, when only some of the lines were picked. */
  excerpt?: AnchorExcerpt;
}

interface MarkOptions {
  /** The comment's number in the panel; undefined while it has none (it is not listed). */
  numberOf: (id: string) => number | undefined;
  /** The comment's number was clicked. */
  onOpen: (id: string) => void;
  /** The pointer came onto a comment's number (its element) or left it (null). */
  onHover: (id: string, number: HTMLElement | null) => void;
}

interface Mark {
  id: string;
  from: number;
  to: number;
}

interface MarksState {
  marks: readonly Mark[];
  /** The comment whose passage is shaded, or null. */
  lit: string | null;
  decorations: DecorationSet;
}

const markOptions = Facet.define<MarkOptions, MarkOptions>({
  combine: (values) =>
    values[0] ?? { numberOf: () => undefined, onOpen: () => undefined, onHover: () => undefined },
});

const placeMarks = StateEffect.define<{ source: string; comments: readonly CommentLines[] }>();
const renumberMarks = StateEffect.define<null>();
const lightMark = StateEffect.define<string | null>();

/** Shades the passage of comment `id`, or of none. */
export const lightCommentMark = (id: string | null): StateEffect<unknown> => lightMark.of(id);

/** Redraws the numbers; the host sends it when the panel's order changes. */
export const renumberCommentMarks: StateEffect<null> = renumberMarks.of(null);

/**
 * Puts the marks on the lines the rendered document reports. `source` is the
 * text those lines were read from: the effect is ignored while the editor's
 * text differs (unsaved edits), so lines never land on the wrong text.
 */
export const placeCommentMarks = (
  source: string,
  comments: readonly CommentLines[],
): StateEffect<unknown> => placeMarks.of({ source, comments });

class NumberWidget extends WidgetType {
  constructor(
    readonly id: string,
    readonly number: number,
    readonly options: MarkOptions,
  ) {
    super();
  }

  override eq(other: NumberWidget): boolean {
    return other.id === this.id && other.number === this.number;
  }

  override toDOM(): HTMLElement {
    const dom = document.createElement('button');
    dom.type = 'button';
    dom.className = 'cm-comment-number';
    dom.textContent = String(this.number);
    dom.setAttribute('aria-label', `Comment ${this.number}`);
    dom.setAttribute('data-comment-id', this.id);
    // Keeps the caret where it was; the click only opens the comment.
    dom.addEventListener('mousedown', (event) => event.preventDefault());
    dom.addEventListener('click', () => this.options.onOpen(this.id));
    dom.addEventListener('mouseenter', () => this.options.onHover(this.id, dom));
    dom.addEventListener('mouseleave', () => this.options.onHover(this.id, null));
    // Keyboard focus shows it too, as the read view's margin marker does.
    dom.addEventListener('focus', () => this.options.onHover(this.id, dom));
    dom.addEventListener('blur', () => this.options.onHover(this.id, null));
    return dom;
  }

  override ignoreEvent(): boolean {
    return true;
  }
}

const passage = Decoration.mark({ class: 'cm-comment-mark' });
const litPassage = Decoration.mark({ class: 'cm-comment-mark is-lit' });

function build(state: EditorState, marks: readonly Mark[], lit: string | null): DecorationSet {
  const options = state.facet(markOptions);
  const ranges = [];
  for (const mark of marks) {
    const number = options.numberOf(mark.id);
    if (number === undefined) continue;
    ranges.push((mark.id === lit ? litPassage : passage).range(mark.from, mark.to));
    ranges.push(
      Decoration.widget({ widget: new NumberWidget(mark.id, number, options), side: 1 }).range(
        mark.to,
      ),
    );
  }
  return Decoration.set(ranges, true);
}

/**
 * Where the picked words stand in `text`: of the places they appear, the one
 * nearest where they were picked, as edits before them inside the passage move
 * them. Null once they are gone, and the whole passage is marked instead.
 */
function excerptIn(text: string, excerpt: AnchorExcerpt): number | null {
  let best: number | null = null;
  for (let at = text.indexOf(excerpt.text); at >= 0; at = text.indexOf(excerpt.text, at + 1)) {
    if (best === null || Math.abs(at - excerpt.offset) < Math.abs(best - excerpt.offset)) best = at;
  }
  return best;
}

function located(state: EditorState, comments: readonly CommentLines[]): Mark[] {
  const { doc } = state;
  const marks: Mark[] = [];
  for (const { id, startLine, endLine, excerpt } of comments) {
    if (startLine < 1 || endLine < startLine || startLine > doc.lines) continue;
    const from = doc.line(startLine).from;
    const to = doc.line(Math.min(endLine, doc.lines)).to;
    const at = excerpt ? excerptIn(doc.sliceString(from, to), excerpt) : null;
    if (excerpt && at !== null)
      marks.push({ id, from: from + at, to: from + at + excerpt.text.length });
    else if (to > from) marks.push({ id, from, to });
  }
  return marks;
}

const marksField = StateField.define<MarksState>({
  create: () => ({ marks: [], lit: null, decorations: Decoration.none }),
  update: (value, tr) => {
    let { marks, lit } = value;
    let changed = false;
    if (tr.docChanged) {
      // Text typed at an edge stays outside the mark; a deleted passage drops it.
      marks = marks
        .map((m) => ({
          id: m.id,
          from: tr.changes.mapPos(m.from, 1),
          to: tr.changes.mapPos(m.to, -1),
        }))
        .filter((m) => m.to > m.from);
      changed = true;
    }
    for (const effect of tr.effects) {
      if (effect.is(placeMarks)) {
        const { source, comments } = effect.value;
        if (tr.state.doc.toString() === normalizeLineEndings(source)) {
          marks = located(tr.state, comments);
          changed = true;
        }
      } else if (effect.is(renumberMarks)) {
        changed = true;
      } else if (effect.is(lightMark) && effect.value !== lit) {
        lit = effect.value;
        changed = true;
      }
    }
    return changed ? { marks, lit, decorations: build(tr.state, marks, lit) } : value;
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
});

/** The first position of a comment's mark, or null when its text is not marked. */
export function commentMarkStart(state: EditorState, id: string): number | null {
  return state.field(marksField).marks.find((m) => m.id === id)?.from ?? null;
}

const marksTheme = EditorView.theme({
  // Neutral: it shows which text a comment is on, not something that needs attention.
  '.cm-comment-mark.is-lit': {
    background: 'color-mix(in srgb, var(--fg) 14%, transparent)',
    borderRadius: '2px',
  },
  '.cm-comment-number': {
    display: 'inline-block',
    minWidth: '1.35em',
    background: 'transparent',
    fontFamily: 'inherit',
    margin: '0 2px 0 4px',
    padding: '0 3px',
    borderRadius: '999px',
    textAlign: 'center',
    fontSize: '0.7em',
    lineHeight: '1.5',
    verticalAlign: 'super',
    color: 'var(--fg-muted)',
    border: '1px solid var(--border)',
    cursor: 'pointer',
    userSelect: 'none',
  },
  '.cm-comment-number:focus-visible': { outline: '2px solid var(--fg)' },
  '.cm-comment-number:hover': { color: 'var(--fg)', borderColor: 'var(--fg-muted)' },
});

/** Comment marks, numbered by `options.numberOf`; see the module comment. */
export function commentMarks(options: MarkOptions): Extension {
  return [markOptions.of(options), marksField, marksTheme];
}
