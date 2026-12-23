/**
 * Merges a task's finish request as the Finish dialog would by default: locally
 * into the base branch, or through its pull request. Only the commit the agent
 * declared finished merges. Lives with the components because closing after a
 * PR merge goes through the close dialog's helpers.
 */

import { IPC } from '../../electron/ipc/channels';
import { MERGE_CANCELLED } from '../../electron/shared/git-cancelled';
import type { MergeStatus, MergeTargetChanges, PullRequestDetails } from '../ipc/types';
import { invoke } from '../lib/ipc';
import { errMessage, warn } from '../lib/log';
import { canSetAside, describeTargetChanges } from '../lib/merge-target';
import { store } from '../store/core';
import { finishRequest, finishRuntime, setFinishRuntime } from '../store/finish-request-state';
import { clearFinishRequest, scanCommitted, setFinishAutoMerge } from '../store/finish-requests';
import { setPendingAction } from '../store/focus';
import { getPullRequestDetails, mergePullRequestForTask } from '../store/github';
import { advanceKanbanCard } from '../store/kanban';
import { NOTIFICATION_ERROR_MS, showNotification } from '../store/notification';
import { searchTaskPrs } from '../store/pr-checks';
import { cleansUpOnMerge, closesTaskOnMerge, getProjectPath } from '../store/projects';
import { cancelTaskGit } from '../store/task-git';
import { taskPrUrl } from '../store/task-prs';
import { hideFinishedTurn, mergeTask } from '../store/tasks';
import type { Task } from '../store/types';
import { closeIfMergedClean } from './close-after-pr-merge';
import { prMergeBlocker } from './pr-actions';

const IPC_ERROR_PREFIX = /^Error invoking remote method '[^']+': (?:Error: )?/;
// Worded by `mergeFailure` in electron/ipc/git-merge.ts and by `prMergeBlocker`.
const CONFLICT_ERRORS = /stopped on conflicts|has conflicts with its base branch/;

// A coordinator closes separately, as in the Finish dialog.
const closesSeparately = (task: Task) => Boolean(task.delegationParent || task.coordinatorMode);

/** Stops a merge on the uncommitted changes of the checkout it would land in. */
class TargetChangesError extends Error {
  constructor(readonly target: MergeTargetChanges) {
    super(describeTargetChanges(target));
  }
}

/** The merge went through, and a task that stays open waits for nothing more. */
function endFinish(taskId: string): void {
  // Before the request goes, which on its own would offer Finish again for a moment.
  hideFinishedTurn(taskId);
  clearFinishRequest(taskId);
}

async function targetChanges(task: Task): Promise<MergeTargetChanges | undefined> {
  try {
    const status = await invoke<MergeStatus>(IPC.CheckMergeStatus, {
      worktreePath: task.worktreePath,
      baseBranch: task.baseBranch,
      projectRoot: getProjectPath(task.projectId),
    });
    return status.target_uncommitted;
  } catch (err) {
    // The merge checks again and refuses by itself; only the help on the card is lost.
    warn('finish', 'Could not check the merge target for uncommitted changes', {
      taskId: task.id,
      error: errMessage(err),
    });
    return undefined;
  }
}

