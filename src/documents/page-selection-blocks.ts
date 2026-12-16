import { defaultTreeAdapter, parseFragment, type DefaultTreeAdapterMap } from 'parse5';
import type { PageSelection } from '../components/page-selection';
import { isHtmlDocument } from './html-document';
import type { BlockRange, DocumentBlock } from './markdown-blocks';
import type { DocumentSelection } from './store';

type Node = DefaultTreeAdapterMap['node'];

/** Machinery inside a block that is not text a reader sees, or selects. */
const NOT_TEXT = new Set(['script', 'style', 'template', 'noscript']);

/** Elements that run on inside a line: no break in the text where they start or end. */
const INLINE = new Set([
  'a',
  'abbr',
  'b',
  'bdi',
  'bdo',
  'cite',
  'code',
  'data',
  'dfn',
  'em',
  'i',
  'kbd',
  'label',
  'mark',
  'q',
  's',
  'samp',
  'small',
  'span',
  'strong',
  'sub',
  'sup',
  'time',
  'u',
  'var',
]);

const squash = (text: string): string => text.replace(/\s+/g, ' ').trim();

function collectText(node: Node, out: string[]): void {
  if (defaultTreeAdapter.isTextNode(node)) {
    out.push(node.value);
    return;
  }
  if (!defaultTreeAdapter.isElementNode(node) || NOT_TEXT.has(node.tagName)) return;
  for (const child of defaultTreeAdapter.getChildNodes(node)) collectText(child, out);
  // A line or block boundary reads as a space between words in a selection.
  if (!INLINE.has(node.tagName)) out.push(' ');
}

/** The text a reader sees in a piece of an HTML page, whitespace squashed. */
function pageText(html: string): string {
  const parts: string[] = [];
  for (const child of defaultTreeAdapter.getChildNodes(parseFragment(html)))
    collectText(child, parts);
  return squash(parts.join(''));
}

/** The text a reader sees in a block of an HTML page, whitespace squashed. */
export function blockText(block: DocumentBlock): string {
  return pageText(block.raw);
}

/**
 * A passage's quote as the reader saw it. An HTML page's quote is the markup
 * the file holds, which the agent searches for; the reader picked its text.
 * A block with no text, such as an image, keeps its markup. A quote the blocks
 * do not hold is already the text as selected: parsing it would drop a literal
 * "<div>" the page showed.
 */
export function readableQuote(
  quote: string,
  documentContent: string | null | undefined,
  asSelected: boolean,
): string {
  return (!asSelected && isHtmlDocument(documentContent) && pageText(quote)) || quote;
}

interface JoinedText {
  text: string;
  starts: number[];
}

// The pointer asks again at every block it rests on, and parsing each block's
// markup is the cost; a render's blocks are a new array, never changed in place.
const joinedCache = new WeakMap<readonly DocumentBlock[], JoinedText>();

/** Where each block's text starts in the whole page's text, blocks joined by one space. */
function joined(blocks: readonly DocumentBlock[]): JoinedText {
  const cached = joinedCache.get(blocks);
  if (cached) return cached;
  const starts: number[] = [];
  let text = '';
  for (const block of blocks) {
    const own = blockText(block);
    starts.push(own ? (text ? text.length + 1 : 0) : -1);
    if (own) text = text ? `${text} ${own}` : own;
  }
  const result = { text, starts };
  joinedCache.set(blocks, result);
  return result;
}

/** The block holding the character at `offset`; blocks with no text are never one. */
function blockAt(starts: readonly number[], offset: number): number {
  let found = -1;
  for (let i = 0; i < starts.length; i++) {
    if (starts[i] >= 0 && starts[i] <= offset) found = i;
  }
  return found;
}

/** How much of the text on each side of a match agrees with what the page reported. */
function contextFit(text: string, at: number, length: number, picked: PageSelection): number {
  const before = squash(picked.before);
  const after = squash(picked.after);
  const near = (side: string, there: string, fromEnd: boolean) => {
    if (!side) return 0;
    const n = Math.min(side.length, there.length);
    if (n === 0) return 0;
    return (fromEnd ? side.slice(-n) === there.slice(-n) : side.slice(0, n) === there.slice(0, n))
      ? 1
      : 0;
  };
  return (
    near(before, text.slice(Math.max(0, at - before.length - 1), at).trimEnd(), true) +
    near(after, text.slice(at + length, at + length + after.length + 1).trimStart(), false)
  );
}

/**
 * The blocks of an HTML page that a selection made in the running page touches,
 * found by its text; null when the text is not in the blocks, as when a script
 * drew it. A selection that occurs more than once is placed where the text
 * around it, which the page reported, fits best; when none fits better, nowhere.
 */
export function pageSelectionRange(
  blocks: readonly DocumentBlock[],
  picked: PageSelection,
): BlockRange | null {
  const wanted = squash(picked.text);
  if (!wanted) return null;
  const { text, starts } = joined(blocks);
  let best: { at: number; fit: number } | null = null;
  let tied = false;
  for (let at = text.indexOf(wanted); at >= 0; at = text.indexOf(wanted, at + 1)) {
    const fit = contextFit(text, at, wanted.length, picked);
    if (!best || fit > best.fit) {
      best = { at, fit };
      tied = false;
    } else if (fit === best.fit) tied = true;
  }
  // A guess would hand the agent the wrong passage's heading; unplaced, it gets the quote alone.
  if (!best || tied) return null;
  const start = blockAt(starts, best.at);
  const end = blockAt(starts, best.at + wanted.length - 1);
  return start < 0 || end < start ? null : { start, end };
}

/**
 * A passage the blocks do not hold: it has no block or line, and its quote is
 * the text as selected. The comment saves with it and the panel lists it as
 * not in the text (see `unplacedAnchor`).
 */
export function unplacedSelection(picked: PageSelection): DocumentSelection {
  return {
    startBlock: -1,
    endBlock: -1,
    startLine: 0,
    endLine: 0,
    quote: squash(picked.text),
    // Named so a merge into the previous selection drops its heading.
    heading: undefined,
    wholeDocument: false,
  };
}

/** Whether a selection came from `unplacedSelection`. */
export function isUnplacedSelection(selection: Pick<DocumentSelection, 'startBlock'>): boolean {
  return selection.startBlock < 0;
}
