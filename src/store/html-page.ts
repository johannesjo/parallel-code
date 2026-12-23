import { batch, createSignal } from 'solid-js';
import { store } from './core';

// One viewer for the whole window: links open pages from the board, its side
// panel, documents and task views alike, and it shows over whichever was open.
const [viewedHtmlPage, setViewedHtmlPage] = createSignal<string | null>(null);
const [viewedHtmlPageTaskId, setViewedHtmlPageTaskId] = createSignal<string | undefined>();
/** That task, if it was the active one then. */
const [htmlPageHostTaskId, setHtmlPageHostTaskId] = createSignal<string | undefined>();

/** The task the shown page was opened from, if any. */
export { viewedHtmlPageTaskId };

/** The HTML file shown in the page viewer, or null while it is closed. */
export { viewedHtmlPage };

/** The task the page waits with, as a task's own dialogs do: hidden while another is active. */
export { htmlPageHostTaskId };

/** Shows an HTML file in the page viewer, scripts running in its sandbox. */
export function viewHtmlPage(filePath: string, taskId?: string): void {
  batch(() => {
    setViewedHtmlPageTaskId(taskId);
    // Opened from a card, say, its task may be in the background all along.
    const host = taskId && taskId === store.activeTaskId && store.tasks[taskId];
    setHtmlPageHostTaskId(host ? taskId : undefined);
    setViewedHtmlPage(filePath);
  });
}

export function closeHtmlPage(): void {
  setViewedHtmlPage(null);
}
