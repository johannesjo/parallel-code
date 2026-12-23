// Starts the tasks waiting in Project chat's line (`task-queue.ts`) as places free up: when an
// open task closes, when the limit is raised, or once Project chat may start tasks again.

import { createEffect, createRoot, createSignal, untrack } from 'solid-js';
import { kanbanAgentTaskId } from '../../electron/shared/project-page-agents';
import type { TaskSuggestion } from '../../electron/shared/task-suggestion';
import { errMessage, info as logInfo, warn as logWarn } from '../lib/log';
import { store } from './core';
import { NOTIFICATION_ERROR_MS, showNotification } from './notification';
import { openProjectChat } from './project-chat';
import { startTaskProposal } from './task-proposals';
import {
  nextQueuedTask,
  queuedTasks,
  queueFailure,
  queueMoves,
  setQueueFailure,
} from './task-queue';

/** Rechecked once the worktree is built, before the agent starts, which can take a while. */
async function assertQueueMoves(creatorTaskId: string): Promise<void> {
  if (!queueMoves(creatorTaskId))
    throw new Error('Project chat was closed or paused, or agent orchestration was turned off.');
}

async function startNext(projectId: string, creatorTaskId: string, next: TaskSuggestion) {
  // Read now: once started, the entry keeps only its title.
  const { id, title } = next;
  try {
    const taskId = await startTaskProposal(creatorTaskId, id, () =>
      assertQueueMoves(creatorTaskId),
    );
    logInfo('task-queue', 'Started a task that waited for a free place', { taskId });
  } catch (error) {
    // Stopped by the user while it was being built: it keeps its turn.
    if (!queueMoves(creatorTaskId)) return;
    const reason = errMessage(error);
    logWarn('task-queue', 'Could not start a task that waited for a free place', { err: reason });
    // One notice for all: what stops one start, such as a full disk, often stops the next.
    const first = !queuedTasks(creatorTaskId).some((task) => queueFailure(task.id));
    setQueueFailure(id, reason);
    if (first)
      showNotification(`Could not start “${title}”, which was next in line: ${reason}`, {
        durationMs: NOTIFICATION_ERROR_MS,
        action: { label: 'Open Project chat', run: () => openProjectChat(projectId) },
      });
  }
}

/** Runs until the returned function is called; start it once the saved tasks are restored. */
export function startTaskQueueRunner(): () => void {
  return createRoot((dispose) => {
    // One at a time per project, as each builds a worktree in the same repository.
    const [starting, setStarting] = createSignal<ReadonlySet<string>>(new Set());
    createEffect(() => {
      for (const { id: projectId } of store.projects) {
        const creatorTaskId = kanbanAgentTaskId(projectId);
        if (starting().has(projectId)) continue;
        const next = nextQueuedTask(creatorTaskId);
        if (!next) continue;
        setStarting((prev) => new Set(prev).add(projectId));
        void untrack(() => startNext(projectId, creatorTaskId, next)).finally(() =>
          setStarting((prev) => new Set([...prev].filter((other) => other !== projectId))),
        );
      }
    });
    return dispose;
  });
}
