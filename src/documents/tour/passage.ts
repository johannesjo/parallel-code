import type { QuoteSpan } from './quote-locator';
import { frameOf, type Box } from './placement';

/** What the app adds inside a rendered block; never part of the document's text. */
export const APP_PARTS =
  '.docws-section-btn, .docws-passage-btn, .docws-hunk-toggles, .docws-marker, .docws-marker-anchor, .docws-block-actions';

const HIGHLIGHT = 'docws-tour-quote';

function textNodes(block: Element): Text[] {
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.parentElement?.closest(APP_PARTS)) nodes.push(node as Text);
  }
  return nodes;
}

/** A rendered block's own text, as the reader sees it. */
export function blockText(block: Element | null): string {
  return block
    ? textNodes(block)
        .map((node) => node.data)
        .join('')
    : '';
}

/** The text of a block's sanitized HTML, without rendering it into the page. */
export function htmlText(html: string): string {
  const template = document.createElement('template');
  template.innerHTML = html;
  return template.content.textContent ?? '';
}

function domPoint(block: Element | null, offset: number): { node: Text; offset: number } | null {
  if (!block) return null;
  let consumed = 0;
  for (const node of textNodes(block)) {
    if (offset <= consumed + node.length) return { node, offset: offset - consumed };
    consumed += node.length;
  }
  return null;
}

/**
 * The span as a range in the rendered document. Null when its blocks are not
 * on the page, or show other text than the span was found in: a diagram drawn
 * in place of its source, say.
 */
export function rangeOf(
  span: QuoteSpan,
  blockElement: (index: number) => Element | null,
  texts: readonly string[],
): Range | null {
  const blocks = [span.start.block, span.end.block].map((index) => blockElement(index));
  if (blockText(blocks[0]) !== texts[span.start.block]) return null;
  if (blockText(blocks[1]) !== texts[span.end.block]) return null;
  const start = domPoint(blocks[0], span.start.offset);
  const end = domPoint(blocks[1], span.end.offset);
  if (!start || !end) return null;
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  return range;
}

/** Where a passage sits on screen: its block, or the quoted lines of a block taller than `roomy`. */
export function passageBox(block: Element, range: Range | null, roomy: number): Box {
  const quoted = range?.getBoundingClientRect();
  // A range the page does not draw, inside a closed <details> say, has no box of its own.
  const drawn = quoted && (quoted.width > 0 || quoted.height > 0) ? quoted : null;
  return frameOf(block.getBoundingClientRect(), drawn, roomy);
}

/**
 * Marks the quoted words without touching the document's markup, which the
 * viewer re-renders at will. Without the Custom Highlight API the spotlight's
 * frame alone shows the passage.
 */
export function highlightPassage(range: Range | null): void {
  if (typeof CSS === 'undefined' || !('highlights' in CSS) || typeof Highlight === 'undefined')
    return;
  if (range) CSS.highlights.set(HIGHLIGHT, new Highlight(range));
  else CSS.highlights.delete(HIGHLIGHT);
}
