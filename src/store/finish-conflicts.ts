/**
 * Conflicts a task's requested finish commit would stop on when merged locally
 * into its base, checked before the user clicks Merge, so the Finish card can
 * offer a fix up front instead of after a failed merge.
 */

import { createStore, produce } from 'solid-js/store';
import { IPC } from '../../electron/ipc/channels';
import type { TaskFinishRequest } from '../../electron/shared/finish-request';
import type { MergeStatus } from '../ipc/types';
import { invoke } from '../lib/ipc';
import { errMessage, warn } from '../lib/log';
import { store } from './core';

/** The base a requested commit conflicts with, and in which files. */
export interface FinishConflicts {
  base: string;
  files: string[];
}

type RequestKey = Pick<TaskFinishRequest, 'headSha' | 'requestedAt'>;

/** The last finished check of a request; `files` is empty when none were found or known. */
interface Checked extends FinishConflicts, RequestKey {}

const [checked, setChecked] = createStore<Record<string, Checked | undefined>>({});

// By request, not commit: asking again at the same commit after the base moved needs a new look.
const forRequest = (taskId: string, request: RequestKey): Checked | undefined => {
  const found = checked[taskId];
  return found?.headSha === request.headSha && found.requestedAt === request.requestedAt
    ? found
    : undefined;
};

/** Conflicts found for the request; undefined when none were, or it was never checked. */
export function finishConflicts(taskId: string, request: RequestKey): FinishConflicts | undefined {
  const found = forRequest(taskId, request);
  if (!found || found.files.length === 0) return undefined;
  return { base: found.base, files: found.files };
}

/** Whether a check of the request has finished, whatever it found. */
export function finishConflictsChecked(taskId: string, request: RequestKey): boolean {
  return forRequest(taskId, request) !== undefined;
}

/**
 * Checks the task's worktree against its base with git's merge-tree, as the
 * Finish dialog does. A check that cannot run keeps what an earlier one of the
 * same request found; with nothing earlier, it counts as checked without
 * conflicts, and a merge attempt still stops on real ones.
 */
export async function checkFinishConflicts(taskId: string): Promise<void> {
  const task = store.tasks[taskId];
  const request = task?.finishRequest;
  if (!task?.worktreePath || !request) return;
  const key = { headSha: request.headSha, requestedAt: request.requestedAt };
  let found: FinishConflicts | undefined;
  try {
    const status = await invoke<MergeStatus>(IPC.CheckMergeStatus, {
      worktreePath: task.worktreePath,
      baseBranch: task.baseBranch,
    });
    if (status.conflicts_unknown) throw new Error(status.conflicts_unknown);
    found = { base: task.baseBranch ?? status.base_branch, files: status.conflicting_files };
  } catch (err) {
    warn('finish', 'Could not check the finish request for conflicts', {
      taskId,
      error: errMessage(err),
    });
  }
  // The agent asked again while git ran; that request gets its own check.
  const current = store.tasks[taskId]?.finishRequest;
  if (current?.headSha !== key.headSha || current.requestedAt !== key.requestedAt) return;
  const kept = forRequest(taskId, key);
  const result = found ?? kept ?? { base: task.baseBranch ?? '', files: [] };
  setChecked(
    produce((s) => {
      s[taskId] = { ...key, ...result };
    }),
  );
}
