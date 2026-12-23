/**
 * The renderer side of `request_finish`: a top-level task's agent declares its
 * committed work ready to finish. The request is saved on the task and shown as
 * a Finish card, which merges locally or through the task's pull request once
 * its checks pass, on the user's click or, if the user approved in the chat or
 * with "Merge when ready", by itself, unless open reviews hold it (`reviewHold`). Merging lives in `components/finish-request-merge.ts`.
 */

import { batch } from 'solid-js';
import { produce } from 'solid-js/store';
import { IPC } from '../../electron/ipc/channels';
import {
  VERIFY_CHECK_ID,
  type ChangeScan,
  type CheckSkipReason,
} from '../../electron/shared/checks';
import {
  parseFinishRequest,
  type FinishRequestResult,
  type TaskFinishRequest,
} from '../../electron/shared/finish-request';
import { isHiddenAgentTaskId } from '../documents/task-id';
import type { WorktreeStatus } from '../ipc/types';
import { planChecks, reusableVerifyRun } from '../lib/check-plan';
import { invoke } from '../lib/ipc';
import { warn as logWarn } from '../lib/log';
import { getTaskChecks } from './check-suite-state';
import { store, setStore } from './core';
import { runsInDocker } from './docker-task';
import { getPullRequestDetails } from './github';
import { searchTaskPrs } from './pr-checks';
import { taskPrUrl } from './task-prs';
import type { Task } from './types';
import { runTaskVerification } from './verification';
import { finishRequest, finishRuntime, finishView, setFinishRuntime } from './finish-request-state';

function setRequest(taskId: string, request: TaskFinishRequest | undefined): void {
  setStore(
    produce((s) => {
      const task = s.tasks[taskId];
      if (task) task.finishRequest = request;
    }),
  );
}

function requestingTask(taskId: string): Task {
  const task = Object.hasOwn(store.tasks, taskId) ? store.tasks[taskId] : undefined;
  if (!task || task.closingStatus || isHiddenAgentTaskId(taskId))
    throw new Error('Task not available.');
  if (task.coordinatedBy)
    throw new Error('This is a sub-task: its parent task integrates it, so it cannot finish.');
  if (task.gitIsolation !== 'worktree')
    throw new Error('Only a task with its own worktree and branch can request a finish.');
  if (finishRuntime(taskId).merging)
    throw new Error('This task is being merged right now; nothing to request.');
  return task;
}

/** What still stands in the way before the app may even show a card. */
function openLooseEnds(task: Task): string | undefined {
  const children = Object.values(store.tasks).filter(
    (child) => child?.coordinatedBy === task.id && !child.closingStatus,
  );
  if (children.length > 0)
    return `${children.length} sub-task(s) are still open. Integrate or close them first.`;
  if (task.finishItems?.items.length)
    return 'Your finish items are still listed. Do them, then clear them with finish_items_publish([]).';
  return undefined;
}

/** Only committed work finishes: a dirty worktree is refused, never set aside. */
export async function scanCommitted(task: Task): Promise<ChangeScan> {
  const scan = await invoke<ChangeScan>(IPC.GetChangeScan, {
    worktreePath: task.worktreePath,
    baseBranch: task.baseBranch,
  });
  if (scan.dirty && (await hasOwnChanges(task, scan.headSha)))
    throw new Error(
      'The worktree has uncommitted or untracked changes, and only committed work is merged. Commit or remove them, then call again.',
    );
  return scan;
}

/**
 * Whether changes belong to the task. A repository inside the worktree makes it dirty for good:
 * no commit here takes it, and an agent told to remove it would delete the work in it.
 */
async function hasOwnChanges(task: Task, headSha: string): Promise<boolean> {
  const status = await invoke<WorktreeStatus>(IPC.GetWorktreeStatus, {
    worktreePath: task.worktreePath,
    baseBranch: task.baseBranch,
    forTaskClose: true,
  });
  // One that git could not read has no HEAD and counts as clean.
  return status.has_uncommitted_changes || status.head_sha !== headSha;
}

/**
 * A local merge would bypass a pull request opened since the last probe, and an
 * unpushed PR would merge without the agent's last commits; both are refused.
 */
async function checkPullRequest(task: Task, headSha: string): Promise<number | undefined> {
  if ((await searchTaskPrs(task.id)) !== 'done')
    throw new Error(
      'GitHub could not be asked whether this branch has a pull request. Try again in a minute.',
    );
  const url = taskPrUrl(task);
  if (!url) return undefined;
  const pr = await getPullRequestDetails(url);
  if (pr.state === 'MERGED')
    throw new Error(`PR #${pr.number} is already merged; nothing to finish.`);
  if (pr.state === 'CLOSED' || pr.headRefName !== task.branchName) return undefined;
  if (pr.headRefOid !== headSha)
    throw new Error(
      `PR #${pr.number} is at commit ${pr.headRefOid.slice(0, 7)}, but this branch is at ${headSha.slice(0, 7)}. Push your commits, then call request_finish again.`,
    );
  return pr.number;
}

