// Integrating a child's branch into its target: land_self (the child merges
// itself after passing verification) and merge_task (the coordinator merges
// it). Both rebase onto the target, run the project's verify command, merge,
// and record the landing state the renderer shows.

import { getMainBranch, mergeTask as gitMergeTask, rebaseTask } from '../../ipc/git.js';
import type { LandedMerge } from '../../ipc/git-merge.js';
import { buildVerifyEnv, verificationRunner } from '../../ipc/verify.js';
import { getAgentContainerName } from '../../ipc/pty.js';
import { isAboutIgnoredFiles } from '../../shared/file-list.js';
import { isAboutNestedWork } from '../../shared/uncommitted-work.js';
import { pendingVerificationRun } from '../../shared/verification-run.js';
import type { VerificationRun } from '../../ipc/shared-types.js';
import { IPC } from '../../ipc/channels.js';
import {
  detectPreambleFiles,
  buildNormalizedPreambleFileDiff,
  stripPreambleFromBranch,
} from '../preamble.js';
import {
  execStdout,
  containsBranch,
  currentBranch,
  hasCommitsBeyond,
  statusPaths,
  PREAMBLE_ARTIFACT_PATHS,
} from './child-git.js';
import { taskCommitTimeEnv } from '../../ipc/commit-times.js';
import { exec, runGit } from '../../ipc/git-exec.js';
import { findNestedWork } from '../../ipc/nested-work.js';
import { stageAll } from '../../ipc/sandboxed-git-ops.js';
import type { CoordinatorNotifications } from './notifications.js';
import type {
  ApiLandSelfResult,
  ApiMergeResult,
  CoordinatedTask,
  CoordinatorState,
  LandSelfInput,
  LandingState,
  SubtaskVerification,
} from '../types.js';

/** What merging a child's branch came to. */
export interface ChildMerge {
  mainBranch: string;
  linesAdded: number;
  linesRemoved: number;
  /** The child's commit that was merged. */
  mergedHead: string;
  /** What the user should know of the merge, such as a hook that was stopped. */
  warning?: string;
  /** Why the child has to stay, a sentence each: it holds work that is not in the merge. */
  kept?: string[];
}

/** `text` and what the user should know of the merge, for where nothing else says it. */
const withWarning = (text: string, { warning }: ChildMerge) =>
  warning ? `${text} ${warning}` : text;

/** A merged child was not cleaned up, as it holds work that is not in the merge. */
export class UnmergedWorkError extends Error {
  constructor(
    /** What `ChildMerge.kept` says. */
    readonly kept: string[],
  ) {
    super(kept.join(' '));
  }
}

/** What landing reads from, and asks of, the coordinator that owns it. */
export interface LandingHost {
  readonly tasks: ReadonlyMap<string, CoordinatedTask>;
  readonly coordinators: ReadonlyMap<string, CoordinatorState>;
  readonly notifications: CoordinatorNotifications;
  /** Throws once orchestration is disabled or the operation's epoch was canceled. */
  assertOrchestrationEnabled(epoch?: number): void;
  /** Tear down a self-landed child: notify, stop its agent, delete its worktree. Both
   *  this and `cleanupTask` fail with an UnmergedWorkError rather than delete more work. */
  cleanupLandedTaskResources(task: CoordinatedTask, merge: ChildMerge): Promise<void>;
  /** Close a child after merge_task's cleanup option. */
  cleanupTask(taskId: string, merge: ChildMerge): Promise<void>;
  notifyRenderer(channel: string, data: unknown): void;
}

/**
 * What deleting a worktree would lose in repositories inside it, and what to do about it. Only
 * what is committed or stashed there counts: a build can patch a dependency it cloned. The agent
 * may do as told and read the same again: git notes no push of a branch that a clone with
 * `--depth` or `--single-branch` does not follow. So the text also says when to stop.
 */
