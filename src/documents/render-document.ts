import { renderHtmlBlocks } from './html-blocks';
import { isHtmlDocument } from './html-document';
import { normalizeSource, renderMarkdownBlocks, type DocumentBlock } from './markdown-blocks';
import type { PageRender } from './PageBlocks';

export interface RenderedDocument {
  blocks: DocumentBlock[];
  /** Present for a whole HTML page: its marked-up body and its own stylesheet. */
  page: PageRender | null;
  /** Code was left uncoloured (`highlight: false`); a highlighted render would differ. */
  plainCode: boolean;
}

/**
 * Markdown renders through marked; a whole HTML page becomes its element blocks.
 * `highlight: false` leaves Markdown code uncoloured, so the result is ready
 * without waiting for the highlighter.
 */
export async function renderDocument(
  source: string,
  options: { highlight?: boolean } = {},
): Promise<RenderedDocument> {
  if (isHtmlDocument(source)) {
    const { blocks, stylesheet, html } = renderHtmlBlocks(normalizeSource(source));
    return { blocks, page: { stylesheet, html }, plainCode: false };
  }
  return { ...(await renderMarkdownBlocks(source, options)), page: null };
}
