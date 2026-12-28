import { randomUUID } from 'crypto';
import fs from 'fs';
import { createWorktree, removeWorktree, worktreeCleanupWarning, worktreePathFor } from './git.js';
import { requireRemovable } from './worktree-owner.js';
import { withRepoLock } from './repo-lock.js';
import { killAgent, notifyAgentListChanged, stopAgents } from './pty.js';
import { stopPlanWatcher } from './plans.js';
import { recordWorktreeIntent } from './worktree-intents.js';
import { localBranchExists, remoteBranchExists, resolvePrCheckout } from '../github/pr-checkout.js';
import {
  buildWorktreeScriptEnv,
  describeWorktreeScriptFailure,
  runWorktreeScript,
  waitForWorktreeScripts,
} from './worktree-scripts.js';
import type { CreatePrTaskResult, DeleteTaskResult } from './shared-types.js';
import { type MayGo, unmergedCommits, unmergedWork } from './unmerged-work.js';
import { renderBranchName } from '../shared/branch-name.js';

// Patterns without {id} repeat, e.g. two same-named tasks on one day.
const MAX_BRANCH_NUMBER = 100;

/** The project's branch setting rendered for a new task, numbered when already taken. */
async function newTaskBranchName(
  projectRoot: string,
  pattern: string,
  task: { name: string; id: string },
): Promise<string> {
  const base = renderBranchName(pattern, {
    name: task.name,
    id: task.id.slice(0, 6),
    date: new Date(),
  });
  for (let n = 1; n <= MAX_BRANCH_NUMBER; n++) {
    const candidate = n === 1 ? base : `${base}-${n}`;
    // A closed task's branch may live on only on the remote; reusing its name
    // would make the new task push onto it.
    const taken =
      (await localBranchExists(projectRoot, candidate)) ||
      fs.existsSync(worktreePathFor(projectRoot, candidate)) ||
      (await remoteBranchExists(projectRoot, candidate));
    if (!taken) return candidate;
  }
  throw new Error(`Branch "${base}" and its numbered variants up to -${MAX_BRANCH_NUMBER} exist`);
}

export async function createTask(
  name: string,
  projectRoot: string,
  symlinkDirs: string[],
  branchPrefix: string,
  baseBranch?: string,
  snapshotCommit?: string,
  copyDirs: string[] = [],
): Promise<{ id: string; branch_name: string; worktree_path: string }> {
  const id = randomUUID();
  const branchName = await newTaskBranchName(projectRoot, branchPrefix, { name, id });
  // Before provisioning, so a crash before the task is saved leaves a trace.
  recordWorktreeIntent({
    worktreePath: worktreePathFor(projectRoot, branchName),
    branchName,
    projectRoot,
  });
  const worktree = await createWorktree(
    projectRoot,
    branchName,
    symlinkDirs,
    snapshotCommit ?? baseBranch,
    false,
    copyDirs,
  );
  return {
    id,
    branch_name: worktree.branch,
    worktree_path: worktree.path,
  };
}

/** Creates a task worktree on an open pull request's head commit. */
export async function createPrTask(
  projectRoot: string,
  prNumber: number,
  symlinkDirs: string[],
  branchPrefix: string,
  copyDirs: string[] = [],
): Promise<CreatePrTaskResult> {
  const pr = await resolvePrCheckout(projectRoot, prNumber);
  const id = randomUUID();
  // Same-repo PRs reuse the PR branch so a push updates the PR. Otherwise the
  // task gets its own name, and pushing creates a separate branch on origin:
  // fork PRs (pushing to them needs the fork as a remote), PRs fetched from a
  // remote other than origin (a push would land in origin, not the PR's repo),
  // PR branches that already exist locally (they may hold unpushed work), and
  // names we reject.
  const head = pr.isCrossRepository || pr.remote !== 'origin' ? null : pr.headRefName;
  const reuseHead = head !== null && !(await localBranchExists(projectRoot, head));
  const branchName = reuseHead
    ? head
    : await newTaskBranchName(projectRoot, branchPrefix, { name: `pr-${prNumber}`, id });
  recordWorktreeIntent({
    worktreePath: worktreePathFor(projectRoot, branchName),
    branchName,
    projectRoot,
  });
  const worktree = await createWorktree(
    projectRoot,
    branchName,
    symlinkDirs,
    pr.headSha,
    false,
    copyDirs,
  );
  return {
    id,
    branch_name: worktree.branch,
    worktree_path: worktree.path,
    pr_url: pr.url,
    // Diffs and merges compare against a local branch; empty lets the caller
    // fall back to its own base when the PR base isn't checked out locally.
    base_branch: (await localBranchExists(projectRoot, pr.baseRefName)) ? pr.baseRefName : '',
  };
}