async function nestedWorkNote(worktreePath: string): Promise<string> {
  const repos = await findNestedWork(worktreePath);
  const named = (some: typeof repos) => some.map(({ path }) => path).join(', ');
  const holding = repos.filter(({ work }) => work && work.commits + work.stashes > 0);
  // Git must not look into one that a Docker agent could have made. A submodule belongs to the
  // project, so the agent cannot just delete it: the merge says that nobody looked.
  const unchecked = repos.filter(({ work, submodule }) => !work && !submodule);
  const notes: string[] = [];
  if (holding.length > 0)
    notes.push(
      `Its worktree has commits or stashes in ${named(holding)} that are not pushed. If they are ` +
        'yours and you may push there, commit what is stashed, push the commits and call ' +
        'land_self again. If only you made a repository and nobody needs it, delete it instead. ' +
        'Otherwise, or if it is named here again after that, leave it as it is and end your ' +
        'turn: the user decides about it.',
    );
  if (unchecked.length > 0)
    notes.push(
      `Its worktree has repositories that could not be checked for commits: ${named(unchecked)}. ` +
        'Look into them: push what you committed there if you may, then delete them if nobody ' +
        'else has work in them, and call land_self again. If you are not sure about one, or ' +
        'cannot delete it, leave it as it is and end your turn: the user decides about it.',
    );
  return notes.join(' ');
}

const GIT_LOCK_RETRY_DELAY_MS = 2_000;
/** Rebase-and-verify rounds before a base that other landings keep moving escalates. */
const LANDING_VERIFY_ATTEMPTS = 3;
const UNRESOLVED_LANDED_COMMIT = 'unresolved';

/** Says that the user has merged all there is to land. */
class MergedByUserError extends Error {
  constructor(base: string, head: string) {
    super(
      `The user has merged this task into ${base}, up to commit ${head.slice(0, 7)}, so nothing ` +
        'was merged now.',
    );
  }
}

/** For the child itself, whose parent may be waiting for it. */
const AFTER_USER_MERGE =
  'If you have done more since, commit that and call land_self again. Otherwise call ' +
  'signal_done, so that your parent knows that you are finished.';

/** For the agent that merges: ignored files in its way can be the user's, in any checkout. */
export function withIgnoredFilesAdvice(err: unknown): unknown {
  if (!(err instanceof Error) || !isAboutIgnoredFiles(err.message)) return err;
  return new Error(
    `${err.message} If you did not make them, leave them as they are and end your turn: the user ` +
      'decides about them.',
  );
}

function isPassedVerification(verification: SubtaskVerification | undefined): boolean {
  return Boolean(
    verification?.checks.length && verification.checks.every((check) => check.result === 'passed'),
  );
}

const VERIFY_ESCALATION_TAIL_LINES = 40;

/** Reason shown to the agent and the user; carries enough output to act on. */
function describeVerificationFailure(run: VerificationRun): string {
  const tail = run.outputTail.trim().split('\n').slice(-VERIFY_ESCALATION_TAIL_LINES).join('\n');
  const head =
    run.status === 'failed'
      ? `Verification failed (exit ${run.exitCode ?? '?'}): \`${run.command}\``
      : `Verification ${run.status.replace('_', ' ')}: \`${run.command}\`${run.message ? ` — ${run.message}` : ''}`;
  return tail ? `${head}\n${tail}` : head;
}

function verificationFailureReason(verification: SubtaskVerification | undefined): string {
  if (!verification?.checks.length) return 'land_self requires at least one verification check';
  const failed = verification.checks.find((check) => check.result !== 'passed');
  if (!failed) return 'verification passed';
  return `verification ${failed.result}: ${failed.name}${failed.reason ? ` — ${failed.reason}` : ''}`;
}

export class CoordinatorLanding {
  private landedOrderCounters = new Map<string, number>();

  constructor(private readonly host: LandingHost) {}

  /** A restored landed child keeps its place: later landings order after it. */
  seedLandedOrder(coordinatorTaskId: string, landedOrder: number): void {
    const current = this.landedOrderCounters.get(coordinatorTaskId) ?? 0;
    this.landedOrderCounters.set(coordinatorTaskId, Math.max(current, landedOrder));
  }

