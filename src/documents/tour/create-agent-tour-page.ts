import { createEffect, createMemo, createSignal, on } from 'solid-js';
import type { UnderstandingTourController } from '../../lib/create-understanding-tour';
import { tourMarkdown } from '../../lib/tour-markdown';
import type { TourRef } from '../../lib/understanding-tour';
import { createRenderedBlocks } from '../use-blocks';
import { createDocTour } from './create-doc-tour';
import type { TouredDocument } from './create-task-doc-tour';

interface AgentTourPageOptions {
  /** The task's tour, holding the agent's while the page is on screen. */
  controller: UnderstandingTourController;
  /** Whether the page is on screen; the tour plays on it for as long as it is. */
  shown: () => boolean;
  /** The reader closed or finished the tour on its page. */
  onClose: () => void;
  openRef: (ref: TourRef) => void;
}

/**
 * An agent's tour as one page, read top to bottom as the tour's Markdown, with
 * the tour itself played on it as a plan's tour plays on the plan. The cards
 * and their answers stay the controller's, so the cards view and this page
 * show the same tour at the same place.
 */
export function createAgentTourPage(options: AgentTourPageOptions) {
  const [scroller, setScroller] = createSignal<HTMLElement>();
  // Answers stay out of the page: one landing would move the text under the reader.
  const toured = createMemo((): TouredDocument | null => {
    const shown = options.controller.tour();
    if (!options.shown() || !shown) return null;
    const content = tourMarkdown({
      title: shown.subject,
      cards: shown.cards,
      threads: [],
      openNotes: true,
    });
    return { subject: shown.subject, content, kind: 'document' };
  });
  const content = createMemo(() => toured()?.content ?? null);
  const rendered = createRenderedBlocks(() => content(), scroller);
  /** Every card's section opens with its numbered title, as tourMarkdown writes it. */
  const sectionAt = (index: number) => {
    const heading = `## ${index + 1}. ${options.controller.tour()?.cards[index]?.title}`;
    return rendered.blocks().findIndex((block) => block.raw.trim() === heading);
  };
  const tour = createDocTour({
    // Only a tour that is written here needs to know where it would run. The page
    // is always the agent's latest tour, so a new subject is not another document.
    projectName: () => '',
    projectPath: () => '',
    documentPath: () => '',
    source: content,
    blocks: rendered.blocks,
    isHtml: () => false,
    blocked: () => false,
    played: { controller: options.controller, sectionAt, openRef: options.openRef },
  });
  createEffect(on(options.shown, (shown) => (shown ? tour.start() : tour.stop())));
  // Close, Escape and Finish end the tour on the page; the page goes with it.
  createEffect(
    on(
      tour.active,
      (active) => {
        if (!active && options.shown()) options.onClose();
      },
      { defer: true },
    ),
  );

  return { tour, toured, blocks: rendered.blocks, scroller, setScroller };
}

export type AgentTourPage = ReturnType<typeof createAgentTourPage>;
