import { createSignal } from 'solid-js';
import { activeDocumentPath, documentStore } from './store';
import type { DocumentAnnotation } from './types';

interface CommentPlacement {
  /** Ids in the order their passages stand in the document. */
  order: readonly string[];
  /** Comments whose passage is no longer in the document. */
  detached: ReadonlySet<string>;
}

const NONE: CommentPlacement = { order: [], detached: new Set() };
const [placement, setPlacement] = createSignal<CommentPlacement>(NONE);

/**
 * The open document reports where each comment's passage stands, which only it
 * can tell (it holds the rendered blocks). The panel and the margin marks
 * number from the same report, so "3" in the margin is "3" in the list.
 */
export function publishCommentPlacement(order: readonly string[], detached: ReadonlySet<string>) {
  setPlacement({ order, detached });
}

export function clearCommentPlacement(): void {
  setPlacement(NONE);
}

/** Whether the comment's passage was deleted from the document. */
export function isTextRemoved(id: string): boolean {
  return placement().detached.has(id);
}

/**
 * Document order, then the order they were written in. Comments the document
 * has not placed yet (it is still rendering) follow, so the list is never
 * empty while it waits.
 */
export function inDocumentOrder(
  annotations: readonly DocumentAnnotation[],
  order: readonly string[],
): DocumentAnnotation[] {
  const rank = new Map(order.map((id, i) => [id, i]));
  const at = (a: DocumentAnnotation) => rank.get(a.id) ?? order.length;
  return [...annotations].sort((a, b) => at(a) - at(b) || a.createdAt.localeCompare(b.createdAt));
}

/**
 * The numbered comments on the document in view. Resolved ones (an older
 * version of the app kept them) and a question an agent is still answering are
 * left out: the first are settled, the second would be answered twice.
 */
export function openComments(): DocumentAnnotation[] {
  const open = documentStore.annotations.filter(
    (a) => a.anchor.path === activeDocumentPath() && !a.resolved && a.answerStatus !== 'pending',
  );
  return inDocumentOrder(open, placement().order);
}

/** The 1-based number of a comment, or undefined when it is not in the list. */
export function commentNumber(id: string): number | undefined {
  const at = openComments().findIndex((a) => a.id === id);
  return at < 0 ? undefined : at + 1;
}
