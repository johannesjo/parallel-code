import {
  batch,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  on,
  onCleanup,
  untrack,
} from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
import { UNSEEN_FILES_ERROR } from '../../electron/shared/commit-errors';
import { MERGE_CANCELLED, UPDATE_CANCELLED } from '../../electron/shared/git-cancelled';
import { isAdoptableBranch } from '../lib/branch-divergence';
import type { CoverageComparison } from '../lib/coverage-comparison';
import { invoke } from '../lib/ipc';
import { errMessage, warn as logWarn } from '../lib/log';
import { canSetAside } from '../lib/merge-target';
import {
  allUncommitted,
  pathsOf,
  readNestedWork,
  readUncommittedFiles,
} from '../lib/uncommitted-files';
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
import type {
  ChangedFile,
  CommitInfo,
  MergeStatus,
  UncommittedFile,
  WorktreeStatus,
} from '../ipc/types';
import { buildMergeReadiness } from '../lib/merge-readiness';
import { buildSquashMessage, formatSquashMessage } from './squash-message';

interface MergeStateProps {
  open: boolean;
  task: Task;
  initialCleanup: boolean;
}

export type BaseSync = 'rebase' | 'merge';

/** What is not committed in the task's worktree. */
export interface Uncommitted {
  /** Every such file, which goes when the worktree does. */
  files: UncommittedFile[];
  /** Those that a commit takes. */
  committable: ChangedFile[];
}

/** Asked for while the user edits the title, so it stays quiet rather than moving the buttons. */
export const EMPTY_TITLE_NOTE = 'Add a commit title.';

