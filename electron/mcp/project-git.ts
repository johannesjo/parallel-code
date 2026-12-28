// What git says about a project's repository and its worktrees, for checking that a task is in it.

import { realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { exec } from '../ipc/git-exec.js';

export const PROJECT_GIT_TTL = 30_000;

export interface ProjectGit {
  commonDir: string;
  /** `git worktree list --porcelain -z` output. */
  worktrees: string;
}

export async function git(cwd: string, ...args: string[]): Promise<string> {
  return (await exec('git', args, { cwd, maxBuffer: 4 * 1024 * 1024 })).stdout.trim();
}

export async function readProjectGit(projectRoot: string): Promise<ProjectGit> {
  const [common, worktrees] = await Promise.all([
    git(projectRoot, 'rev-parse', '--git-common-dir'),
    git(projectRoot, 'worktree', 'list', '--porcelain', '-z'),
  ]);
  return { commonDir: await realpath(resolve(projectRoot, common)), worktrees };
}

/**
 * Whether `git worktree list --porcelain -z` output names `realPath`. Git prints
 * each path as recorded, which need not be canonical (forward slashes on
 * Windows, a symlinked parent), so listed paths are compared by real path.
 */
export async function listsWorktree(listing: string, realPath: string): Promise<boolean> {
  const listed = listing
    .split('\0')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length));
  if (listed.includes(realPath)) return true;
  const real = await Promise.all(listed.map((path) => realpath(path).catch(() => null)));
  return real.includes(realPath);
}
