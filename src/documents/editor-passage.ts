import type { BlockRange, DocumentBlock } from './markdown-blocks';
import type { AnchorExcerpt } from './types';

/**
 * The rendered blocks a run of source lines touches, which is what a comment
 * anchors to. A selection in the blank gap between two blocks takes the block
 * after it; null when the lines are past the last block.
 */
export function blockRangeForLines(
  blocks: readonly DocumentBlock[],
  startLine: number,
  endLine: number,
): BlockRange | null {
  const start = blocks.findIndex((block) => block.endLine >= startLine);
  if (start < 0) return null;
  let end = start;
  for (let i = start; i < blocks.length; i++) {
    if (blocks[i].startLine <= endLine) end = i;
  }
  return { start, end };
}

/**
 * The words a selection picks, without the blank space around them. `offset`
 * is where the selection starts from the start of its passage's first line,
 * negative when it starts in the blank gap before it; undefined when only
 * blank space is picked.
 */
export function pickedExcerpt(selected: string, offset: number): AnchorExcerpt | undefined {
  const text = selected.trim();
  const start = offset + selected.length - selected.trimStart().length;
  return text && start >= 0 ? { offset: start, text } : undefined;
}

/** Resolves true once `test` holds, false when it still does not after `ms`. */
export async function waitUntil(test: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (!test()) {
    if (Date.now() > end) return false;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  return true;
}
