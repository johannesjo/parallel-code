import { createEffect, createResource, createSignal, on, onCleanup, untrack } from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
import { fileList } from '../../electron/shared/file-list';
import { MERGE_CANCELLED, UPDATE_CANCELLED } from '../../electron/shared/git-cancelled';
import { isAdoptableBranch } from '../lib/branch-divergence';
import type { CoverageComparison } from '../lib/coverage-comparison';
import { invoke } from '../lib/ipc';
import { errMessage } from '../lib/log';
import { canSetAside } from '../lib/merge-target';
import {
  backgroundVerifyEnabled,
  getPrChecks,
  getProject,
  getProjectBaseBranch,
  getProjectPath,
  getTaskDotStatus,
  getVerifyCommand,
  mergeTask,
  refreshBranchFacts,
  runBackgroundVerify,
  store,
} from '../store/store';
import type { Task } from '../store/types';
import { advanceKanbanCard } from '../store/kanban';
import { NOTIFICATION_ERROR_MS, showNotification } from '../store/notification';
import { cancelTaskGit, runTaskGit, taskGitCancelling, taskGitWork } from '../store/task-git';
import type { CommitInfo, MergeStatus, WorktreeStatus } from '../ipc/types';
import { buildMergeReadiness } from './merge-readiness';
import { buildSquashMessage, formatSquashMessage } from './squash-message';

interface MergeStateProps {
  open: boolean;
  task: Task;
  initialCleanup: boolean;
}

export type BaseSync = 'rebase' | 'merge';

/** Electron wraps every IPC rejection in this. */
const IPC_ERROR_PREFIX = /^Error invoking remote method '[^']+': (?:Error: )?/;

/** Asked for while the user edits the title, so it stays quiet rather than moving the buttons. */
export const EMPTY_TITLE_NOTE = 'Add a commit title.';

