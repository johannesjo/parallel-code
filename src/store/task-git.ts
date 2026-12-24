/**
 * Git work on a task's branch that can take long and that the user can stop:
 * merging it, and bringing its base in. Kept per task rather than in the dialog
 * that began it, so that a reopened dialog still shows it and can still stop it.
 */

import { createStore, produce } from 'solid-js/store';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { errMessage, warn as logWarn } from '../lib/log';

export type TaskGitWork = 'merge' | 'rebase' | 'merge-base';

interface TaskGit {
  worktreePath: string;
  /** One entry per request; the main process runs them one after the other. */
  running: TaskGitWork[];
  cancelling: boolean;
}

/** A request the main process does not know of yet reaches it within a moment. */
const CANCEL_RETRY_MS = 100;

const [tasks, setTasks] = createStore<Record<string, TaskGit | undefined>>({});

export function taskGitWork(taskId: string): readonly TaskGitWork[] {
  return tasks[taskId]?.running ?? [];
}

/** Whether the user asked to stop it: it runs on until git has undone what it began. */
export function taskGitCancelling(taskId: string): boolean {
  return tasks[taskId]?.cancelling ?? false;
}

/** Makes a git request of the main process that `cancelTaskGit` can stop. */
export async function runTaskGit<T>(
  { id, worktreePath }: { id: string; worktreePath: string },
  work: TaskGitWork,
  request: () => Promise<T>,
): Promise<T> {
  // It would run on after the undo, and Cancel would not stop it.
  if (taskGitCancelling(id))
    throw new Error('Git is still undoing what was cancelled. Try again in a moment.');
  setTasks(
    produce((s) => {
      const task = (s[id] ??= { worktreePath, running: [], cancelling: false });
      task.running.push(work);
    }),
  );
  try {
    return await request();
  } finally {
    setTasks(
      produce((s) => {
        const task = s[id];
        if (!task) return;
        task.running.splice(task.running.indexOf(work), 1);
        if (task.running.length === 0) s[id] = undefined;
      }),
    );
  }
}

/** Stops what git does for a task. Its requests reject once that is undone. */
export async function cancelTaskGit(taskId: string): Promise<void> {
  const task = tasks[taskId];
  if (!task || task.cancelling) return;
  const { worktreePath } = task;
  setTasks(taskId, 'cancelling', true);
  try {
    while (taskGitCancelling(taskId)) {
      if (await invoke<boolean>(IPC.CancelMerge, { worktreePath })) return;
      await new Promise((resolve) => setTimeout(resolve, CANCEL_RETRY_MS));
    }
  } catch (err) {
    logWarn('tasks', 'Could not cancel a merge', { taskId, err: errMessage(err) });
    if (tasks[taskId]) setTasks(taskId, 'cancelling', false);
  }
}
