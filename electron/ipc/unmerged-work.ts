// What a task's worktree and branch hold that is in no merge, so that deleting
// them after one never takes work with it.

import fs from 'fs';
import path from 'path';
import { fileList } from '../shared/file-list.js';
import { unquoteGitPath } from '../shared/git-quoted-path.js';
import { ownDirtyPaths } from '../mcp/coordinator/child-git.js';
import { claudeFolderWork, inClaudeFolder } from './claude-folder.js';
import { exec, gitErrorText } from './git-exec.js';
import { isAncestor } from './sandboxed-git-ops.js';

/** `git status` options that show every change, also what the repository's settings hide. */
const EVERY_CHANGE = ['--untracked-files=normal', '--ignore-submodules=none'];

interface MergedTask {
  projectRoot: string;
  branchName: string;
  worktreePath: string;
  /** The task's commit the merge took in; it holds whatever the branch had before it. */
  mergedHead: string;
}

/**
 * The worktree's uncommitted files, apart from what the app itself writes there.
 * Throws when Git cannot read the worktree: that is not the same as finding
 * nothing.
 */
export async function uncommittedWork(worktreePath: string): Promise<string[]> {
  // Without its `.git` file Git would answer for the repository around the folder.
  if (!fs.existsSync(path.join(worktreePath, '.git')))
    throw new Error(`${worktreePath} is no longer a Git worktree`);
  const files = (await ownDirtyPaths(worktreePath, EVERY_CHANGE)).map(unquoteGitPath);
  if (!files.some(inClaudeFolder)) return files;
  // Git lists a new folder as one entry, but not everything in this one is work.
  return [
    ...files.filter((file) => !inClaudeFolder(file)),
    ...(await claudeFolderWork(worktreePath)),
  ];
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
async function orUnreadable(check: () => Promise<string | undefined>): Promise<string | undefined> {
  try {
    return await check();
  } catch (err) {
    return (
      'The task stays open: its worktree could not be checked for work that is not in the merge ' +
      `(${gitErrorText(err)}).`
    );
  }
}

async function commitsLeft(task: MergedTask): Promise<string | undefined> {
  const heads = [await commitOf(`refs/heads/${task.branchName}`, task.projectRoot)];
  // A detached HEAD's commits are on no branch at all.
  if (fs.existsSync(task.worktreePath)) heads.push(await commitOf('HEAD', task.worktreePath));
  for (const head of heads) {
    if (head && !(await isAncestor(task.projectRoot, head, task.mergedHead)))
      return (
        'The task stays open: its branch has commits that are not in the merge. ' +
        'Finish it again to merge them, or close it to discard them.'
      );
  }
  return undefined;
}

/** `unmergedWork` for commits alone, once uncommitted files no longer count. */
export function unmergedCommits(task: MergedTask): Promise<string | undefined> {
  return orUnreadable(() => commitsLeft(task));
}

/**
 * Why a merged task has to stay: what deleting its worktree and branch would
 * lose, worded for the user. Undefined when the merge has everything.
 */
export function unmergedWork(task: MergedTask): Promise<string | undefined> {
  return orUnreadable(async () => {
    // Files before commits: work committed in between then still shows up as one of the two.
    const files = fs.existsSync(task.worktreePath) ? await uncommittedWork(task.worktreePath) : [];
    if (files.length)
      return (
        `The task stays open: its worktree has uncommitted changes that are not in the merge ` +
        `(${fileList(files)}). Commit them and finish it again, or close it to discard them.`
      );
    return commitsLeft(task);
  });
}
