// Which task, if any, shows beside Project chat. Kept apart from opening and
// closing threads (project-thread.ts) so focus and terminal visibility can ask
// without importing navigation.

import { store } from './core';
import { projectChatOpenOnPage } from './project-page-chat';
import { boardCoversWorkspace, boardShown, projectPageOpen } from './project-pages';
import { vizSidePanelOpen } from './visualizations';

/**
 * The project whose page or Plan is on screen. A document project never gets a thread:
 * it has no Project chat for one to open beside.
 */
export function shownProjectId(): string | null {
  return store.libraryProjectId ?? (boardShown() ? store.kanbanProjectId : null);
}

/** Whether a task can open beside Project chat now: the project page may show without the chat. */
export function threadsOpenHere(): boolean {
  return !store.libraryProjectId || projectChatOpenOnPage(store.libraryProjectId);
}

/**
 * The task open beside the shown project's Project chat, while it is still open.
 * A new-task draft takes its place until the draft is sent or cancelled.
 */
export function projectThreadId(): string | null {
  if (store.showNewTaskPanel || !threadsOpenHere()) return null;
  const projectId = shownProjectId();
  const id = store.projects.find((p) => p.id === projectId)?.projectChatThreadTaskId;
  const task = id ? store.tasks[id] : undefined;
  // An archived task would restart its agent when shown, so it is left out.
  // Snoozing forgets the thread (background-tasks.ts): showing it would wake it.
  return task && !task.collapsed ? task.id : null;
}

/** The thread is shown in the side panel; the visualizations panel covers it. */
export function threadBeside(): boolean {
  return projectThreadId() !== null && !vizSidePanelOpen();
}

/**
 * The thread takes the project page's place beside Project chat, so the page
 * reads chat | task, as Claude Projects does; on Plan it sits beside the board.
 */
export function threadReplacesPage(): boolean {
  return threadBeside() && store.libraryProjectId !== null;
}

/**
 * Whether a page or the all-tasks board covers the task workspace and no task shows
 * beside it. The active task is off screen then: leaving a task that way keeps it active.
 */
export function workspaceCovered(): boolean {
  return !threadBeside() && !vizSidePanelOpen() && (projectPageOpen() || boardCoversWorkspace());
}