/** Whether the project's verify command may run unasked on this change. */
function verifyHeld(task: Task, scan: ChangeScan): CheckSkipReason | undefined {
  const check = getTaskChecks(task.id).find((c) => c.id === VERIFY_CHECK_ID);
  if (!check) return undefined;
  return planChecks({
    checks: [check],
    dockerMode: runsInDocker(task),
    dirty: scan.dirty,
    truncated: scan.truncated,
    flags: scan.flags,
  }).skipped[0]?.reason;
}

/** Starts verify on the requested commit unless it passed there already or may not run unasked. */
function startVerify(task: Task, scan: ChangeScan): boolean {
  const check = getTaskChecks(task.id).find((c) => c.id === VERIFY_CHECK_ID);
  if (!check || verifyHeld(task, scan)) return false;
  if (reusableVerifyRun(task.verificationRun, check, scan.headSha)) return false;
  void runTaskVerification(task.id, { expectedHeadSha: scan.headSha }).catch((err: unknown) =>
    logWarn('finish', 'Verify for a finish request failed to start', { err: String(err) }),
  );
  return true;
}

function resultMessage(
  task: Task,
  request: TaskFinishRequest,
  pr: { number?: number; verifying: boolean },
): string {
  const commit = request.headSha.slice(0, 7);
  const route = pr.number
    ? `merges PR #${pr.number} once its checks pass`
    : `merges it into ${task.baseBranch ?? 'the base branch'}`;
  return [
    `Nothing is merged yet. The user sees a Finish card for commit ${commit} and ${route}.`,
    pr.verifying ? 'Verify has not finished on this commit yet; Merge waits for it to pass.' : '',
    request.userApproved
      ? 'As the user approved, the app merges by itself once checks pass, unless the user cancels. While Babysit is on, it waits for open review comments too; a pull request without CI checks still waits for their click.'
      : 'The user clicks Merge or dismisses the card; you are not told which.',
    'A new commit makes the request stale: call request_finish again after any later commit.',
  ]
    .filter(Boolean)
    .join(' ');
}

/** Only reuse the user's decision for the same local destination and agent instructions. */
function localRequestKey(
  task: Task,
  request: TaskFinishRequest,
  command?: string,
): string | undefined {
  if (!task.baseBranch || taskPrUrl(task)) return undefined;
  return JSON.stringify([
    task.baseBranch,
    request.headSha,
    command,
    request.userApproved,
    [...request.closes].sort(),
    [...request.followUps].sort(),
  ]);
}

/** Handles the agent's `request_finish` for its own task: one request per task, replaced by the next. */
export async function requestFinish(taskId: string, input: unknown): Promise<FinishRequestResult> {
  const parsed = parseFinishRequest(input);
  const looseEnd = openLooseEnds(requestingTask(taskId));
  if (looseEnd) throw new Error(looseEnd);
  const scan = await scanCommitted(requestingTask(taskId));
  if (scan.files.length === 0)
    throw new Error('Nothing to finish: this branch has no changes against its base branch.');
  const prNumber = await checkPullRequest(requestingTask(taskId), scan.headSha);
  // The task may have closed, or a merge started, while GitHub answered.
  const task = requestingTask(taskId);
  const previous = finishRequest(taskId);
  const request: TaskFinishRequest = { ...parsed, headSha: scan.headSha, requestedAt: Date.now() };
  const command = getTaskChecks(taskId).find((c) => c.id === VERIFY_CHECK_ID)?.command;
  const key = localRequestKey(task, request, command);
  const duplicate = key !== undefined && key === finishRuntime(taskId).localRequestKey && previous;
  if (duplicate) request.userApproved = duplicate.userApproved;
  const verifying = batch(() => {
    const running =
      (duplicate &&
        task.verificationRun?.status === 'running' &&
        task.verificationRun.command === command) ||
      (!prNumber && startVerify(task, scan));
    setFinishRuntime(taskId, key ? { localRequestKey: key } : {});
    setRequest(taskId, request);
    return running;
  });
  return {
    status: finishView(taskId)?.kind === 'ready' ? 'ready' : 'waiting',
    message: resultMessage(task, request, { number: prNumber, verifying }),
  };
}

/** Drops the request, as after its merge went through; a task closed by it is gone already. */
export function clearFinishRequest(taskId: string): void {
  if (finishRequest(taskId)) setRequest(taskId, undefined);
  setFinishRuntime(taskId, {});
}

/** Removes the card; merges nothing. A merge already under way finishes. */
export function dismissFinishRequest(taskId: string): void {
  if (!finishRuntime(taskId).merging) clearFinishRequest(taskId);
}

/** Gives or takes back the approval to merge once ready, from the chat or the card. */
export function setFinishAutoMerge(taskId: string, approved: boolean): void {
  const request = finishRequest(taskId);
  if (request && request.userApproved !== approved)
    setRequest(taskId, { ...request, userApproved: approved });
}