  forgetCoordinator(coordinatorTaskId: string): void {
    this.landedOrderCounters.delete(coordinatorTaskId);
  }

  private nextLandedOrder(coordinatorTaskId: string): number {
    const next = (this.landedOrderCounters.get(coordinatorTaskId) ?? 0) + 1;
    this.landedOrderCounters.set(coordinatorTaskId, next);
    return next;
  }

  private syncLandingState(task: CoordinatedTask): void {
    // Detach renderer MCP state only after a successful merge (landed states);
    // escalation/failure states leave it attached so the task stays reachable.
    const detachMcpState =
      task.landingState === 'landed_pending_review' ||
      task.landingState === 'landed_cleanup_failed';
    this.host.notifyRenderer(IPC.MCP_TaskStateSync, {
      taskId: task.id,
      verification: task.verification,
      verificationRun: task.verificationRun,
      landingState: task.landingState,
      landingReason: task.landingReason ?? null,
      landingSummary: task.landingSummary ?? null,
      landedMetadata: task.landedMetadata ?? null,
      needsReview:
        task.landingState === 'landed_pending_review' ||
        task.landingState === 'landed_cleanup_failed' ||
        task.landingState === 'landing_escalated' ||
        task.landingState === 'landing_failed',
      controlledBy: detachMcpState ? null : undefined,
      mcpConfigPath: detachMcpState ? null : undefined,
      mcpStartupStatus: detachMcpState ? null : undefined,
    });
  }

  /**
   * Refuses to land a child when the user has merged all of its commits in the Finish dialog.
   * What it did after that may land.
   */
  private async refuseMergedByUser(task: CoordinatedTask): Promise<void> {
    const { mergedByUser: merged, projectRoot, branchName } = task;
    if (merged === undefined) return;
    const base = task.baseBranch ?? (await getMainBranch(projectRoot));
    // The branch is gone when the user has closed the task along with it.
    const hasMore = await hasCommitsBeyond(projectRoot, branchName, [merged, base]).catch(
      () => false,
    );
    if (!hasMore) throw new MergedByUserError(base, merged);
    // They may just have merged that as well.
    if (task.mergedByUser !== merged) return this.refuseMergedByUser(task);
    task.mergedByUser = undefined;
  }

  /** Asked before each step of a landing. It takes minutes, and the user may merge the child
   *  meanwhile. */
  private async assertAllowed(task: CoordinatedTask, epoch: number): Promise<void> {
    await this.refuseMergedByUser(task);
    this.host.assertOrchestrationEnabled(epoch);
  }

  /** Rejects when the user has merged the child meanwhile: it then needs nobody's attention,
   *  whatever this landing ran into. */
  private async escalateLanding(
    task: CoordinatedTask,
    state: LandingState,
    reason: string,
  ): Promise<void> {
    await this.refuseMergedByUser(task);
    task.landingState = state;
    task.landingReason = reason;
    this.syncLandingState(task);
  }

