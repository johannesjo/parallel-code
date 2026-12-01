import { createSignal } from 'solid-js';

/** The task whose waiting question shows over the visualization, and when the page asked. */
export interface VizAnswer {
  taskId: string;
  openedAt: number;
}

const [answer, setAnswer] = createSignal<VizAnswer | null>(null);

/** What the answer panel shows, if anything. */
export const vizAnswer = answer;

/** Shows the question `taskId`'s agent waits on, over the visualization. */
export function openVizAnswer(taskId: string): void {
  setAnswer({ taskId, openedAt: Date.now() });
}

/** Closes the answer panel; whether one was open. */
export function closeVizAnswer(): boolean {
  const wasOpen = answer() !== null;
  setAnswer(null);
  return wasOpen;
}
