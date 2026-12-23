// The project page's state (its overview, Library, memory and schedules), and
// the Library a re-added project gets back.
// Kept apart from the snapshot code, which reads task state, so that project
// code can use it without an import cycle.

import { batch, createSignal } from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { errMessage, warn as logWarn } from '../lib/log';
import { setStore, store } from './core';

// Bumped when the Library changes behind the page, so an open page reloads.
const [libraryRevision, setLibraryRevision] = createSignal(0);
export { libraryRevision };

export function bumpLibraryRevision(): void {
  setLibraryRevision((n) => n + 1);
}

export type LibraryView = 'threads' | 'overview' | 'tasks' | 'memory' | 'schedules';
// Which part of the page shows: the project's open tasks, the project
// overview, finished tasks, the project memory or its schedules.
const [libraryView, setView] = createSignal<LibraryView>('tasks');
export { libraryView };

// A window too narrow for the page beside its Project chat shows one of the two, with the
// chat as one more tab.
const [chatIsTab, setChatIsTab] = createSignal(false);
const [chatChosen, setChatChosen] = createSignal(false);
export { chatIsTab, setChatIsTab };

/** Whether the narrow page shows Project chat in place of its views. */
export const chatTabShown = (): boolean => chatIsTab() && chatChosen();

// Unknown until the page is laid out.
let roomForChat: boolean | undefined;

/** The page reports whether the chat fits beside it, or undefined once it closes. */
export function setRoomForChat(room: boolean | undefined): void {
  roomForChat = room;
  // Beside the page no tab was chosen, so a window that narrows later keeps the page's view.
  if (room) setChatChosen(false);
}

/** Brings Project chat to the front where it is a tab; beside the page it already shows. */
export function showChatTab(): void {
  if (!roomForChat) setChatChosen(true);
}

export function setLibraryView(view: LibraryView): void {
  batch(() => {
    setView(view);
    setChatChosen(false);
  });
}

// The finished task the Library shows; null shows the newest. Kept here so the
// overview can open a particular one.
const [libraryEntryId, setLibraryEntryId] = createSignal<string | null>(null);
export { libraryEntryId, setLibraryEntryId };

/** Shows a project's page over the task area, or with null closes it. */
export function openLibrary(projectId: string | null, view: LibraryView = 'tasks'): void {
  // One project page at a time.
  if (projectId) {
    setStore('githubIssuesProjectId', null);
    setLibraryView(view);
    setLibraryEntryId(null);
  }
  setStore('libraryProjectId', projectId);
}

/** Opens one finished task in the Library view of the page already open. */
export function openLibraryEntry(entryId: string): void {
  setLibraryEntryId(entryId);
  setLibraryView('tasks');
}

/**
 * Gives a project just added from a folder the Library an earlier copy of it
 * left there, when its removal kept it.
 */
export function reattachLibrary(projectId: string, projectPath: string): void {
  const currentProjectIds = store.projects.map((p) => p.id);
  void (async () => {
    try {
      const restored = await invoke<boolean>(IPC.ProjectDataReattach, {
        projectId,
        projectPath,
        currentProjectIds,
      });
      if (restored) bumpLibraryRevision();
    } catch (err) {
      logWarn('library', 'Could not restore a kept Library', { projectId, err: errMessage(err) });
    }
  })();
}
