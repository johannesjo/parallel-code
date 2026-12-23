// What deleting a worktree would lose besides the commits of its own repository: uncommitted
// files, and work in other repositories inside it, such as submodules and clones.

import fs from 'fs';
import path from 'path';
import { unquoteGitPath } from '../shared/git-quoted-path.js';
import { ownDirtyPaths } from '../mcp/coordinator/child-git.js';
import { claudeFolderWork, inClaudeFolder, mainCheckoutOf } from './claude-folder.js';
import { exec } from './git-exec.js';
import { parseWorktreeList } from './git-worktree.js';
import { commonGitDirOf, realOrResolved, sameOrInside } from './sandboxed-worktrees.js';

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
/** For lists of what is in a repository, which can be a big one. */
const LIST_BUFFER = 256 * 1024 * 1024;

const isRepository = (folder: string): boolean => fs.existsSync(path.join(folder, '.git'));

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await exec('git', args, { cwd, maxBuffer: LIST_BUFFER });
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

/** The repositories that `repo` has committed: submodules, and clones added like a file. */
async function committedRepositories(repo: string): Promise<string[]> {
  // Not those `.gitmodules` names: whoever wrote that can name any folder.
  const index = await git(repo, ['ls-files', '--stage', '-z']);
  return index
    .split('\0')
    .filter((entry) => entry.startsWith('160000 '))
    .map((entry) => path.join(repo, entry.slice(entry.indexOf('\t') + 1)));
}

/** The clones in what `repo` ignores, where Git does not look: such folders, or right inside one. */
async function ignoredRepositories(repo: string): Promise<string[]> {
  const options = ['--untracked-files=normal', '--ignored=matching', '--ignore-submodules=all'];
  const status = ['--no-optional-locks', 'status', '--porcelain', '-z', ...options];
  const ignored = (await git(repo, status))
    .split('\0')
    .filter((entry) => entry.startsWith('!! ') && entry.endsWith('/'))
    .map((entry) => path.join(repo, entry.slice('!! '.length)))
    .filter((folder) => path.basename(folder) !== 'node_modules');
  const lookInto = async (folder: string) => {
    if (isRepository(folder)) return [folder];
    const entries = await fs.promises.readdir(folder, { withFileTypes: true }).catch(() => []);
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(folder, entry.name))
      .filter(isRepository);
  };
  return (await Promise.all(ignored.map(lookInto))).flat();
}

/** All worktrees of `repo`, such as those Claude Code makes for its sub agents. */
async function worktreesOf(repo: string): Promise<string[]> {
  const list = await git(repo, ['worktree', 'list', '--porcelain']);
  return parseWorktreeList(list).map((entry) => entry.path);
}

/** Whether the main checkout has the same repository in the same place, with all these commits. */
async function inMainCheckout(folder: string, worktreePath: string): Promise<boolean> {
  const checkout = mainCheckoutOf(worktreePath);
  const copy = checkout && path.join(checkout, path.relative(worktreePath, folder));
  if (!copy || !isRepository(copy)) return false;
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
    const goes = [worktreePath, worktreeGitDirs].some((dir) => sameOrInside(commonDir, dir));
    /** One of these commits that was not fetched from anywhere, if there is any. */
    const only = (...revisions: string[]) =>
      git(folder, ['rev-list', '-n1', '--ignore-missing', ...revisions, '--remotes', 'FETCH_HEAD']);
    const lost =
      // A clone made to use a tag has its commit on no branch.
      (await only('HEAD', '--not', '--branches', '--tags')) ||
      // Beside a branch a tag proves nothing: it may be new, too. A repository that stays keeps both.
      (goes && (await only('--branches', 'refs/stash', '--not')));
    return !!lost && !(await inMainCheckout(folder, worktreePath));
  } catch {
    // Unknown is not empty. Git is not even asked where a Docker agent could have made this one.
    return true;
  }
}

/**
 * `worktreeWork` for one repository of those in `worktreePath`, or for the worktree itself. Both
 * are named as the file system does.
 */
async function workIn(repo: string, worktreePath: string): Promise<WorktreeWork> {
  // Without its `.git` Git would answer for the repository around the folder.
  if (!isRepository(repo)) throw new Error(`${repo} is no longer a Git worktree`);
  const [changed, ...found] = await Promise.all([
    uncommittedFiles(repo),
    committedRepositories(repo),
    ignoredRepositories(repo),
    worktreesOf(repo),
  ]);
  // Git lists an untracked repository as one folder, whatever is in it.
  const isNested = (file: string) => file.endsWith('/') && isRepository(path.join(repo, file));
  const untracked = changed.filter(isNested).map((file) => path.join(repo, file));
  const folders = [...untracked, ...found.flat()].filter(isRepository).map(realOrResolved);
  // A link can lead anywhere, also back to `repo`, and only the link goes.
  const nested = [...new Set(folders)].filter(
    (folder) => folder !== repo && sameOrInside(folder, repo),
  );
  const holding: string[] = [];
  for (let i = 0; i < nested.length; i += BATCH) {
    const batch = nested.slice(i, i + BATCH);
    const answers = await Promise.all(batch.map((folder) => mayHoldWork(folder, worktreePath)));
    holding.push(...batch.filter((_, index) => answers[index]));
  }
  const repos = holding.map((folder) => path.relative(repo, folder).split(path.sep).join('/'));
  // What changed inside a submodule cannot be committed out here.
  return { files: changed.filter((file) => !isNested(file) && !repos.includes(file)), repos };
}

/**
 * What the worktree holds that is committed nowhere else. Throws when Git cannot read it: that
 * is not the same as finding nothing. Commits of its own repository are for the caller to judge.
 */
export function worktreeWork(worktreePath: string): Promise<WorktreeWork> {
  const worktree = realOrResolved(worktreePath);
  return workIn(worktree, worktree);
}
