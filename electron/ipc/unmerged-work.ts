// What a task's worktree and branch hold that is in no merge, so that deleting
// them after one never takes work with it.

import fs from 'fs';
import { filesWithOnlyPreamble } from '../mcp/preamble.js';
import {
  describeNestedWork,
  summarizeUncommitted,
  uncommittedLabel,
} from '../shared/uncommitted-work.js';
import { isClaudeLeftover } from './claude-folder.js';
import { exec, gitErrorText } from './git-exec.js';
import { findNestedWork, isNestedRepoRoot, listUncommitted } from './nested-work.js';
import { isAncestor } from './sandboxed-git-ops.js';
import type { ChangedFile, NestedWork, ShownWork } from './shared-types.js';

/** What may go with a merged task's worktree although it is not in the merge. */
export interface MayGo {
  /** What the user was told about when they chose to remove it. */
  shown?: ShownWork;
  /** Uncommitted changes in repositories inside it: a build can patch a dependency it cloned. */
  nestedChanges?: boolean;
}

interface MergedTask extends MayGo {
  projectRoot: string;
  branchName: string;
  worktreePath: string;
  /** The task's commit the merge took in; it holds whatever the branch had before it. */
  mergedHead: string;
}

/** `ref`'s commit, or undefined where it does not exist. */
async function commitOf(ref: string, cwd: string): Promise<string | undefined> {
  try {
    const { stdout } = await exec('git', ['rev-parse', '--verify', '--quiet', ref], { cwd });
    return stdout.trim();
  } catch (err) {
    // Exit 1 is git's "no such ref"; anything else is a real failure.
    if ((err as { code?: unknown }).code === 1) return undefined;
    throw err;
  }
}

/** Runs a check whose failure proves nothing, so that the task stays then too. */
async function orUnchecked(check: () => Promise<string[]>): Promise<string[]> {
  try {
    return await check();
  } catch (err) {
    return [`Could not check the worktree for work that would be lost (${gitErrorText(err)}).`];
  }
}

async function commitsLeft(task: MergedTask): Promise<string[]> {
  const isLeft = async (ref: string, cwd: string) => {
    const commit = await commitOf(ref, cwd);
    return !!commit && !(await isAncestor(task.projectRoot, commit, task.mergedHead));
  };
  if (await isLeft(`refs/heads/${task.branchName}`, task.projectRoot))
    return ['The branch has commits that are not in the merge.'];
  // Those of a detached HEAD are on no branch at all.
  if (fs.existsSync(task.worktreePath) && (await isLeft('HEAD', task.worktreePath)))
    return ["The worktree is not on the task's branch and has commits that are not in the merge."];
  return [];
}

/**
 * The uncommitted files in a worktree that are somebody's work. Not what the app itself writes
 * there, nor a repository linked into it, which stays. Throws when git cannot read the worktree:
 * that is not the same as finding none.
 */
export async function uncommittedWork(
  worktreePath: string,
): Promise<Pick<ChangedFile, 'path' | 'status'>[]> {
  const files = await listUncommitted(worktreePath);
  const rules = await filesWithOnlyPreamble(worktreePath);
  const work: typeof files = [];
  for (const file of files) {
    const linked = file.status === '?' && isNestedRepoRoot(worktreePath, file.path);
    if (!rules.has(file.path) && !linked && !(await isClaudeLeftover(file, worktreePath)))
      work.push(file);
  }
  return work;
}

function nestedWorkLeft(found: NestedWork[], { shown, nestedChanges }: MayGo): string[] {
  const left = nestedChanges
    ? found.filter(({ work }) => !work || work.commits + work.stashes > 0)
    : found;
  return describeNestedWork(left).filter((what) => !shown?.repositories.includes(what));
}

/** `unmergedWork` for commits alone, once uncommitted files no longer count. */
export function unmergedCommits(task: MergedTask): Promise<string[]> {
  return orUnchecked(() => commitsLeft(task));
}

/**
 * Why a merged task has to stay, a sentence each: what deleting its worktree and branch would
 * lose beyond what may go. Empty when nothing would.
 */
export function unmergedWork(task: MergedTask): Promise<string[]> {
  return orUnchecked(async () => {
    const left: string[] = [];
    if (fs.existsSync(task.worktreePath)) {
      // Before the commits: work committed in between then still shows up as one of the two.
      const [files, nested] = await Promise.all([
        uncommittedWork(task.worktreePath),
        findNestedWork(task.worktreePath),
      ]);
      if (files.some(({ path }) => !task.shown?.files.includes(path)))
        left.push(`The worktree has ${uncommittedLabel(summarizeUncommitted(files))}.`);
      left.push(...nestedWorkLeft(nested, task));
    }
    return [...left, ...(await commitsLeft(task))];
  });
}
