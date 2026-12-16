import { createSignal } from 'solid-js';

// One viewer for the whole window: links open pages from the board, its side
// panel, documents and task views alike, and it shows over whichever was open.
const [viewedHtmlPage, setViewedHtmlPage] = createSignal<string | null>(null);
const [viewedHtmlPageTaskId, setViewedHtmlPageTaskId] = createSignal<string | undefined>();

/** The task the shown page was opened from, if any. */
export { viewedHtmlPageTaskId };

/** The HTML file shown in the page viewer, or null while it is closed. */
export { viewedHtmlPage };

/** Shows an HTML file in the page viewer, scripts running in its sandbox. */
export function viewHtmlPage(filePath: string, taskId?: string): void {
  setViewedHtmlPageTaskId(taskId);
  setViewedHtmlPage(filePath);
}

export function closeHtmlPage(): void {
  setViewedHtmlPage(null);
}