async function mergeLocally(
  task: Task,
  target: MergeTargetChanges | undefined,
  setAside: boolean,
): Promise<void> {
  if (finishRuntime(task.id).cancelling) throw new Error(MERGE_CANCELLED);
  // Edits in the main checkout are never set aside unseen: the card names them first.
  if (target && !(setAside && canSetAside(target))) throw new TargetChangesError(target);
  // Read before merging: cleanup removes the task from the store.
  const { id, name, projectId, branchName } = task;
  const closes = finishRequest(id)?.closes ?? [];
  const { note } = await mergeTask(id, {
    cleanup: !closesSeparately(task) && cleansUpOnMerge(projectId),
    allowDirtyTarget: setAside,
  });
  endFinish(id);
  void advanceKanbanCard(projectId, branchName, 'done');
  // The card listing them goes with the merge, and no PR closes them. This replaces the
  // merge's own notice, so it repeats what that one had to say.
  if (closes.length) {
    const byHand = `Merged ${name}. Close by hand: ${closes.map((n) => `#${n}`).join(', ')}`;
    showNotification(note ? `${byHand}. ${note}` : byHand, {
      ...(!note && { tone: 'success' }),
      durationMs: NOTIFICATION_ERROR_MS,
    });
  }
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
  endFinish(id);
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
  options: { headSha: string; unattended: boolean; setAside: boolean },
): Promise<'merged' | 'queued'> {
  // A pull request opened since the last probe must not be bypassed by a local merge.
  const knownPrUrl = taskPrUrl(task);
  // The main checkout is read alongside, so it adds nothing to the gap below.
  const [search, target] = await Promise.all([searchTaskPrs(task.id), targetChanges(task)]);
  if (search === 'failed')
    throw new Error('GitHub could not be asked whether this branch has a pull request.');
  // After asking GitHub, so the gap before the merge is one local read.
  // shortcut: HEAD and a clean worktree are checked here, not inside the merge's worktree
  // lock, so a commit made in that moment goes with a local merge; an edit does not, and
  // then keeps the task open. Upgrade path: pass the sha to the backend merge and check it
  // under the lock.
  const scan = await scanCommitted(task);
  if (scan.headSha !== options.headSha)
    throw new Error('The branch has new commits since the agent asked to finish.');
  const url = taskPrUrl(task);
  const pr = url ? await getPullRequestDetails(url) : undefined;
  if (pr?.state === 'MERGED') {
    endFinish(task.id);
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
  await mergeLocally(task, target, options.setAside);
  return 'merged';
}

/** Stops the card's merge, which must be a local one: GitHub finishes one it was asked for. */
export function cancelFinishMerge(taskId: string): void {
  const current = finishRuntime(taskId);
  if (!current.merging || current.cancelling) return;
  setFinishRuntime(taskId, { ...current, cancelling: true });
  // Does nothing before git is asked; `mergeLocally` then does not ask it.
  void cancelTaskGit(taskId);
}

/**
 * The card's Merge, and the watcher's once the user approved in the chat or
 * on the card (`unattended`). A failure or a queued merge stays on the card as a note and
 * takes back the approval, so nothing retries unseen. `setAside` is the click on
 * a card that named the uncommitted changes the merge would set aside.
 */
export async function mergeFinishRequest(
  taskId: string,
  { unattended = false, setAside = false }: { unattended?: boolean; setAside?: boolean } = {},
): Promise<void> {
  const task = store.tasks[taskId];
  const request = finishRequest(taskId);
  if (!task || !request || finishRuntime(taskId).merging) return;
  // Kept while merging, so the card's "Open folder" does not come and go under the pointer.
  const shown = finishRuntime(taskId).target;
  setFinishRuntime(taskId, { merging: true, ...(shown && { target: shown }) });
  let note: string;
  let failed = false;
  let conflicts = false;
  let target: MergeTargetChanges | undefined;
  try {
    const outcome = await mergeRequested(task, {
      headSha: request.headSha,
      unattended,
      setAside,
    });
    if (outcome === 'merged') return;
    note = 'GitHub accepted the merge but has not merged it yet.';
  } catch (error) {
    const message = errMessage(error).replace(IPC_ERROR_PREFIX, '');
    failed = message !== MERGE_CANCELLED;
    conflicts = CONFLICT_ERRORS.test(message);
    target = error instanceof TargetChangesError ? error.target : undefined;
    note = `${unattended && failed ? 'Automatic merge stopped: ' : ''}${message}`;
  }
  // Approval first: ending `merging` re-runs the watcher at once, and with the
  // approval still standing it would start the merge again.
  if (unattended) setFinishAutoMerge(taskId, false);
  setFinishRuntime(
    taskId,
    failed
      ? { note, failed, ...(conflicts && { conflicts }), ...(target && { target }) }
      : { note },
  );
}