  /** Runs the project's verify command in the task worktree, the same check the
   *  Finish dialog offers. Anything but a pass escalates so the user sees the
   *  task flagged, and throws so the calling agent sees the output.
   *  `assertAllowed` rejects once the landing is canceled; each retry checks it first. */
  private async verifyBeforeLanding(
    task: CoordinatedTask,
    assertAllowed: () => Promise<void>,
  ): Promise<string | undefined> {
    const coordinator = this.host.coordinators.get(task.coordinatorTaskId);
    const command = coordinator?.verifyCommand;
    const worktreePath = task.worktreePath;
    if (!command || !worktreePath) return undefined;
    // A Docker child writes its own worktree, `package.json` scripts included, so
    // the check runs in the child's container: on the host it would let the child out.
    const container = coordinator?.dockerContainerName
      ? (getAgentContainerName(task.agentId) ?? null)
      : undefined;
    if (container === null) {
      const reason = `\`${command}\` runs in this task's Docker container, which is not running. Restart the task's agent and land again, or verify and merge it from the desktop.`;
      await this.escalateLanding(task, 'landing_escalated', reason);
      throw new Error(reason);
    }
    // The merge replays the task onto its base, so a pass on the branch alone
    // says nothing about what lands. Verify the rebased branch instead; the
    // merge's own rebase is then a no-op and fast-forwards to the checked HEAD.
    // shortcut: a landing between the last check and the merge goes unverified —
    // pass the checked base into gitMergeTask if that window ever matters.
    const baseBranch = task.baseBranch ?? (await getMainBranch(task.projectRoot));
    for (let attempt = 1; attempt <= LANDING_VERIFY_ATTEMPTS; attempt++) {
      await assertAllowed();
      // A task that merged its base before keeps those merge commits: the base is
      // merged in again rather than rebased onto, which would drop them.
      await this.escalateOnError(task, () =>
        rebaseTask(worktreePath, baseBranch, { mayMerge: true, confirm: assertAllowed }),
      );
      await this.runLandingVerification(task, worktreePath, command, container);
      const settled = await this.escalateOnError(task, () =>
        containsBranch(worktreePath, baseBranch),
      );
      if (settled) return task.verificationRun?.headSha ?? undefined;
    }
    const reason = `${baseBranch} kept moving while \`${command}\` ran; land again once it settles.`;
    await this.escalateLanding(task, 'landing_escalated', reason);
    throw new Error(reason);
  }

  private async escalateOnError<T>(task: CoordinatedTask, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (err) {
      await this.escalateLanding(
        task,
        'landing_escalated',
        err instanceof Error ? err.message : String(err),
      );
      throw err;
    }
  }

  private async runLandingVerification(
    task: CoordinatedTask,
    worktreePath: string,
    command: string,
    container: string | undefined,
  ): Promise<void> {
    const pending = pendingVerificationRun(command);
    this.syncVerificationRun(task, { ...pending, queued: true });
    const run = await verificationRunner
      .start({
        key: task.id,
        taskId: task.id,
        worktreePath,
        command,
        container,
        env: buildVerifyEnv({ taskId: task.id, branchName: task.branchName, worktreePath }),
        onStart: (startedAt) => this.syncVerificationRun(task, { ...pending, startedAt }),
      })
      // A rejected start means the runner could not even spawn. Report it as an
      // error run so it escalates like any failure instead of leaving the task
      // stuck at "running".
      .catch(
        (err: unknown): VerificationRun => ({
          ...pending,
          status: 'error',
          finishedAt: new Date().toISOString(),
          message: err instanceof Error ? err.message : String(err),
        }),
      );
    this.syncVerificationRun(task, run);
    if (run.status === 'passed') return;
    const reason = describeVerificationFailure(run);
    await this.escalateLanding(task, 'landing_escalated', reason);
    throw new Error(reason);
  }

  private syncVerificationRun(task: CoordinatedTask, run: VerificationRun): void {
    task.verificationRun = run;
    this.host.notifyRenderer(IPC.MCP_TaskStateSync, { taskId: task.id, verificationRun: run });
  }

