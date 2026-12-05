import { createSignal } from 'solid-js';
import type { VizRect } from './types';

/** The task whose waiting question shows over the visualization, and when it was asked. */
export interface VizAnswer {
  taskId: string;
  openedAt: number;
  /** The user moved here from the panel by keyboard, so the keyboard comes along. */
  focus: boolean;
  /** Where the page drew the task, in the frame: the panel opens beside it, else in a corner. */
  near?: VizRect;
}

const [answer, setAnswer] = createSignal<VizAnswer | null>(null);

/** What the answer panel shows, if anything. */
export const vizAnswer = answer;

/**
 * Shows the question `taskId`'s agent waits on, over the visualization. Asking
 * again for the one on screen changes nothing: nothing moved under the cursor,
 * and a page asking over and over could otherwise hold every click back.
 */
export function openVizAnswer(
  taskId: string,
  options: { focus?: boolean; near?: VizRect } = {},
): void {
  if (answer()?.taskId === taskId) return;
  const { focus = false, near } = options;
  setAnswer({ taskId, openedAt: Date.now(), focus, ...(near ? { near } : {}) });
}

/** Closes the answer panel; whether one was open. */
export function closeVizAnswer(): boolean {
  const wasOpen = answer() !== null;
  setAnswer(null);
  return wasOpen;
}
