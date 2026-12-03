/**
 * The renderer side of `request_merge`: a top-level task's agent asks the app to
 * merge its own committed branch, which the app does outside the agent's sandbox.
 * The request waits on the task as a card until the user merges or dismisses it.
 * A project that opts in merges on its own once its verify command passes on the
 * requested commit, and shows the card with the reason otherwise.
 *
 * Kept out of the saved store, like an offered visualization: a restart drops the
 * request and the agent asks again.
 */

import { createSignal } from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
import {
  VERIFY_CHECK_ID,
  type ChangeScan,
  type CheckSkipReason,
} from '../../electron/shared/checks';
import type { MergeRequestResult } from '../../electron/shared/merge-request';
import { isHiddenAgentTaskId } from '../documents/task-id';
import { planChecks, reusableVerifyRun, skipReasonText } from '../lib/check-plan';
import { invoke } from '../lib/ipc';
import { errMessage } from '../lib/log';
import { getTaskChecks } from './check-suite-state';
import { store } from './core';
import { advanceKanbanCard } from './kanban';
import { getProject } from './projects';
import { mergeTask } from './tasks';
import type { Task } from './types';
import { runTaskVerification } from './verification';

export interface MergeRequest {
  id: number;
  taskId: string;
  /** The commit the agent asked to merge; once the branch moves on, merging is refused. */
  headSha: string;
  /** `verifying` while an automatic merge waits on the verify command. */
  phase: 'verifying' | 'waiting' | 'merging';
  /** Why the request waits for a click, or why the last merge failed. */
  note?: string;
}

/** How a request merges: on the user's click, or by itself once verify passes. */
export type MergeRoute = { kind: 'auto' } | { kind: 'click'; note?: string };

/**
 * The project's opt-in decides, provided it has a verify command and the execution
 * gate lets that command run unasked on this change (see `planChecks`).
 */
export function decideMergeRoute(input: {
  autoMerge: boolean;
  hasVerifyCommand: boolean;
  held?: CheckSkipReason;
}): MergeRoute {
  if (!input.autoMerge) return { kind: 'click' };
  if (!input.hasVerifyCommand)
    return { kind: 'click', note: 'Not merged automatically: this project has no verify command.' };
  if (input.held)
    return {
      kind: 'click',
      note: `Not merged automatically: verify ${skipReasonText(input.held)}.`,
    };
  return { kind: 'auto' };
}

const [requests, setRequests] = createSignal<readonly MergeRequest[]>([]);
let nextId = 1;

/** The merge a task's agent asked for, if one waits. */
export function mergeRequest(taskId: string): MergeRequest | undefined {
  return requests().find((request) => request.taskId === taskId);
}

function current(id: number): MergeRequest | undefined {
  return requests().find((request) => request.id === id);
}

/** A replaced or dismissed request is left alone. */
function update(id: number, change: Partial<MergeRequest>): void {
  setRequests((list) =>
    list.map((request) => (request.id === id ? { ...request, ...change } : request)),
  );
}

function requestingTask(taskId: string): Task {
  const task = Object.hasOwn(store.tasks, taskId) ? store.tasks[taskId] : undefined;
  if (!task || task.closingStatus || isHiddenAgentTaskId(taskId))
    throw new Error('Task not available.');
  if (task.coordinatedBy)
    throw new Error(
      'This is a sub-task: its parent task integrates it, so it cannot request a merge.',
    );
  if (task.gitIsolation !== 'worktree')
    throw new Error('Only a task with its own worktree and branch can request a merge.');
  return task;
}

/** Only committed work merges: a dirty worktree is refused, never set aside. */
async function scanCommitted(task: Task): Promise<ChangeScan> {
  const scan = await invoke<ChangeScan>(IPC.GetChangeScan, {
    worktreePath: task.worktreePath,
    baseBranch: task.baseBranch,
  });
  if (scan.dirty)
    throw new Error(
      'The worktree has uncommitted or untracked changes, and only committed work is merged. Commit or remove them, then request the merge again.',
    );
  return scan;
}

/** Whether the project's verify command may run unasked on this change, and why not. */
function heldReason(task: Task, scan: ChangeScan): CheckSkipReason | undefined {
  const check = getTaskChecks(task.id).find((c) => c.id === VERIFY_CHECK_ID);
  if (!check) return undefined;
  const plan = planChecks({
    checks: [check],
    dockerMode: Boolean(task.dockerMode),
    dirty: scan.dirty,
    truncated: scan.truncated,
    flags: scan.flags,
  });
  return plan.skipped[0]?.reason;
}

/** A merge under way finishes; replacing it would lose its outcome. */
function refuseWhileMerging(taskId: string): void {
  if (mergeRequest(taskId)?.phase === 'merging')
    throw new Error('This task is being merged right now; nothing to request.');
}

