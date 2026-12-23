// What deleting a worktree would lose besides the commits of its own repository: uncommitted
// files, and work in other repositories inside it, such as submodules and clones.

import fs from 'fs';
import path from 'path';
import { unquoteGitPath } from '../shared/git-quoted-path.js';
import { ownDirtyPaths } from '../mcp/coordinator/child-git.js';
import { claudeFolderWork, inClaudeFolder } from './claude-folder.js';
import { exec } from './git-exec.js';
import { safeRealpath } from './git-worktree.js';
import { commonGitDirOf, sameOrInside } from './sandboxed-worktrees.js';

export interface WorktreeWork {
  /** The uncommitted files, apart from what the app itself writes there. */
  files: string[];
  /** Folders of repositories inside the worktree that may hold work which is nowhere else. */
  repos: string[];
}

/** `git status` options that show every change, also what the repository's settings hide. */
const EVERY_CHANGE = ['--untracked-files=normal', '--ignore-submodules=none'];
/** Repositories asked at the same time, each with a few Git commands. */
const BATCH = 8;

const isRepository = (folder: string): boolean => fs.existsSync(path.join(folder, '.git'));

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await exec('git', args, { cwd });
  return stdout.trim();
}

async function uncommittedFiles(worktreePath: string): Promise<string[]> {
  const files = (await ownDirtyPaths(worktreePath, EVERY_CHANGE)).map(unquoteGitPath);
  if (!files.some(inClaudeFolder)) return files;
  // Git lists a new folder as one entry, but not everything in this one is work.
  return [
    ...files.filter((file) => !inClaudeFolder(file)),
    ...(await claudeFolderWork(worktreePath)),
  ];
}

/** The repositories right inside `parent`. A linked one is none: only the link goes. */
async function repositoriesIn(parent: string): Promise<string[]> {
  const entries = await fs.promises.readdir(parent, { withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(parent, entry.name))
    .filter(isRepository);
}

/** The submodules checked out in `repo`. */
async function submodulesOf(repo: string): Promise<string[]> {
  // An agent's sandbox can leave a device under this name, which holds nothing.
  const stat = await fs.promises.lstat(path.join(repo, '.gitmodules')).catch(() => undefined);
  if (!stat?.isFile()) return [];
  const query = ['--file', '.gitmodules', '-z', '--get-regexp', '^submodule\\..*\\.path$'];
  const paths = await git(repo, ['config', ...query]).catch((err: unknown) => {
    // Exit 1 is git's "no such setting"; anything else is a real failure.
    if ((err as { code?: unknown }).code === 1) return '';
    throw err;
  });
  return paths
    .split('\0')
    .filter(Boolean)
    .map((setting) => path.join(repo, setting.slice(setting.indexOf('\n') + 1)))
    .filter(isRepository);
}

/** Whether the main checkout has the same repository in the same place, with all these commits. */
async function inMainCheckout(folder: string, worktreePath: string): Promise<boolean> {
  const commonDir = commonGitDirOf(worktreePath);
  const copy = path.join(path.dirname(commonDir), path.relative(worktreePath, folder));
  if (path.basename(commonDir) !== '.git' || !isRepository(copy)) return false;
  const tips = ['--no-walk', '--ignore-missing', 'HEAD', '--branches', 'refs/stash'];
  const commits = (await git(folder, ['rev-list', ...tips])).split('\n');
  // Fails where the copy does not even know one of them.
  return !(await git(copy, ['rev-list', '-n1', ...commits, '--not', '--all']));
}

/** Whether deleting the worktree may lose something that the repository in `folder` holds. */
async function mayHoldWork(folder: string, worktreePath: string): Promise<boolean> {
  try {
    const { files, repos } = await workIn(folder, worktreePath);
    if (files.length || repos.length) return true;
    // Git keeps the submodules of a worktree in that worktree's part of the main Git folder.
    const commonDir = commonGitDirOf(folder);
    const worktreeGitDirs = path.join(commonGitDirOf(worktreePath), 'worktrees');
    const goes =
      sameOrInside(commonDir, safeRealpath(worktreePath)) ||
      sameOrInside(commonDir, worktreeGitDirs);
    // The worktree of a repository that stays only loses commits which are on no branch.
    const own = goes ? ['--branches', 'refs/stash', '--not'] : ['--not', '--branches'];
    const elsewhere = ['--remotes', '--tags', 'FETCH_HEAD'];
    const query = ['rev-list', '-n1', '--ignore-missing', 'HEAD', ...own, ...elsewhere];
    return !!(await git(folder, query)) && !(await inMainCheckout(folder, worktreePath));
  } catch {
    // Unknown is not empty. Git is not even asked where a Docker agent could have made this one.
    return true;
  }
}

/** `worktreeWork` for one repository of those in `worktreePath`, or for the worktree itself. */
async function workIn(repo: string, worktreePath: string): Promise<WorktreeWork> {
  // Without its `.git` Git would answer for the repository around the folder.
  if (!isRepository(repo)) throw new Error(`${repo} is no longer a Git worktree`);
  const [changed, ...found] = await Promise.all([
    uncommittedFiles(repo),
    submodulesOf(repo),
    repositoriesIn(repo),
    // Where Claude Code puts the worktrees of its own sub agents.
    repositoriesIn(path.join(repo, '.claude', 'worktrees')),
  ]);
  // Git lists an untracked repository as one folder, whatever is in it.
  const isNested = (file: string) => file.endsWith('/') && isRepository(path.join(repo, file));
  const untracked = changed.filter(isNested).map((file) => path.resolve(repo, file));
  const nested = [...new Set([...untracked, ...found.flat()])];
  const repos: string[] = [];
  for (let i = 0; i < nested.length; i += BATCH) {
    const batch = nested.slice(i, i + BATCH);
    const holding = await Promise.all(batch.map((folder) => mayHoldWork(folder, worktreePath)));
    repos.push(...batch.filter((_, index) => holding[index]));
  }
  return {
    files: changed.filter((file) => !isNested(file)),
    repos: repos.map((folder) => path.relative(repo, folder).split(path.sep).join('/')),
  };
}

/**
 * What the worktree holds that is committed nowhere else. Throws when Git cannot read it: that
 * is not the same as finding nothing. Commits of its own repository are for the caller to judge.
 */
export function worktreeWork(worktreePath: string): Promise<WorktreeWork> {
  return workIn(worktreePath, worktreePath);
}
