// The Open tasks list unfolded over Project chat, where no list stands beside it: on Plan, in the
// Board's panel, and on the project page while a task takes the page's place.

import { createSignal } from 'solid-js';
import { store } from './core';
import { setLibraryView } from './library-page';
import { threadReplacesPage } from './project-thread-view';

const [openFor, setOpenFor] = createSignal<string>();

/** Whether the project page has a place for its Open tasks list: beside the chat, or as a tab. */
export function threadsHavePlace(projectId: string): boolean {
  return store.libraryProjectId === projectId && !threadReplacesPage();
}

export const threadSheetOpen = (projectId: string): boolean =>
  openFor() === projectId && !threadsHavePlace(projectId);

export function closeThreadSheet(): void {
  setOpenFor(undefined);
}

/** Unfolds or folds the list over the chat or, on the project page, leads to the list there. */
export function showThreads(projectId: string): void {
  if (!threadsHavePlace(projectId)) {
    setOpenFor((current) => (current === projectId ? undefined : projectId));
    return;
  }
  setLibraryView('threads');
  // Once a tab that showed something else has made way for the list.
  queueMicrotask(() => {
    const list = document.getElementById('library-view');
    const row =
      list?.querySelector<HTMLElement>('[data-needs-you] :is(.thread-row, button)') ??
      document.getElementById('library-tab-threads');
    row?.focus();
  });
}