interface DeleteTaskOpts extends MayGo {
  taskId?: string;
  agentIds: string[];
  branchName: string;
  deleteBranch: boolean;
  projectRoot: string;
  /** Real worktree location; the folder keeps its original branch-derived
   *  name even after the task adopts a branch the agent switched to. */
  worktreePath?: string;
  /** The project's teardown script, run in the worktree before it is removed. */
  teardownScript?: string;
  /** The project's environment variables, for the teardown script. */
  teardownEnv?: Record<string, string>;
  /**
   * The commit a merge took from the branch. Deletes only what that merge has or
   * what may go: with more in the worktree or on the branch, both stay (`kept`).
   */
  mergedHead?: string;
}

export async function deleteTask(opts: DeleteTaskOpts): Promise<DeleteTaskResult> {
  const worktreePath = opts.worktreePath ?? worktreePathFor(opts.projectRoot, opts.branchName);
  // Before the teardown script, which may delete files there too.
  await requireRemovable(opts.projectRoot, worktreePath, opts.deleteBranch);
  if (opts.mergedHead) return deleteMergedTask(opts, worktreePath, opts.mergedHead);
  if (opts.taskId) stopPlanWatcher(opts.taskId);
  for (const agentId of opts.agentIds) {
    try {
      killAgent(agentId);
    } catch {
      /* already dead */
    }
  }
  const teardownWarning = await runTeardown(opts, worktreePath);
  await removeWorktree(opts.projectRoot, opts.branchName, opts.deleteBranch, opts.worktreePath);
  notifyAgentListChanged();
  return teardownWarning ? { teardownWarning } : {};
}

/**
 * Runs the project's teardown script, if any, and waits for every other script
 * in the worktree. Called after the agents are gone and before removal. A
 * failing teardown is reported, not fatal: blocking the close on it would trap
 * the task behind a script the user may not control.
 */
async function runTeardown(
  opts: DeleteTaskOpts,
  worktreePath: string,
): Promise<string | undefined> {
  let teardownWarning: string | undefined;
  if (opts.teardownScript) {
    const result = await runWorktreeScript({
      worktreePath,
      projectRoot: opts.projectRoot,
      script: opts.teardownScript,
      taskId: opts.taskId,
      env: {
        ...opts.teardownEnv,
        ...buildWorktreeScriptEnv({
          projectRoot: opts.projectRoot,
          worktreePath,
          branchName: opts.branchName,
        }),
      },
    });
    teardownWarning = describeWorktreeScriptFailure('Teardown', result);
  }
  // A suspend or resume script may still run there, with or without a teardown.
  await waitForWorktreeScripts(worktreePath);
  return teardownWarning;
}

/**
 * `deleteTask` after a merge, which nobody was asked to lose work for. The
 * agents may have worked on since the merge, so they have to be gone before
 * the worktree can be judged.
 */
async function deleteMergedTask(
  opts: DeleteTaskOpts,
  worktreePath: string,
  mergedHead: string,
): Promise<DeleteTaskResult> {
  const { taskId, projectRoot, branchName, deleteBranch, teardownScript } = opts;
  const { shown, nestedChanges } = opts;
  const task = { projectRoot, branchName, worktreePath, mergedHead, shown, nestedChanges };
  await stopAgents(opts.agentIds);
  // Judged before the teardown script: what that leaves behind is nobody's work.
  const kept = teardownScript ? await unmergedWork(task) : [];
  if (kept.length > 0) return { kept };
  const teardownWarning = await runTeardown(opts, worktreePath);
  const remove = async (): Promise<DeleteTaskResult> => {
    const left = await (teardownScript ? unmergedCommits(task) : unmergedWork(task));
    if (left.length > 0) return { kept: left, ...(teardownWarning && { teardownWarning }) };
    if (taskId) stopPlanWatcher(taskId);
    // The merge has landed, so a failed removal is a warning.
    const removalWarning = await removeWorktree(
      projectRoot,
      branchName,
      deleteBranch,
      opts.worktreePath,
    ).then(
      () => undefined,
      (err: unknown) => worktreeCleanupWarning(worktreePath, branchName, err),
    );
    notifyAgentListChanged();
    return {
      ...(teardownWarning && { teardownWarning }),
      ...(removalWarning && { removalWarning }),
    };
  };
  return withRepoLock(projectRoot, remove, worktreePath);
}