/** Handles the agent's `request_merge` for its own task: one request per task. */
export async function requestMerge(taskId: string): Promise<MergeRequestResult> {
  const task = requestingTask(taskId);
  refuseWhileMerging(taskId);
  const scan = await scanCommitted(task);
  if (scan.files.length === 0)
    throw new Error(
      `Nothing to merge: this branch has no changes against ${task.baseBranch ?? 'its base branch'}.`,
    );
  const route = decideMergeRoute({
    autoMerge: getProject(task.projectId)?.autoMergeOnVerify === true,
    hasVerifyCommand: getTaskChecks(taskId).some((c) => c.id === VERIFY_CHECK_ID),
    held: heldReason(task, scan),
  });
  const request: MergeRequest = {
    id: nextId++,
    taskId,
    headSha: scan.headSha,
    phase: route.kind === 'auto' ? 'verifying' : 'waiting',
    note: route.kind === 'click' ? route.note : undefined,
  };
  // The task may have closed, or a merge started, while the scan ran.
  requestingTask(taskId);
  refuseWhileMerging(taskId);
  // A closed task's request goes with the next one, so no more wait than there are tasks.
  setRequests((list) => [
    ...list.filter((entry) => entry.taskId !== taskId && Object.hasOwn(store.tasks, entry.taskId)),
    request,
  ]);
  if (route.kind === 'auto') {
    void mergeWhenVerified(request);
    return {
      status: 'verifying',
      message: `Nothing is merged yet. This project merges automatically once its verify command passes on commit ${scan.headSha.slice(0, 7)}; if it does not pass, the user sees a merge card instead. You are not told the outcome.`,
    };
  }
  return {
    status: 'waiting',
    message: `${route.note ? `${route.note} ` : ''}Nothing is merged yet. The user sees a merge card on this task and merges it with one click or dismisses it; you are not told which. Calling again replaces the waiting request; a restart of the app drops it.`,
  };
}

/**
 * Why the project's verify command did not pass on exactly the requested commit, or
 * undefined when it passed; a passing run already there counts.
 */
async function verifyFailure(request: MergeRequest): Promise<string | undefined> {
  const notPassed = 'verify did not pass on this commit.';
  const check = getTaskChecks(request.taskId).find((c) => c.id === VERIFY_CHECK_ID);
  if (!check) return notPassed;
  const passed = (run: Task['verificationRun']) =>
    reusableVerifyRun(run, check, request.headSha)?.status === 'passed';
  if (passed(store.tasks[request.taskId]?.verificationRun)) return undefined;
  const run = await runTaskVerification(request.taskId, { expectedHeadSha: request.headSha });
  if (passed(run)) return undefined;
  // A run that could not start (the branch moved, the app failed) carries its reason.
  return run?.status === 'error' && run.message
    ? `verify could not run: ${run.message}`
    : notPassed;
}

async function mergeWhenVerified(request: MergeRequest): Promise<void> {
  const outcome = await verifyFailure(request).catch(
    (error: unknown) => `verify could not run: ${errMessage(error)}`,
  );
  // Dismissed or replaced while verify ran.
  if (current(request.id)?.phase !== 'verifying') return;
  if (outcome) {
    update(request.id, { phase: 'waiting', note: `Not merged automatically: ${outcome}` });
    return;
  }
  await mergeRequested(request.id, true);
}

/**
 * Merges as the Finish dialog's Merge does, as it starts out, but only the requested
 * commit. `unattended` is an automatic merge, which no one watches.
 */
async function mergeCommit(taskId: string, headSha: string, unattended: boolean): Promise<void> {
  const task = store.tasks[taskId];
  if (!task) throw new Error('Task no longer exists');
  const scan = await scanCommitted(task);
  // shortcut: HEAD is compared here, not inside the merge's worktree lock, so a commit made
  // in the moment before the merge starts goes with it. Upgrade path: pass the sha to the
  // backend merge and check it under the lock.
  if (scan.headSha !== headSha)
    throw new Error(
      'The branch has new commits since the agent asked. Ask it to request the merge again.',
    );
  // Read before merging: cleanup removes the task from the store.
  const { projectId, branchName } = task;
  await mergeTask(taskId, {
    // A coordinator closes separately; other tasks follow the project's close setting.
    cleanup:
      !(task.delegationParent || task.coordinatorMode) &&
      (getProject(projectId)?.deleteBranchOnClose ?? true),
    // Unrelated edits in the main checkout are set aside, as the button does after the dialog
    // warns; the backend refuses a merge that touches them. Unattended, nobody saw a warning,
    // so the merge refuses them instead and the card's click decides.
    allowDirtyTarget: !unattended,
  });
  void advanceKanbanCard(projectId, branchName, 'done');
}

async function mergeRequested(id: number, unattended: boolean): Promise<void> {
  const request = current(id);
  if (!request) return;
  update(id, { phase: 'merging', note: undefined });
  try {
    await mergeCommit(request.taskId, request.headSha, unattended);
    setRequests((list) => list.filter((entry) => entry.id !== id));
  } catch (error) {
    const prefix = unattended ? 'Automatic merge failed: ' : '';
    update(id, { phase: 'waiting', note: `${prefix}${errMessage(error)}` });
  }
}

/** The card's Merge. A failure stays on the card, so the user can retry or dismiss. */
export async function approveMergeRequest(taskId: string): Promise<void> {
  const request = mergeRequest(taskId);
  if (request?.phase === 'waiting') await mergeRequested(request.id, false);
}

/** Merges nothing. A merge already under way finishes. */
export function dismissMergeRequest(taskId: string): void {
  setRequests((list) =>
    list.filter((request) => request.taskId !== taskId || request.phase === 'merging'),
  );
}
