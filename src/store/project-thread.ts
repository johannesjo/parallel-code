// A task Project chat follows, open to the right of Project chat, as a thread
// opens beside the coordinator chat in Claude Projects. One per project,
// remembered on the project, on Plan and the project page alike.

import { batch } from 'solid-js';
import { coordinatorFollows } from '../../electron/shared/project-page-agents';
import { kanbanAgentTaskId } from '../documents/task-id';
import { isTaskBackgrounded } from './background-tasks';
import { setStore, store } from './core';
import { openPanelOrder, selectBehindPage, setActiveTask } from './navigation';
import { boardShown, projectPageOpen } from './project-pages';
import { projectThreadId, shownProjectId, threadsOpenHere } from './project-thread-view';
import { isCoordinatedChild } from './sidebar-order';
import { matchesTaskProjectFilter } from './task-project-filter';
import type { Task } from './types';

/** Whether `task` is a subtask of the open thread, or the parent it leads back to. */
function relatedToOpenThread(task: Task): boolean {
  const open = projectThreadId();
  if (!open) return false;
  return task.coordinatedBy === open || store.tasks[open]?.coordinatedBy === task.id;
}

/** Whether the shown project page lists `task` among the project's own open tasks. */
const listedOnPage = (projectId: string, task: Task): boolean =>
  store.libraryProjectId === projectId &&
  task.projectId === projectId &&
  !isCoordinatedChild(task.id);

/**
 * Opens a task Project chat follows to its right, without leaving the page; a
 * subtask or the parent of the task open there takes its place. The project page
 * lists every open task, so there any of the project's opens that way. Returns
 * false otherwise; the caller then opens the task where it lives.
 */
export function openProjectThread(taskId: string): boolean {
  const projectId = shownProjectId();
  const task = store.tasks[taskId];
  if (!projectId || !task || task.collapsed || !threadsOpenHere()) return false;
  if (
    !coordinatorFollows(kanbanAgentTaskId(projectId), task) &&
    !relatedToOpenThread(task) &&
    !listedOnPage(projectId, task)
  ) {
    return false;
  }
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
 * task in its place, or closes the thread when it cannot show there.
 */
export function syncThreadWithActive(
  [thread, active]: [string | null, string | null],
  prev: [string | null, string | null] | undefined,
): void {
  if (!thread) {
    // Once the action that closed it is done: it may still select a task or open a page.
    if (active && active === prev?.[0]) queueMicrotask(() => leaveFilteredOutTask(active));
    return;
  }
  if (active === thread) return;
  const movedAway = prev?.[0] === thread && prev[1] === thread;
  if (!movedAway) setActiveTask(thread, { besidePage: true });
  else if (!active || !openProjectThread(active)) closeProjectThread();
}

/**
 * A thread may belong to a project the filter leaves out, which only its place
 * beside the page excused. Once that is gone, a page keeps its filter and
 * another task is selected; the workspace keeps the task and drops the filter,
 * as it would otherwise show nothing.
 */
function leaveFilteredOutTask(taskId: string): void {
  if (projectThreadId() || store.activeTaskId !== taskId) return;
  if (matchesTaskProjectFilter(taskId)) return;
  if (boardShown() || projectPageOpen() || store.showNewTaskPanel) {
    // Selecting a snoozed task would wake it.
    selectBehindPage(openPanelOrder().find((id) => !isTaskBackgrounded(id)) ?? null);
  } else {
    setStore('taskProjectFilter', null);
  }
}
