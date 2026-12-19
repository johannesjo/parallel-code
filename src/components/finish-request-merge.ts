/**
 * Merges a task's finish request as the Finish dialog would by default: locally
 * into the base branch, or through its pull request. Only the commit the agent
 * declared finished merges. Lives with the components because closing after a
 * PR merge goes through the close dialog's helpers.
 */

import type { PullRequestDetails } from '../ipc/types';
import { errMessage } from '../lib/log';
import { store } from '../store/core';
import { finishRequest, finishRuntime, setFinishRuntime } from '../store/finish-request-state';
import { clearFinishRequest, scanCommitted, setFinishAutoMerge } from '../store/finish-requests';
import { setPendingAction } from '../store/focus';
import { getPullRequestDetails, mergePullRequestForTask } from '../store/github';
import { advanceKanbanCard } from '../store/kanban';
import { NOTIFICATION_ERROR_MS, showNotification } from '../store/notification';
import { searchTaskPrs } from '../store/pr-checks';
import { cleansUpOnMerge, closesTaskOnMerge } from '../store/projects';
import { taskPrUrl } from '../store/task-prs';
import { mergeTask } from '../store/tasks';
import type { Task } from '../store/types';
import { closeIfMergedClean } from './close-after-pr-merge';
import { prMergeBlocker } from './pr-actions';

const IPC_ERROR_PREFIX = /^Error invoking remote method '[^']+': (?:Error: )?/;
// Worded by `mergeFailure` in electron/ipc/git-merge.ts and by `prMergeBlocker`.
const CONFLICT_ERRORS = /stopped on conflicts|has conflicts with its base branch/;

// A coordinator closes separately, as in the Finish dialog.
const closesSeparately = (task: Task) => Boolean(task.delegationParent || task.coordinatorMode);

async function mergeLocally(task: Task): Promise<void> {
  // Read before merging: cleanup removes the task from the store.
  const { id, name, projectId, branchName } = task;
  const closes = finishRequest(id)?.closes ?? [];
  await mergeTask(id, {
    cleanup: !closesSeparately(task) && cleansUpOnMerge(projectId),
    // Edits in the main checkout are never set aside unseen: the backend refuses
    // them here, and the Finish dialog warns before it sets them aside.
    allowDirtyTarget: false,
  });
  clearFinishRequest(id);
  void advanceKanbanCard(projectId, branchName, 'done');
  // The card listing them goes with the merge, and no PR closes them.
  if (closes.length)
    showNotification(`Merged ${name}. Close by hand: ${closes.map((n) => `#${n}`).join(', ')}`, {
      tone: 'success',
      durationMs: NOTIFICATION_ERROR_MS,
    });
}

async function mergeThroughPr(
  task: Task,
  pr: PullRequestDetails & { url: string },
  options: { headSha: string; unattended: boolean },
): Promise<'merged' | 'queued'> {
  const blocker = prMergeBlocker(pr);
  if (blocker) throw new Error(blocker);
  if (pr.headRefOid !== options.headSha)
    throw new Error(`PR #${pr.number} is not at the requested commit; the agent has to push.`);
  const { id, worktreePath, branchName, baseBranch } = task;
  const merged = await mergePullRequestForTask(id, {
    prUrl: pr.url,
    method: pr.mergeMethods[0],
    headSha: options.headSha,
  });
  if (!merged) return 'queued';
  clearFinishRequest(id);
  showNotification(`Merged PR #${pr.number}`, { tone: 'success' });
  if (closesSeparately(task) || !closesTaskOnMerge(task.projectId)) return 'merged';
  const closed = await closeIfMergedClean(
    { id, worktreePath, branchName, baseBranch },
    pr.headRefOid,
  );
  // Nobody is watching an automatic merge; the board shows the task as merged instead.
  if (!closed && !options.unattended) setPendingAction({ type: 'close', taskId: id });
  return 'merged';
}

async function mergeRequested(
  task: Task,
  options: { headSha: string; unattended: boolean },
): Promise<'merged' | 'queued'> {
  // A pull request opened since the last probe must not be bypassed by a local merge.
  const knownPrUrl = taskPrUrl(task);
  if ((await searchTaskPrs(task.id)) === 'failed')
    throw new Error('GitHub could not be asked whether this branch has a pull request.');
  // After asking GitHub, so the gap before the merge is one local read.
  // shortcut: HEAD and a clean worktree are checked here, not inside the merge's worktree
  // lock, so a commit or edit made in that moment goes with a local merge, and its cleanup
  // removes the edit. Upgrade path: pass the sha to the backend merge and check both under
  // the lock.
  const scan = await scanCommitted(task);
  if (scan.headSha !== options.headSha)
    throw new Error('The branch has new commits since the agent asked to finish.');
  const url = taskPrUrl(task);
  const pr = url ? await getPullRequestDetails(url) : undefined;
  if (pr?.state === 'MERGED') {
    clearFinishRequest(task.id);
    return 'merged';
  }
  // Closing the PR takes back an approval given to merge it.
  if (pr?.state === 'CLOSED' && options.unattended)
    throw new Error(`PR #${pr.number} was closed; merging locally needs your click.`);
  if (url && pr && pr.state !== 'CLOSED') {
    // Merge was offered on local facts; this PR's checks were never waited for.
    if (url !== knownPrUrl)
      throw new Error(`PR #${pr.number} was opened since; Merge waits for its checks.`);
    return mergeThroughPr(task, { ...pr, url }, options);
  }
  await mergeLocally(task);
  return 'merged';
}

/**
 * The card's Merge, and the watcher's once the user approved in the chat or
 * on the card (`unattended`). A failure or a queued merge stays on the card as a note and
 * takes back the approval, so nothing retries unseen.
 */
export async function mergeFinishRequest(taskId: string, unattended = false): Promise<void> {
  const task = store.tasks[taskId];
  const request = finishRequest(taskId);
  if (!task || !request || finishRuntime(taskId).merging) return;
  setFinishRuntime(taskId, { merging: true });
  let note: string;
  let failed = false;
  let conflicts = false;
  try {
    const outcome = await mergeRequested(task, { headSha: request.headSha, unattended });
    if (outcome === 'merged') return;
    note = 'GitHub accepted the merge but has not merged it yet.';
  } catch (error) {
    const message = errMessage(error).replace(IPC_ERROR_PREFIX, '');
    failed = true;
    conflicts = CONFLICT_ERRORS.test(message);
    note = `${unattended ? 'Automatic merge stopped: ' : ''}${message}`;
  }
  // Approval first: ending `merging` re-runs the watcher at once, and with the
  // approval still standing it would start the merge again.
  if (unattended) setFinishAutoMerge(taskId, false);
  setFinishRuntime(taskId, failed ? { note, failed, ...(conflicts && { conflicts }) } : { note });
}
