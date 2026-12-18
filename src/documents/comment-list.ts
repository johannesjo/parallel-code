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
 * What the Comments panel lists for the document in view, in document order.
 * Resolved ones (an older version of the app kept them) are settled and left out.
 */
export function listedComments(): DocumentAnnotation[] {
  const listed = documentStore.annotations.filter(
    (a) => a.anchor.path === activeDocumentPath() && !a.resolved,
  );
  return inDocumentOrder(listed, placement().order);
}

/**
 * The numbered comments: those listed, except a question an agent is still
 * answering, which would be answered twice if sent with the comments.
 */
export function openComments(): DocumentAnnotation[] {
  return listedComments().filter((a) => a.answerStatus !== 'pending');
}

/** The 1-based number of a comment, or undefined when it is not in the list. */
export function commentNumber(id: string): number | undefined {
  const at = openComments().findIndex((a) => a.id === id);
  return at < 0 ? undefined : at + 1;
}
