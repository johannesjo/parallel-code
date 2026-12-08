// The Library page's state, and the Library a re-added project gets back.
// Kept apart from the snapshot code, which reads task state, so that project
// code can use it without an import cycle.

import { createSignal } from 'solid-js';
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

export type LibraryView = 'tasks' | 'memory' | 'schedules';
// Which part of the page shows: finished tasks, the project memory or its schedules.
const [libraryView, setLibraryView] = createSignal<LibraryView>('tasks');
export { libraryView, setLibraryView };

/** Shows a project's Library over the task area, or with null closes it. */
export function openLibrary(projectId: string | null, view: LibraryView = 'tasks'): void {
  // One project page at a time.
  if (projectId) {
    setStore('githubIssuesProjectId', null);
    setLibraryView(view);
  }
  setStore('libraryProjectId', projectId);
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
