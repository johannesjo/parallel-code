// Opens a tab of the project page from Project chat, which can itself sit in
// the Board's panel, on Plan or beside that page.

import { batch } from 'solid-js';
import { closeBoardChat } from './board-chat';
import { openLibrary, type LibraryView } from './library-page';
import { closeProjectThread } from './project-thread';

/** What covers the page, the Board's chat panel or an open thread, makes way for the tab. */
export function openProjectTab(projectId: string, view: LibraryView): void {
  batch(() => {
    closeBoardChat();
    openLibrary(projectId, view);
    closeProjectThread();
  });
}
