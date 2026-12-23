import { randomUUID } from 'crypto';
import fs from 'fs';
import { createWorktree, removeWorktree, worktreePathFor } from './git.js';
import { killAgent, notifyAgentListChanged } from './pty.js';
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

interface DeleteTaskOpts {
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
}

export async function deleteTask(opts: DeleteTaskOpts): Promise<DeleteTaskResult> {
  if (opts.taskId) stopPlanWatcher(opts.taskId);
  for (const agentId of opts.agentIds) {
    try {
      killAgent(agentId);
    } catch {
      /* already dead */
    }
  }
  // After the agents are gone (nothing writes into the worktree any more) and
  // before removal. A failing teardown is reported, not fatal: blocking the
  // close on it would trap the task behind a script the user may not control.
  let teardownWarning: string | undefined;
  const worktreePath = opts.worktreePath ?? worktreePathFor(opts.projectRoot, opts.branchName);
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
  await removeWorktree(opts.projectRoot, opts.branchName, opts.deleteBranch, opts.worktreePath);
  notifyAgentListChanged();
  return teardownWarning ? { teardownWarning } : {};
}
