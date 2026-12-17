import type { BlockRange, DocumentBlock } from './markdown-blocks';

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

/** Resolves true once `test` holds, false when it still does not after `ms`. */
export async function waitUntil(test: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (!test()) {
    if (Date.now() > end) return false;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  return true;
}
