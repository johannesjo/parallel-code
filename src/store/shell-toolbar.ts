import { store } from './core';
import type { Task } from './types';

/**
 * Whether the task shows its shell toolbar row. The stacked view drops it while
 * it would hold only the open-terminal and add-bookmark buttons: no shells, no
 * bookmarks, no run commands. The branch bar then offers the terminal, and
 * bookmarks can still be added in the project settings.
 */
export function hasShellToolbar(task: Pick<Task, 'id' | 'projectId' | 'shellAgentIds'>): boolean {
  if (store.taskSplitMode[task.id] || task.shellAgentIds.length > 0) return true;
  const project = store.projects.find((p) => p.id === task.projectId);
  return !!project?.terminalBookmarks?.length || !!project?.runCommands?.length;
}
