import type { UnderstandingTourController } from '../../lib/create-understanding-tour';
import { findNode } from '../../lib/tour-tree';

/**
 * Why the ask field is closed: a question still being answered on another
 * card, or a tour that can hold no deeper answer here. Undefined when open.
 * `inChat` says the reader can carry the question on in the task's chat.
 */
export function askPlaceholder(
  tour: UnderstandingTourController,
  inChat: boolean,
): string | undefined {
  const inFlight = tour.pending();
  if (inFlight && inFlight.nodeId !== tour.currentId()) {
    const asked = findNode(tour.tree(), inFlight.nodeId);
    return asked ? `Answering on “${asked.card.title}”…` : undefined;
  }
  const limit = tour.askLimit();
  if (!limit) return undefined;
  const reason = {
    depth: 'Deepest level reached',
    cards: 'This tour is full',
    size: 'Another answer could exceed the tour file size limit',
  }[limit];
  return inChat ? `${reason} · continue in chat` : reason;
}