/** Git facts and form state behind the merge option of the finish dialog. */
export function createMergeState(props: MergeStateProps) {
  const [mergeError, setMergeError] = createSignal('');
  // Longer than git works on it: the task goes after its merge.
  const [ownMerge, setOwnMerge] = createSignal(false);
  /** What git does for the task, whoever asked for it: this dialog, its finish card or the phone. */
  const gitWork = () => taskGitWork(props.task.id);
  const merging = () => ownMerge() || gitWork().includes('merge');
  const [squash, setSquash] = createSignal(false);
  const [cleanupAfterMerge, setCleanupAfterMerge] = createSignal(false);
  const [squashTitle, setSquashTitle] = createSignal('');
  const [squashBody, setSquashBody] = createSignal('');
  // Rebase and merge-base share one slot: both rewrite the same worktree.
  const syncing = (): BaseSync | null =>
    gitWork().includes('rebase') ? 'rebase' : gitWork().includes('merge-base') ? 'merge' : null;
  const [syncError, setSyncError] = createSignal('');
  const [syncDone, setSyncDone] = createSignal<BaseSync | null>(null);
  // Which sync stopped on conflicts, for the banner to offer another route.
  const [syncConflict, setSyncConflict] = createSignal<BaseSync | null>(null);
  // How the merge or sync ended that the user cancelled. As they asked for it, no error.
  const [cancelled, setCancelled] = createSignal<string>();
  const [coverageComparison, setCoverageComparison] = createSignal<CoverageComparison | null>(null);
  const requiresSeparateClose = () =>
    Boolean(props.task.delegationParent || props.task.coordinatorMode);
  // A sub-task forked from its parent lands there by default; this sends it to the
  // project's base instead. Per dialog, so the task's own base stays as created.
  const [wantMain, setWantMain] = createSignal(false);
  const [mainTarget, setMainTarget] = createSignal<string>();
  let targetRequest = 0;
  const basedOnParent = () => {
    const parentId = props.task.coordinatedBy;
    const parent = parentId ? store.tasks[parentId] : undefined;
    // A direct-mode coordinator works on the base itself, e.g. main: no separate parent branch.
    return parent?.gitIsolation === 'worktree' && parent.branchName === props.task.baseBranch;
  };
  /** Where the merge lands: the chosen main branch, else the task's base. */
  const targetBranch = () => mainTarget() ?? props.task.baseBranch;

  const resourceSource = () =>
    props.open
      ? {
          path: props.task.worktreePath,
          branch: props.task.branchName,
          baseBranch: targetBranch(),
          projectRoot: getProjectPath(props.task.projectId),
        }
      : null;
  const [branchLog, { refetch: refetchBranchLog, mutate: mutateBranchLog }] = createResource(
    resourceSource,
    (src) =>
      invoke<string>(IPC.GetBranchLog, { worktreePath: src.path, baseBranch: src.baseBranch }),
  );
  const [branchCommits, { refetch: refetchBranchCommits, mutate: mutateBranchCommits }] =
    createResource(resourceSource, (src) =>
      invoke<CommitInfo[]>(IPC.GetBranchCommits, {
        worktreePath: src.path,
        baseBranch: src.baseBranch,
        withBody: true,
      }),
    );
  const [worktreeStatus, { refetch: refetchWorktreeStatus, mutate: mutateWorktreeStatus }] =
    createResource(resourceSource, (src) =>
      invoke<WorktreeStatus>(IPC.GetWorktreeStatus, {
        worktreePath: src.path,
        baseBranch: src.baseBranch,
        closingBranch: src.branch,
      }),
    );
  const [mergeStatus, { refetch: refetchMergeStatus, mutate: mutateMergeStatus }] = createResource(
    resourceSource,
    (src) =>
      invoke<MergeStatus>(IPC.CheckMergeStatus, {
        worktreePath: src.path,
        baseBranch: src.baseBranch,
        // Also reports uncommitted changes where the merge would land.
        projectRoot: src.projectRoot,
      }),
  );
  // Accessors then read undefined during the refetch instead of the previous
  // target's facts, which unguarded reads (blockers, banners) would show.
  const clearGitFacts = () => {
    mutateBranchLog(undefined);
    mutateBranchCommits(undefined);
    mutateMergeStatus(undefined);
    mutateWorktreeStatus(undefined);
  };
  async function setMergeIntoMain(on: boolean): Promise<void> {
    // A newer toggle wins over a lookup still in flight.
    const request = ++targetRequest;
    setWantMain(on);
    // Outcomes shown so far were against the previous target.
    clearOutcomes();
    if (!on) {
      if (mainTarget() === undefined) return;
      clearGitFacts();
      setMainTarget(undefined);
      return;
    }
    try {
      const project = getProject(props.task.projectId);
      if (!project) throw new Error('Project not found');
      const branch = await getProjectBaseBranch(project);
      if (request !== targetRequest) return;
      clearGitFacts();
      setMainTarget(branch);
    } catch (err) {
      if (request !== targetRequest) return;
      setWantMain(false);
      setMergeError(errMessage(err));
    }
  }
  const refetchAll = () => {
    refetchBranchLog();
    refetchBranchCommits();
    refetchMergeStatus();
    refetchWorktreeStatus();
  };

  const commitCount = () => (branchLog() ?? '').split('\n').filter((line) => line.trim()).length;
  const hasConflicts = () => (mergeStatus()?.conflicting_files.length ?? 0) > 0;
  /** What removing the task with the merge would lose, as the merge leaves it out. */
  const leftOut = (): string | undefined => {
    const status = worktreeStatus();
    if (status?.has_uncommitted_changes) return 'its uncommitted changes';
    return status?.nested_work && `what may be nowhere else in ${fileList(status.nested_work)}`;
  };
  const canCleanUp = () => !requiresSeparateClose() && !leftOut();
  /** The branch's commits are on the base already, e.g. cherry-picked there.
   *  The check ran on the worktree's HEAD, which says nothing about the task's
   *  own branch while another one is checked out. */
  const alreadyLanded = () => mergeStatus()?.already_landed === true && !hasBranchMismatch();
  /** The task's branch holds no work at all, committed or not, such as when
   *  that work went out on another branch. A merge commit counts as work: it
   *  can carry changes of its own. */
  const nothingToMerge = () => {
    const status = worktreeStatus();
    return (
      status?.has_commits_ahead === false &&
      status.has_uncommitted_changes === false &&
      !hasBranchMismatch()
    );
  };
  /** Uncommitted changes in the base checkout; the merge sets them aside. */
  const targetUncommitted = () => mergeStatus()?.target_uncommitted;
  /** The task's uncommitted files the base changed too: they block bringing it in. */
  const uncommittedOverlap = () => mergeStatus()?.uncommitted_overlap ?? [];
  const hasCommittedChangesToMerge = () => worktreeStatus()?.has_committed_changes ?? false;
  const baseBranchName = () => targetBranch() ?? mergeStatus()?.base_branch ?? 'main';
  const selectedAgentId = () => {
    const selected = props.task.selectedAgentId;
    if (
      props.task.id !== store.activeTaskId &&
      selected &&
      props.task.agentIds.includes(selected)
    ) {
      return selected;
    }
    const active = store.activeAgentId;
    if (active && props.task.agentIds.includes(active)) return active;
    if (selected && props.task.agentIds.includes(selected)) return selected;
    return props.task.agentIds[0];
  };
  const hasBranchMismatch = () => {
    const status = worktreeStatus();
    if (!status) return false;
    const current = status.current_branch;
    // null means detached HEAD — also a mismatch
    return current === null || current !== props.task.branchName;
  };
  // Never offer adopting the base branch: merge would become a self-merge and
  // close-time cleanup would try to delete the base.
  const adoptableWorktreeBranch = () => {
    const status = worktreeStatus();
    const current = status?.current_branch;
    if (!current || current === props.task.branchName) return null;
    return isAdoptableBranch(current, props.task.baseBranch ?? status?.base_branch)
      ? current
      : null;
  };
  const mergeReadiness = () =>
    buildMergeReadiness({
      expectedBranch: props.task.branchName,
      mergeStatus: mergeStatus(),
      mergeStatusLoading: mergeStatus.loading,
      worktreeStatus: worktreeStatus(),
      worktreeStatusLoading: worktreeStatus.loading,
      verification: props.task.verification,
      verificationRun: props.task.verificationRun,
      verifyCommandConfigured: Boolean(getVerifyCommand(props.task.id)),
      prChecks: getPrChecks(props.task.id),
      coverage: coverageComparison(),
    });
  /** Why Merge is unavailable, in the order the notices above it explain. */
  const mergeBlocker = (): string | undefined => {
    if (wantMain() && !mainTarget()) return 'Finding the main branch…';
    if (!worktreeStatus()) return 'Checking the branch…';
    if (hasBranchMismatch()) return "The worktree is not on this task's branch.";
    // A branch with no work at all is nothingToMerge, which offers Close task instead.
    if (!hasCommittedChangesToMerge()) {
      if (worktreeStatus()?.has_commits_ahead) return 'Review the branch history before merging.';
      return worktreeStatus()?.has_uncommitted_changes
        ? 'Commit the changes to merge them.'
        : 'Could not confirm whether this branch has commits to merge.';
    }
    if (hasConflicts()) return `Resolve the conflicts with ${baseBranchName()} first.`;
    const target = targetUncommitted();
    if (target?.blocked === 'operation')
      return `Finish or abort the Git operation in progress in ${baseBranchName()} first.`;
    if (target?.blocked === 'conflicts')
      return `Resolve the conflicts in ${baseBranchName()} first.`;
    if (target?.overlap.length)
      return `Commit or stash the changes in ${baseBranchName()} that this merge touches.`;
    if (target && !canSetAside(target))
      return `Commit or discard the changes in ${baseBranchName()} first.`;
    if (squash() && !squashTitle().trim()) return EMPTY_TITLE_NOTE;
    return undefined;
  };
  const canMerge = () => !merging() && !mergeBlocker();

  function clearOutcomes(): void {
    setMergeError('');
    setSyncError('');
    setSyncDone(null);
    setSyncConflict(null);
    setCancelled(undefined);
  }

  // What git works on is read in between two states, such as a rebase's detached HEAD.
  let readMidway = false;
  let ownRequests = 0;
  createEffect(
    on(
      () => gitWork().length > 0,
      (working, worked) => {
        if (working || !worked || !props.open) return;
        // A request of this dialog refetches where it changed something.
        if (readMidway || ownRequests === 0) refetchAll();
        readMidway = false;
      },
    ),
  );

  createEffect(() => {
    if (props.open) {
      targetRequest++;
      setWantMain(false);
      setMainTarget(undefined);
      setCleanupAfterMerge(props.initialCleanup);
      setSquash(false);
      setSquashTitle('');
      setSquashBody('');
      clearOutcomes();
      setCoverageComparison(null);
      readMidway = untrack(() => gitWork().length > 0);
      // Drop the previous open's cached data so accessors return undefined
      // during refetch — otherwise unguarded reads (uncommitted-changes
      // warning, branch-mismatch banner) flash the stale snapshot until the
      // new fetch resolves. Then trigger refetch as a safety net for cases
      // where source tracking alone misses (e.g. external rebase by AI
      // agent while dialog was closed).
      clearGitFacts();
      refetchAll();
    }
  });

  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });
  /** Reports a failure in the dialog, or as a message once the user has left it. */
  function report(show: (message: string) => void, what: string, message: string): void {
    if (props.open && !disposed) show(message);
    else showNotification(`${what}: ${message}`, { durationMs: NOTIFICATION_ERROR_MS });
  }

  /** Brings the base into the branch by rebase or by a merge commit. */
  async function syncWithBase(kind: BaseSync): Promise<void> {
    if (syncing()) return;
    clearOutcomes();
    ownRequests++;
    const { id, name, worktreePath } = props.task;
    const work = kind === 'merge' ? 'merge-base' : 'rebase';
    const channel = kind === 'merge' ? IPC.MergeBaseIntoTask : IPC.RebaseTask;
    const request = { worktreePath, baseBranch: targetBranch() };
    try {
      const note = await runTaskGit({ id, worktreePath }, work, () =>
        invoke<string | undefined>(channel, request),
      );
      if (note) showNotification(`${name}: ${note}`, { durationMs: NOTIFICATION_ERROR_MS });
      setSyncDone(kind);
      refetchAll();
      // The branch moved without a turn ending; cards about it would keep the old state.
      void refreshBranchFacts(props.task.id);
      // New commits outdate the checks; re-run where the project runs them on its own.
      if (backgroundVerifyEnabled(props.task.id)) {
        const taskId = props.task.id;
        runBackgroundVerify(taskId, () => getTaskDotStatus(taskId) !== 'busy').catch((err) => {
          console.error('Verify after base sync failed:', err);
        });
      }
    } catch (err) {
      const message = errMessage(err).replace(IPC_ERROR_PREFIX, '');
      if (message === UPDATE_CANCELLED) {
        setCancelled(message);
        return;
      }
      report(setSyncError, `${name} was not updated`, message);
      // Worded by `syncWithBase` in electron/ipc/git-merge.ts; other failures are not conflicts.
      if (message.includes('stopped on conflicts')) setSyncConflict(kind);
    } finally {
      ownRequests--;
    }
  }

  // Squash may be ticked before the commits load; prefill once they do, unless typed in.
  createEffect(() => {
    const commits = branchCommits();
    if (!squash() || !commits || untrack(squashTitle) || untrack(squashBody)) return;
    const message = buildSquashMessage(
      commits,
      untrack(() => props.task.name),
    );
    setSquashTitle(message.title);
    setSquashBody(message.body);
  });

  /** Resolves true when the merge went through; errors land in `mergeError`. */
  async function merge(): Promise<boolean> {
    setMergeError('');
    setCancelled(undefined);
    setOwnMerge(true);
    ownRequests++;
    // Read before merging: cleanup removes the task from the store.
    const { name, projectId, branchName } = props.task;
    try {
      await mergeTask(props.task.id, {
        squash: squash(),
        message: squash()
          ? formatSquashMessage({ title: squashTitle(), body: squashBody() })
          : undefined,
        cleanup: canCleanUp() && cleanupAfterMerge(),
        // The dialog warned about them; the backend refuses if the merge touches them.
        allowDirtyTarget: true,
        baseBranch: mainTarget(),
      });
      void advanceKanbanCard(projectId, branchName, 'done');
      return true;
    } catch (err) {
      const message = errMessage(err).replace(IPC_ERROR_PREFIX, '');
      if (message === MERGE_CANCELLED) setCancelled(message);
      else report(setMergeError, `${name} was not merged`, message);
      return false;
    } finally {
      ownRequests--;
      setOwnMerge(false);
    }
  }

  return {
    branchLog,
    worktreeStatus,
    branchCommits,
    mergeStatus,
    refetchAll,
    commitCount,
    hasConflicts,
    alreadyLanded,
    nothingToMerge,
    targetUncommitted,
    uncommittedOverlap,
    hasCommittedChangesToMerge,
    baseBranchName,
    targetBranch,
    basedOnParent,
    mergeIntoMain: wantMain,
    setMergeIntoMain,
    selectedAgentId,
    hasBranchMismatch,
    adoptableWorktreeBranch,
    mergeReadiness,
    canMerge,
    mergeBlocker,
    requiresSeparateClose,
    leftOut,
    canCleanUp,
    mergeError,
    merging,
    /** Whether there is something `cancel` can stop: not while a merged task is removed. */
    cancellable: () => gitWork().length > 0,
    cancelling: () => taskGitCancelling(props.task.id),
    cancel: () => void cancelTaskGit(props.task.id),
    cancelled,
    squash,
    setSquash,
    squashTitle,
    setSquashTitle,
    squashBody,
    setSquashBody,
    cleanupAfterMerge,
    setCleanupAfterMerge,
    syncing,
    syncError,
    syncConflict,
    syncDone,
    syncWithBase,
    setCoverageComparison,
    merge,
  };
}

export type MergeState = ReturnType<typeof createMergeState>;
