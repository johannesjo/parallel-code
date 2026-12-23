import { createMemo, createSignal } from 'solid-js';
import { createRenderedBlocks } from '../use-blocks';
import { createDocTour } from './create-doc-tour';

/** A document or plan of a task, as its tour reads it. */
export interface TouredDocument {
  /** What the tour is filed under and shown as: the document's path, or the plan's. */
  subject: string;
  content: string;
  /** The task's own plan is toured as a plan, any other document as a document. */
  kind: 'plan' | 'document';
}

interface TaskDocTourOptions {
  taskName: () => string;
  worktreePath: () => string;
  /** Tells the user a tour was written, failed, or cannot be made. */
  notify: (message: string, options?: { tone: 'error' }) => void;
}

/**
 * The on-page tour for a task's documents and plan. A task shows them in an
 * editor or a review, neither of which a tour can play on, so the tour gets
 * its own read-only view of the document (`TaskTourDialog`).
 */
export function createTaskDocTour(options: TaskDocTourOptions) {
  const [toured, setToured] = createSignal<TouredDocument | null>(null);
  const [scroller, setScroller] = createSignal<HTMLElement>();
  // A memo, so asking again for the same text does not render it again under the reader.
  const content = createMemo(() => toured()?.content ?? null);
  const rendered = createRenderedBlocks(() => content(), scroller);
  const tour = createDocTour({
    projectName: options.taskName,
    projectPath: options.worktreePath,
    documentPath: () => toured()?.subject ?? '',
    source: content,
    blocks: rendered.blocks,
    // shortcut: a task tours Markdown only — render whole HTML pages here once the canvas opens them.
    isHtml: () => false,
    blocked: () => false,
    kind: () => toured()?.kind ?? 'document',
    hooks: {
      onReady: (subject) => options.notify(`Tour ready: ${subject}`),
      onError: (message) => options.notify(`Tour failed: ${message}`, { tone: 'error' }),
    },
  });

  /**
   * The entry button. A tour takes a while to write, so the first click has it
   * written in the background and the next one plays it; a click while it is
   * being written cancels it.
   */
  function request(next: TouredDocument): void {
    if (tour.controller.isLoading(next.kind, next.subject)) {
      tour.controller.cancel();
      return;
    }
    setToured(next);
    const reason = tour.unavailable();
    if (reason) options.notify(reason);
    else if (tour.prepare()) tour.start();
  }

  /** Forgets every tour: the task this panel shows is another one now. */
  function reset(): void {
    tour.stop();
    tour.controller.reset();
    setToured(null);
  }

  return { tour, toured, blocks: rendered.blocks, scroller, setScroller, request, reset };
}

export type TaskDocTour = ReturnType<typeof createTaskDocTour>;