/** What git or a commit hook said, without Node's preamble. */
const gitMessage = (err: unknown) =>
  errMessage(err)
    .replace(/^Command failed: .*\n/, '')
    .trim();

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
  /** The commit message while its field is open. Kept here, as the notice it is in is rebuilt
   *  whenever the facts are read against another base. */
  const [commitMessage, setCommitMessage] = createSignal<string | null>(null);
  const [committing, setCommitting] = createSignal(false);
  const [commitError, setCommitError] = createSignal('');
  /** How many files the last commit made here took. */
  const [committed, setCommitted] = createSignal(0);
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
        forTaskClose: true,
        worktreePath: src.path,
        baseBranch: src.baseBranch,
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
  const [uncommittedFiles, { refetch: refetchUncommitted, mutate: mutateUncommitted }] =
    createResource(resourceSource, (src) =>
      // Without the names the warning still stands, so a failed read lists none.
      readUncommittedFiles(src.path).catch((err: unknown) => {
        logWarn('finish', 'Reading the uncommitted files failed', { err: errMessage(err) });
        return [];
      }),
    );
  /** Work in repositories inside the worktree, which no merge takes along, a sentence each. */
  const [nestedWork, { refetch: refetchNestedWork, mutate: mutateNestedWork }] = createResource(
    resourceSource,
    (src) => readNestedWork(src.path),
  );
  // Accessors then read undefined during the refetch instead of the previous
  // target's facts, which unguarded reads (blockers, banners) would show.
  const clearGitFacts = () => {
    mutateUncommitted(undefined);
    mutateNestedWork(undefined);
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
  /** Resolves once the facts are in. */
  const refetchAll = () =>
    Promise.all([
      refetchBranchLog(),
      refetchBranchCommits(),
      refetchMergeStatus(),
      refetchWorktreeStatus(),
      refetchUncommitted(),
      refetchNestedWork(),
    ]);

  const commitCount = () => (branchLog() ?? '').split('\n').filter((line) => line.trim()).length;
  const hasConflicts = () => (mergeStatus()?.conflicting_files.length ?? 0) > 0;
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
  /** The ignored files in the worktree that this way to bring it in would overwrite, so they block it. */
  const ignoredBy = (kind: BaseSync) => mergeStatus()?.ignored_overlap?.[kind] ?? [];
  const hasCommittedChangesToMerge = () => worktreeStatus()?.has_committed_changes ?? false;
  /**
   * The task's uncommitted files, once both reads are in; empty when they could not be listed.
   * Kept while a commit runs, so the warning gives way to the outcome in one step.
   */
  const uncommitted = createMemo<Uncommitted | undefined>((shown) => {
    if (committing()) return shown;
    const status = worktreeStatus();
    const committable = uncommittedFiles();
    if (!status?.has_uncommitted_changes || !committable) return undefined;
    return { files: allUncommitted(committable, status), committable };
  });
  /** Whether merging here also removes the worktree, with anything not committed in it. */
  const removesWorktree = () => !requiresSeparateClose() && cleanupAfterMerge();
  /** Git is rewriting the worktree, so nothing else may. */
  const worktreeBusy = () => merging() || syncing() !== null || committing();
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
  const conflictBlocker = () =>
    hasConflicts() ? `Resolve the conflicts with ${baseBranchName()} first.` : undefined;
  /** Why Merge is unavailable, in the order the notices above it explain. */
  const mergeBlocker = (): string | undefined => {
    if (wantMain() && !mainTarget()) return 'Finding the main branch…';
    if (!worktreeStatus()) return 'Checking the branch…';
    // What a merge would leave behind or delete is named before it can start.
    if (worktreeStatus()?.has_uncommitted_changes && !uncommitted()) return 'Checking the branch…';
    if (removesWorktree() && !nestedWork()) return 'Checking the branch…';
    if (hasBranchMismatch()) return "The worktree is not on this task's branch.";
    // A branch with no work at all is nothingToMerge, which offers Close task instead.
    if (!hasCommittedChangesToMerge()) {
      if (worktreeStatus()?.has_commits_ahead) return 'Review the branch history before merging.';
      return worktreeStatus()?.has_uncommitted_changes
        ? 'Commit the changes to merge them.'
        : 'Could not confirm whether this branch has commits to merge.';
    }
    const conflicts = conflictBlocker();
    if (conflicts) return conflicts;
    const target = targetUncommitted();
    if (target?.blocked === 'repository') return 'The worktree belongs to another repository.';
    if (target?.blocked === 'operation')
      return `Finish or abort the Git operation in progress in ${baseBranchName()} first.`;
    if (target?.blocked === 'conflicts')
      return `Resolve the conflicts in ${baseBranchName()} first.`;
    if (target?.overlap.length)
      return `Commit or stash the changes in ${baseBranchName()} that this merge touches.`;
    if (target?.ignored?.length)
      return `Move the ignored files in ${baseBranchName()} that this merge would overwrite.`;
    if (target && !canSetAside(target))
      return `Commit or discard the changes in ${baseBranchName()} first.`;
    if (squash() && !squashTitle().trim()) return EMPTY_TITLE_NOTE;
    return undefined;
  };
  // A commit or an update still running is said by its own button, so neither adds a blocker to
  // the footer.
  const canMerge = () => !merging() && !worktreeBusy() && !mergeBlocker();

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
        if (readMidway || ownRequests === 0) void refetchAll();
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
      setCommitMessage(null);
      setCommitError('');
      setCommitted(0);
      // A merge, an update or a commit that still runs from before keeps its hold and ends it.
      setCoverageComparison(null);
      readMidway = untrack(() => gitWork().length > 0);
      // Drop the previous open's cached data so accessors return undefined
      // during refetch — otherwise unguarded reads (uncommitted-changes
      // warning, branch-mismatch banner) flash the stale snapshot until the
      // new fetch resolves. Then trigger refetch as a safety net for cases
      // where source tracking alone misses (e.g. external rebase by AI
      // agent while dialog was closed).
      clearGitFacts();
      void refetchAll();
    }
  });

  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });
  /** Closed meanwhile, the dialog cannot say how something ended. */
  const left = () => disposed || !props.open;
  /** Reports a failure in the dialog, or as a message once the user has left it. */
  function report(show: (message: string) => void, what: string, message: string): void {
    if (left()) showNotification(`${what}: ${message}`, { tone: 'error' });
    else show(message);
  }

  /** The branch moved without a turn ending; cards and checks about it would keep the old state. */
  function followBranch(why: string): void {
    const taskId = props.task.id;
    void refreshBranchFacts(taskId);
    // New commits outdate the checks; re-run where the project runs them on its own.
    if (backgroundVerifyEnabled(taskId)) {
      runBackgroundVerify(taskId, () => getTaskDotStatus(taskId) !== 'busy').catch((err) => {
        console.error(`Verify after ${why} failed:`, err);
      });
    }
  }

  /** Brings the base into the branch by rebase or by a merge commit. */
  async function syncWithBase(kind: BaseSync): Promise<void> {
    if (worktreeBusy()) return;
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
      setCommitted(0);
      void refetchAll();
      followBranch('base sync');
    } catch (err) {
      const message = gitMessage(err);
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

  /** Commits the files the dialog names. A failure, such as a hook's refusal, lands in `commitError`. */
  async function commitUncommitted(message: string): Promise<void> {
    const { files = [], committable = [] } = uncommitted() ?? {};
    if (worktreeBusy() || merging() || !committable.length) return;
    // The last outcome stays up until this one is in, so nothing moves in between.
    setCommitting(true);
    let failure = '';
    let count = 0;
    try {
      const paths = await invoke<string[]>(IPC.CommitAll, {
        worktreePath: props.task.worktreePath,
        message,
        // Refuses new files that appeared since, instead of committing them unseen.
        shownPaths: files.map((file) => file.path),
      });
      // A moved file is in the commit by both its names.
      const movedFrom = new Set(committable.map((file) => file.previous_path));
      count = paths.filter((path) => !movedFrom.has(path)).length;
      followBranch('commit');
    } catch (err) {
      failure = gitMessage(err) || 'Git gave no reason. A commit hook may have refused it.';
      if (failure.startsWith(UNSEEN_FILES_ERROR)) failure += '. Commit again to include them.';
    }
    if (failure && left())
      showNotification(`Commit failed for “${props.task.name}”. Open Finish to try again.`, {
        tone: 'error',
      });
    // After a failure too: the agent may have committed first, or added the files refused here.
    await refetchAll();
    batch(() => {
      setCommitError(failure);
      if (!failure) {
        setCommitted(count);
        setCommitMessage(null);
        setSyncDone(null);
      }
      setCommitting(false);
    });
  }

  // Squash may be ticked before the commits load, or before a commit made here adds one;
  // prefill once they are in, unless typed in.
  let prefilled = '';
  const squashEdited = () => {
    const shown = formatSquashMessage({ title: squashTitle(), body: squashBody() });
    return shown !== '' && shown !== prefilled;
  };
  createEffect(() => {
    const commits = branchCommits();
    if (!squash() || !commits || untrack(squashEdited)) return;
    const message = buildSquashMessage(
      commits,
      untrack(() => props.task.name),
    );
    prefilled = formatSquashMessage(message);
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
        cleanup: removesWorktree(),
        shown: {
          files: pathsOf(uncommitted()?.files ?? []),
          repositories: nestedWork() ?? [],
        },
        // The dialog warned about them; the backend refuses if the merge touches them.
        allowDirtyTarget: true,
        baseBranch: mainTarget(),
      });
      void advanceKanbanCard(projectId, branchName, 'done');
      return true;
    } catch (err) {
      const message = gitMessage(err);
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
    conflictBlocker,
    alreadyLanded,
    nothingToMerge,
    targetUncommitted,
    uncommittedOverlap,
    ignoredBy,
    uncommitted,
    nestedWork,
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
    squashEdited,
    setCleanupAfterMerge,
    removesWorktree,
    worktreeBusy,
    syncing,
    syncError,
    syncConflict,
    syncDone,
    syncWithBase,
    commitMessage,
    setCommitMessage,
    committing,
    commitError,
    committed,
    commitUncommitted,
    setCoverageComparison,
    merge,
  };
}

export type MergeState = ReturnType<typeof createMergeState>;
