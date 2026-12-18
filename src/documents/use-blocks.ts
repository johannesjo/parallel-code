import { batch, createEffect, createSignal, onCleanup, untrack } from 'solid-js';
import { isHighlighterWarm } from '../lib/shiki-highlighter';
import type { DocumentBlock } from './markdown-blocks';
import type { PageRender } from './PageBlocks';
import { renderDocument, type RenderedDocument } from './render-document';
import { captureScrollAnchor, holdScrollAnchor } from './scroll-anchor';

/**
 * Reactively renders a document source into blocks. Stale renders are dropped
 * when the source changes again before they finish.
 *
 * `scroller` is the element the blocks scroll in, when they scroll in one: a
 * re-render replaces every block, so the reading position is held across it
 * and an edit elsewhere in the file does not move the passage being read.
 */
export function createRenderedBlocks(
  source: () => string | null | undefined,
  scroller?: () => HTMLElement | undefined,
): {
  blocks: () => DocumentBlock[];
  /** The page's markup and stylesheet when the source is a whole HTML page. */
  page: () => PageRender | null;
  rendering: () => boolean;
} {
  const [blocks, setBlocks] = createSignal<DocumentBlock[]>([]);
  const [page, setPage] = createSignal<PageRender | null>(null);
  const [rendering, setRendering] = createSignal(false);
  let generation = 0;
  /** Lets go of the reading position the last render was holding. */
  let release: (() => void) | undefined;

  /** Puts a render on screen, holding the reading position across the swap. */
  function show(result: RenderedDocument): void {
    // Measured before the swap, applied after it: Solid patches the DOM
    // synchronously as the signals are written. The blocks are read
    // untracked because this continuation is nobody's dependency.
    const anchor = captureScrollAnchor(scroller?.(), untrack(blocks));
    batch(() => {
      setBlocks(result.blocks);
      setPage(result.page);
    });
    release?.();
    release = holdScrollAnchor(scroller?.(), anchor, result.blocks);
  }

  /** Swaps uncoloured code for highlighted code once the text has been painted. */
  function colourAfterPaint(content: string, gen: number): void {
    // A timeout queued in a frame callback runs after that frame is painted.
    requestAnimationFrame(() =>
      setTimeout(() => {
        if (gen !== generation) return;
        renderDocument(content)
          .then((result) => {
            if (gen !== generation) return;
            // Same text, so only code blocks differ; the rest keep their DOM,
            // and with it any selection or loaded image in them.
            const shown = untrack(blocks);
            const kept = result.blocks.map((b, i) => (shown[i]?.html === b.html ? shown[i] : b));
            show({ ...result, blocks: kept });
          })
          .catch((err) => console.warn('[documents] highlight failed:', err));
      }),
    );
  }

  createEffect(() => {
    const content = source();
    const gen = ++generation;
    if (content === null || content === undefined) {
      release?.();
      release = undefined;
      setBlocks([]);
      setPage(null);
      setRendering(false);
      return;
    }
    setRendering(true);
    // Until the highlighter has warmed up (about half a second, once per
    // session), a view with nothing on screen shows the text first and gives
    // code its colour after. Otherwise the coloured render is quick, and
    // shown blocks stay up meanwhile.
    const highlight = untrack(blocks).length > 0 || isHighlighterWarm();
    renderDocument(content, { highlight })
      .then((result) => {
        if (gen !== generation) return;
        show(result);
        if (result.plainCode) colourAfterPaint(content, gen);
      })
      .catch((err) => console.warn('[documents] render failed:', err))
      .finally(() => {
        if (gen === generation) setRendering(false);
      });
  });

  onCleanup(() => {
    generation++;
    release?.();
  });

  return { blocks, page, rendering };
}