  private async prepareCleanSelfLandingWorktree(
    task: CoordinatedTask,
    assertAllowed: () => Promise<void>,
  ): Promise<void> {
    const actualBranch = await currentBranch(task.worktreePath);
    if (actualBranch === null) {
      throw new Error(
        `The worktree for '${task.branchName}' has a detached HEAD. Check out '${task.branchName}' before landing.`,
      );
    }
    if (actualBranch !== task.branchName) {
      throw new Error(
        `Branch mismatch: the worktree is on '${actualBranch}' but the task expects '${task.branchName}'.`,
      );
    }

    const preambleFiles = await detectPreambleFiles(task.worktreePath);
    const dirtyPathsBeforeStrip = await statusPaths(task.worktreePath);
    const dirtyPreamblePaths = dirtyPathsBeforeStrip.filter(
      (pathName) => preambleFiles.has(pathName) && PREAMBLE_ARTIFACT_PATHS.has(pathName),
    );
    const dirtyPreambleUserPaths: string[] = [];
    for (const pathName of dirtyPreamblePaths) {
      const normalizedDiff = await buildNormalizedPreambleFileDiff(
        pathName,
        task.worktreePath,
        'HEAD',
      );
      if (normalizedDiff.trim()) dirtyPreambleUserPaths.push(pathName);
    }
    if (dirtyPreambleUserPaths.length > 0) {
      throw new Error(
        `Task worktree has uncommitted changes in preamble files: ${dirtyPreambleUserPaths.join(', ')}. Commit or discard them before calling land_self.`,
      );
    }

    await stripPreambleFromBranch(task);

    const dirtyPaths = await statusPaths(task.worktreePath);
    const nonPreamblePaths = dirtyPaths.filter(
      (pathName) => !preambleFiles.has(pathName) || !PREAMBLE_ARTIFACT_PATHS.has(pathName),
    );
    if (nonPreamblePaths.length > 0) {
      throw new Error(
        `Task worktree has uncommitted changes: ${nonPreamblePaths.join(', ')}. Commit or discard them before calling land_self.`,
      );
    }
    const nested = await nestedWorkNote(task.worktreePath);
    if (nested)
      throw new Error(`The task cannot land yet, as that deletes its worktree. ${nested}`);

    if (dirtyPaths.length > 0) {
      // nonPreamblePaths check above guarantees every path here is a preamble artifact.
      const unexpectedPaths = dirtyPaths.filter(
        (p) => !preambleFiles.has(p) || !PREAMBLE_ARTIFACT_PATHS.has(p),
      );
      if (unexpectedPaths.length > 0) {
        throw new Error(
          `Unexpected non-preamble paths staged before cleanup commit: ${unexpectedPaths.join(', ')}`,
        );
      }
      const env = await taskCommitTimeEnv(task.worktreePath, 'HEAD', task.baseBranch);
      await assertAllowed();
      await stageAll(task.worktreePath, dirtyPaths);
      try {
        await assertAllowed();
        await runGit(['commit', '-m', 'Remove Parallel Code sub-task preamble'], {
          cwd: task.worktreePath,
          env,
        });
      } catch {
        /* no staged preamble cleanup */
      }
    }

    const remainingDirtyPaths = await statusPaths(task.worktreePath);
    if (remainingDirtyPaths.length > 0) {
      throw new Error(
        `Task worktree is still dirty after injected artifacts were handled: ${remainingDirtyPaths.join(', ')}`,
      );
    }
  }

  /**
   * The coordinator worktree holds the target branch only for children based on
   * it; every other target merges in the project root, like a normal Finish.
   */
  private integrationWorktree(task: CoordinatedTask): string | undefined {
    const parent = this.host.coordinators.get(task.coordinatorTaskId);
    return parent?.worktreePath && parent.branchName === task.baseBranch
      ? parent.worktreePath
      : undefined;
  }

  private async runGitMerge(
    task: CoordinatedTask,
    opts: { squash?: boolean; message?: string; cleanup?: boolean },
    /** The commit that passed the check; without a check, whatever is on the branch lands. */
    checkedHead: string | undefined,
    assertAllowed: () => Promise<void>,
  ): Promise<ChildMerge> {
    const approved = checkedHead === undefined ? undefined : { head: checkedHead };
    const runMerge = async () => {
      await assertAllowed();
      return gitMergeTask(
        task.projectRoot,
        task.branchName,
        opts.squash ?? false,
        opts.message ?? null,
        opts.cleanup ?? false,
        task.baseBranch,
        task.worktreePath,
        this.integrationWorktree(task),
        undefined,
        { nestedChanges: true },
        { approved, confirm: assertAllowed },
      );
    };
    let result: Awaited<ReturnType<typeof runMerge>>;
    try {
      result = await runMerge();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('Another git process') || msg.includes('index.lock')) {
        await new Promise((r) => setTimeout(r, GIT_LOCK_RETRY_DELAY_MS));
        result = await runMerge();
      } else {
        throw err;
      }
    }

