import { PAGE_SCOPE_LIMIT } from './html-blocks';

/** Elements that take room on a line with no text of their own. */
const MEDIA = 'img, svg, video, canvas, iframe, object, embed';

/** Where, in window pixels, a block's content ends and its first line runs. */
interface ContentEdge {
  right: number;
  firstLineMiddle: number;
}

function boxesOf(node: Node, range: Range): DOMRect[] {
  if (node instanceof Text) {
    if (!/\S/.test(node.data)) return [];
    range.selectNodeContents(node);
    return Array.from(range.getClientRects());
  }
  return node instanceof Element && node.matches(MEDIA) ? [node.getBoundingClientRect()] : [];
}

/**
 * Measures a block's own text and pictures. Its box is no guide: on a page it
 * usually spans the column however short the line. What the app adds inside
 * the block is left out. Null when the block shows nothing to measure.
 */
function contentEdge(block: Element): ContentEdge | null {
  const range = document.createRange();
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node instanceof Element && node.matches(PAGE_SCOPE_LIMIT)
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  });
  let edge: ContentEdge | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    for (const box of boxesOf(node, range)) {
      if (box.width === 0) continue;
      edge ??= { right: box.right, firstLineMiddle: box.top + box.height / 2 };
      edge.right = Math.max(edge.right, box.right);
    }
  }
  return edge;
}

function setPx(el: HTMLElement, name: string, value: number | null): void {
  if (value === null) el.style.removeProperty(name);
  else el.style.setProperty(name, `${Math.round(value)}px`);
}

/**
 * Tells a marker anchor where its block's content ends (`--docws-marker-x`)
 * and where its first line runs (`--docws-marker-y`), both from the anchor's
 * corner, so the marker stands beside the words it is about and level with a
 * line it cannot reach past. Unmeasured, the marker keeps to the block's top
 * far corner.
 */
export function placeMarkerAnchor(block: Element, anchor: HTMLElement): void {
  const edge = contentEdge(block);
  const corner = anchor.getBoundingClientRect();
  // The window measures in its own pixels, the anchor's lengths are in the
  // page's: the two differ by the document's zoom.
  const scale = anchor.offsetWidth > 0 ? corner.width / anchor.offsetWidth : 1;
  const x = edge && Math.max(0, edge.right - corner.left) / scale;
  setPx(anchor, '--docws-marker-x', x);
  setPx(anchor, '--docws-marker-y', edge && (edge.firstLineMiddle - corner.top) / scale);
}
