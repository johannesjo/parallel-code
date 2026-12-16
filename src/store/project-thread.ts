// A task Project chat follows, open to the right of Project chat, as a thread
// opens beside the coordinator chat in Claude Projects. One per project,
// remembered on the project, on Plan and the project page alike.

import { batch } from 'solid-js';
import { coordinatorFollows } from '../../electron/shared/project-page-agents';
import { kanbanAgentTaskId } from '../documents/task-id';
import { setStore, store } from './core';
import { setActiveTask } from './navigation';
import { shownProjectId } from './project-thread-view';

/**
 * Opens a task Project chat follows to its right, without leaving the page.
 * Returns false when the task is not a thread of the Project chat on screen;
 * the caller then opens it where it lives.
 */
export function openProjectThread(taskId: string): boolean {
  const projectId = shownProjectId();
  const task = store.tasks[taskId];
  if (!projectId || !task || task.collapsed || task.projectId !== projectId) return false;
  if (!coordinatorFollows(kanbanAgentTaskId(projectId), task)) return false;
  batch(() => {
    setThread(projectId, taskId);
    // Plan's own side panel would show the task again once the thread closes.
    setStore('boardPeek', false);
    setActiveTask(taskId, { besidePage: true });
  });
  return true;
}

/** Closes the task beside the shown project's Project chat; the task keeps running. */
export function closeProjectThread(): void {
  const projectId = shownProjectId();
  if (projectId) setThread(projectId, undefined);
}

function setThread(projectId: string, taskId: string | undefined): void {
  setStore('projects', (p) => p.id === projectId, 'projectChatThreadTaskId', taskId);
}

/**
 * Keeps the shown thread and the active task in step; run it in an effect
 * with the previous run's pair. A thread shown, on opening or on returning to
 * its page, becomes the active task, so focus and its prompt box reach it.
 * Moving to another task while it shows (keyboard, a task closing) opens that
 * task in its place, or closes the thread when Project chat does not follow it.
 */
export function syncThreadWithActive(
  [thread, active]: [string | null, string | null],
  prev: [string | null, string | null] | undefined,
): void {
  if (!thread || active === thread) return;
  const movedAway = prev?.[0] === thread && prev[1] === thread;
  if (!movedAway) setActiveTask(thread, { besidePage: true });
  else if (!active || !openProjectThread(active)) closeProjectThread();
}
