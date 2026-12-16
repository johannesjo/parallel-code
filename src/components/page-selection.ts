/** A text selection inside a viewed page, as its bridge reports it. */
export interface PageSelection {
  /** The selected text, whitespace squashed. */
  text: string;
  /** The text of the selection's block just before and after it. */
  before: string;
  after: string;
  /** The selection's box in the app window's viewport. */
  rect: { left: number; top: number; width: number; height: number };
}

/** A hostile page can send anything: these bound what the app keeps of it. */
export const MAX_SELECTION_TEXT = 2000;
export const MAX_SELECTION_CONTEXT = 200;

interface FrameBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

function finite(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

const clamp = (value: number, max: number) => Math.min(Math.max(value, 0), Math.max(max, 0));

// Cut before squashing, so a hostile page's huge string costs no more than an
// honest one; the bridge already squashes, so honest text never loses a word to it.
const squash = (value: string, max: number) =>
  value
    .slice(0, max * 2)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? squash(value, max) : '';
}

/**
 * What a page's `selection` message says, made safe to use.
 * Returns undefined when the message is not a selection report at all, null
 * when the selection is gone (no text), and otherwise the selection with its
 * text and context cut to size and its box clamped to lie inside the frame,
 * moved from the frame's viewport into the window's.
 */
export function readPageSelection(
  data: unknown,
  frame: FrameBox,
): PageSelection | null | undefined {
  return readPageReport(data, frame, 'selection');
}

/**
 * What a page's `hover` message says, made safe the same way: the block under
 * the pointer, with its own text and box; null once the pointer left the blocks.
 */
export function readPageHover(data: unknown, frame: FrameBox): PageSelection | null | undefined {
  return readPageReport(data, frame, 'hover');
}

function readPageReport(
  data: unknown,
  frame: FrameBox,
  kind: 'selection' | 'hover',
): PageSelection | null | undefined {
  if (!data || typeof data !== 'object') return undefined;
  const message = data as Record<string, unknown>;
  if (message.pcPage !== kind) return undefined;
  const picked = text(message.text, MAX_SELECTION_TEXT);
  if (!picked) return null;
  const sent =
    message.rect && typeof message.rect === 'object'
      ? (message.rect as Record<string, unknown>)
      : {};
  const left = clamp(finite(sent.left), frame.width);
  const top = clamp(finite(sent.top), frame.height);
  return {
    text: picked,
    before: text(message.before, MAX_SELECTION_CONTEXT),
    after: text(message.after, MAX_SELECTION_CONTEXT),
    rect: {
      left: frame.left + left,
      top: frame.top + top,
      width: clamp(finite(sent.width), frame.width - left),
      height: clamp(finite(sent.height), frame.height - top),
    },
  };
}