    return {
      mainBranch: result.main_branch,
      linesAdded: result.lines_added,
      linesRemoved: result.lines_removed,
      mergedHead: result.merged_head,
      warning: result.warning,
      kept: result.kept,
    };
  }

  /** The merge has landed, but the child holds more: it stays open, so that the rest can land too. */
  private async escalateUnmergedWork(
    task: CoordinatedTask,
    merge: ChildMerge,
    kept: string[],
  ): Promise<Error> {
    const landed = `Merged into ${merge.mainBranch}.`;
    const reason = [landed, merge.warning, 'The task stays open.', ...kept]
      .filter(Boolean)
      .join(' ');
    await this.escalateLanding(task, 'landing_escalated', reason);
    // Git is not run in what a Docker agent could have made, so that may never be settled here.
    // Nor may the agent delete a repository to get there.
    const next = kept.every(isAboutNestedWork)
      ? 'If you committed in them, push that and call land_self again. Otherwise end your turn ' +
        'and leave them as they are: the merge is done, and the user decides about the rest.'
      : 'Commit what belongs to the task, push what you committed in other repositories, delete ' +
        'other files of the task itself (those that a check creates belong in .gitignore), and ' +
        'call land_self again. If none of it is yours, end your turn: the merge is done, and the ' +
        'user decides about the rest.';
    return new Error(`${reason} ${next}`);
  }

  private async resolveLandedCommit(task: CoordinatedTask, targetBranch: string): Promise<string> {
    const integrationWorktree = this.integrationWorktree(task);
    const attempts: Array<{ cwd: string; rev: string }> = [];
    if (integrationWorktree) {
      attempts.push({ cwd: integrationWorktree, rev: 'HEAD' });
    }
    attempts.push({ cwd: task.projectRoot, rev: targetBranch });

    let lastError: unknown;
    for (const attempt of attempts) {
      try {
        const result = await exec('git', ['rev-parse', attempt.rev], { cwd: attempt.cwd });
        return execStdout(result).trim();
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  async landSelfUnchecked(
    taskId: string,
    input: LandSelfInput,
    epoch: number,
  ): Promise<ApiLandSelfResult> {
    try {
      return await this.landSelf(taskId, input, epoch);
    } catch (err) {
      if (!(err instanceof MergedByUserError)) throw err;
      throw new Error(`${err.message} ${AFTER_USER_MERGE}`);
    }
  }

  private async landSelf(
    taskId: string,
    input: LandSelfInput,
    epoch: number,
  ): Promise<ApiLandSelfResult> {
    const task = this.host.tasks.get(taskId);
    if (!task) throw new Error(`Task not found: ${taskId}`);

    if (task.integrationPolicy === 'review')
      throw new Error('This result requires user review and approval before integration.');
    await this.refuseMergedByUser(task);
    const assertAllowed = () => this.assertAllowed(task, epoch);

    if (!this.host.coordinators.has(task.coordinatorTaskId)) {
      const reason = `Cannot self-land orphaned task: coordinator ${task.coordinatorTaskId} is not registered`;
      await this.escalateLanding(task, 'landing_escalated', reason);
      throw new Error(reason);
    }

    if (!isPassedVerification(input.verification)) {
      const reason = verificationFailureReason(input.verification);
      await this.escalateLanding(task, 'landing_escalated', reason);
      throw new Error(reason);
    }

    // Only persist verification/summary after all validation passes so rejected
    // calls don't leave bogus data visible in the renderer.
    task.verification = input.verification;
    task.landingSummary = input.summary;

    try {
      await this.prepareCleanSelfLandingWorktree(task, assertAllowed);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      await this.escalateLanding(task, 'landing_escalated', reason);
      throw err;
    }
    const checkedHead = await this.verifyBeforeLanding(task, assertAllowed);

    let mergeResult: ChildMerge;
    try {
      mergeResult = await this.runGitMerge(task, { cleanup: true }, checkedHead, assertAllowed);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      const state =
        reason.toLowerCase().includes('conflict') ||
        reason.includes('Merge failed') ||
        isAboutIgnoredFiles(reason)
          ? 'landing_escalated'
          : 'landing_failed';
      await this.escalateLanding(task, state, reason);
      throw err;
    }
    // Before anything is stopped: the child's agent can still commit the rest.
    if (mergeResult.kept)
      throw await this.escalateUnmergedWork(task, mergeResult, mergeResult.kept);

    let landedCommit: string;
    try {
      landedCommit = await this.resolveLandedCommit(task, mergeResult.mainBranch);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      const metadata = {
        taskId: task.id,
        taskName: task.name,
        coordinatorTaskId: task.coordinatorTaskId,
        targetBranch: mergeResult.mainBranch,
        landedCommit: UNRESOLVED_LANDED_COMMIT,
        landedAt: new Date().toISOString(),
        landedOrder: this.nextLandedOrder(task.coordinatorTaskId),
        summary: input.summary,
        verification: input.verification,
      };
      task.landedMetadata = metadata;
      task.landingState = 'landed_cleanup_failed';
      task.landingReason = withWarning(
        `Self-landing merged but landed commit could not be resolved: ${reason}`,
        mergeResult,
      );
      this.syncLandingState(task);
      throw new Error(task.landingReason);
    }

    const metadata = {
      taskId: task.id,
      taskName: task.name,
      coordinatorTaskId: task.coordinatorTaskId,
      targetBranch: mergeResult.mainBranch,
      landedCommit,
      landedAt: new Date().toISOString(),
      landedOrder: this.nextLandedOrder(task.coordinatorTaskId),
      summary: input.summary,
      verification: input.verification,
    };
    task.landedMetadata = metadata;
    task.landingState = 'reviewed';
    task.landingReason = undefined;

    try {
      await this.host.cleanupLandedTaskResources(task, mergeResult);
    } catch (err) {
      if (err instanceof UnmergedWorkError)
        throw await this.escalateUnmergedWork(task, mergeResult, err.kept);
      const reason = withWarning(err instanceof Error ? err.message : String(err), mergeResult);
      task.landingState = 'landed_cleanup_failed';
      task.landingReason = reason;
      this.syncLandingState(task);
      throw new Error(`Self-landing merged but cleanup failed: ${reason}`);
    }

    return {
      mainBranch: mergeResult.mainBranch,
      linesAdded: mergeResult.linesAdded,
      linesRemoved: mergeResult.linesRemoved,
      landingState: 'reviewed',
      landedMetadata: metadata,
    };
  }

  markTaskReviewed(taskId: string): void {
    const task = this.host.tasks.get(taskId);
    if (!task || task.landingState !== 'landed_pending_review') return;
    task.landingState = 'reviewed';
    task.landingReason = undefined;
    this.syncLandingState(task);
  }

  async mergeTaskUnchecked(
    taskId: string,
    opts:
      | { squash?: boolean; message?: string; cleanup?: boolean; skipVerification?: boolean }
      | undefined,
    epoch: number,
  ): Promise<ApiMergeResult> {
    const task = this.host.tasks.get(taskId);
    if (!task) throw new Error(`Task not found: ${taskId}`);
    if (task.integrationPolicy === 'review')
      throw new Error(
        'This result requires explicit user approval through the desktop review action.',
      );
    if (!this.host.coordinators.has(task.coordinatorTaskId))
      throw new Error('The parent is unavailable; integration is disabled.');
    await this.refuseMergedByUser(task);
    this.assertTaskCanBeMerged(task);
    const assertAllowed = () => this.assertAllowed(task, epoch);

    // Strip injected preamble files before staging so they don't land in history,
    // then auto-commit any uncommitted changes in the task worktree before merging.
    if (task.worktreePath) {
      await stripPreambleFromBranch(task);
      const env = await taskCommitTimeEnv(task.worktreePath, 'HEAD', task.baseBranch);
      try {
        await assertAllowed();
        await stageAll(task.worktreePath);
        await assertAllowed();
        await runGit(['commit', '-m', 'WIP: auto-commit before merge'], {
          cwd: task.worktreePath,
          env,
        });
      } catch {
        // Commit failed — check if uncommitted changes still exist
        const { stdout: statusOut } = await exec(
          'git',
          ['--no-optional-locks', 'status', '--porcelain'],
          {
            cwd: task.worktreePath,
          },
        );
        if (statusOut.trim()) {
          throw new Error(
            `Auto-commit failed and the task worktree still has uncommitted changes. ` +
              `Please commit or discard changes in ${task.worktreePath} before merging.`,
          );
        }
        // Nothing to commit — swallow silently
      }
    }
    // skipVerification is the coordinator's way past a failure the task cannot
    // fix, such as a suite that is already red on the base branch.
    const checkedHead = opts?.skipVerification
      ? undefined
      : await this.verifyBeforeLanding(task, assertAllowed);

    const result = await this.runGitMerge(task, opts ?? {}, checkedHead, assertAllowed);

    if (opts?.cleanup) {
      try {
        if (result.kept) throw new UnmergedWorkError(result.kept);
        await this.host.cleanupTask(taskId, result);
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        const kept =
          err instanceof UnmergedWorkError
            ? `Merged into ${result.mainBranch}, but the task was kept. ${reason} Save what is ` +
              'needed elsewhere, then call close_task, which deletes the rest.'
            : `Merged into ${result.mainBranch}, but cleanup failed: ${reason}. Call close_task to retry the cleanup.`;
        throw new Error(withWarning(kept, result));
      }
    }

    return {
      mainBranch: result.mainBranch,
      linesAdded: result.linesAdded,
      linesRemoved: result.linesRemoved,
      ...(result.warning && { warning: result.warning }),
    };
  }

  /** The user merged this child through the desktop Finish dialog; that merge is the review. */
  async recordUserMerge(taskId: string, { head, into }: LandedMerge): Promise<void> {
    const task = this.host.tasks.get(taskId);
    if (!task) return;
    // What they merge into another branch can still land on its own base.
    const base = task.baseBranch ?? (await getMainBranch(task.projectRoot));
    if (into === base) task.mergedByUser = head;
    if (task.landingState === 'reviewed') return;
    task.landingState = 'reviewed';
    task.landingReason = undefined;
    this.syncLandingState(task);
    this.host.notifications.suppressPendingNotificationForTask(task, true);
  }

  private assertTaskCanBeMerged(task: CoordinatedTask): void {
    if (
      task.landingState === 'landed_pending_review' ||
      task.landingState === 'landed_cleanup_failed' ||
      task.landingState === 'reviewed'
    ) {
      throw new Error(`Task ${task.id} has already landed; review or repair cleanup instead.`);
    }

    const hasManualReviewSignal = task.signalDoneAt !== undefined;
    // landing_escalated unlocks merge_task as an escape hatch for the coordinator.
    // This is not an authority leak: sub-task tokens can only reach land_self (via
    // the /api/tasks/:id/land endpoint); merge_task is a coordinator-only MCP tool,
    // so only a coordinator agent can invoke it here.
    const hasLandingEscalation =
      task.landingState === 'landing_escalated' || task.landingState === 'landing_failed';
    if (task.status === 'running' && !hasManualReviewSignal && !hasLandingEscalation) {
      throw new Error(
        `Task ${task.id} is still running. Use send_prompt for follow-up, or wait until the task signals manual review or reaches a terminal state before calling merge_task.`,
      );
    }
    if (task.status === 'creating') {
      throw new Error(`Task ${task.id} is still starting and cannot be merged yet.`);
    }
  }
}
