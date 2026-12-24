// Work in repositories inside a worktree, such as submodules and clones, which goes with it.

import fs from 'fs';
import path from 'path';
import { mainCheckoutOf } from './claude-folder.js';
import { exec } from './git-exec.js';
import {
  commonGitDirOf,
  realOrResolved,
  sameOrInside,
  sandboxedWorktreeOf,
} from './sandboxed-worktrees.js';
import type { NestedWork, UncommittedFile } from './shared-types.js';

/**
 * Repositories inside a worktree with work that goes when the worktree is deleted. Also those the
 * task's branch tracks, as it then holds a link to a commit and nothing more.
 */
export function findNestedWork(worktreePath: string): Promise<NestedWork[]> {
  return findWorkInside(worktreePath, realOrResolved(worktreePath));
}

/** Asks git about the repository in a folder. By itself git would answer for the one around it
 *  where it cannot read that. */
async function askRepo(repoPath: string, ...args: string[]): Promise<string> {
  const env = { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(repoPath) };
  // Lists of files have no limit.
  const { stdout } = await exec('git', args, { cwd: repoPath, env, maxBuffer: Infinity });
  return stdout;
}

/** `findNestedWork` for what is inside one repository of the worktree, or in the worktree itself. */
async function findWorkInside(repoPath: string, worktree: string): Promise<NestedWork[]> {
  const list = async (kind: '--others' | '--stage') =>
    (await askRepo(repoPath, 'ls-files', '-z', kind)).split('\0');
  const [topLevel, untracked, index] = await Promise.all([
    // Git lists a repository it cannot read by its files.
    fs.promises.readdir(repoPath),
    // Ignored ones too, as they go as well. Others are listed as their folder.
    list('--others'),
    list('--stage'),
  ]);
  const tracked = index
    .filter((entry) => entry.startsWith('160000 '))
    .map((entry) => entry.slice(entry.indexOf('\t') + 1));
  const folders = new Set([
    ...topLevel,
    ...untracked.filter((entry) => entry.endsWith('/')).map((entry) => entry.slice(0, -1)),
    ...tracked,
  ]);
  const stat = (at: string) => fs.promises.lstat(at).catch(() => undefined);
  const found: NestedWork[] = [];
  for (const folder of [...folders].sort()) {
    const at = path.join(repoPath, folder);
    const gitDir = await stat(path.join(at, '.git'));
    // A linked one lives elsewhere and stays.
    if (!gitDir || !(await stat(at))?.isDirectory()) continue;
    const submodule = !gitDir.isDirectory() && tracked.includes(folder);
    const repo = { path: folder, ...(submodule && { submodule }) };
    // A Docker agent could have made it, git dir and all, so git must not run there.
    if (sandboxedWorktreeOf(at)) {
      found.push({ ...repo, work: null });
      continue;
    }
    try {
      const ownGitDir = gitDir.isDirectory() || (await losesGitDir(at, worktree));
      const [localCommits, ownStashes, files, inside] = await Promise.all([
        countLocalCommits(at, ownGitDir),
        // A checkout shares the stash of its repository, which stays.
        ownGitDir ? countStashes(at) : 0,
        listUncommitted(at),
        findWorkInside(at, worktree),
      ]);
      const elsewhere = localCommits + ownStashes > 0 && (await inMainCheckout(at, worktree));
      const [commits, stashes] = elsewhere ? [0, 0] : [localCommits, ownStashes];
      if (commits > 0 || stashes > 0 || files.length > 0)
        found.push({ ...repo, work: { commits, stashes, files } });
      found.push(...inside.map((nested) => ({ ...nested, path: `${folder}/${nested.path}` })));
    } catch (err) {
      console.warn(`Failed to read what the repository ${at} holds:`, err);
      found.push({ ...repo, work: null });
    }
  }
  return found;
}

/**
 * Whether the branches of a repository whose `.git` leads elsewhere go with the worktree. Those
 * of another repository inside it, which this is a checkout of, are counted there.
 */
async function losesGitDir(repoPath: string, worktree: string): Promise<boolean> {
  const named = (await askRepo(repoPath, 'rev-parse', '--git-common-dir')).trim();
  const gitDir = realOrResolved(path.resolve(repoPath, named));
  // Git keeps a worktree's submodules in that worktree's part of the main git dir.
  const going = [worktree, path.join(commonGitDirOf(worktree), 'worktrees')];
  return path.basename(gitDir) !== '.git' && going.some((dir) => sameOrInside(gitDir, dir));
}

/**
 * Whether the main checkout has the same repository in the same place, with all these commits:
 * the app copies what the project ignores into a new worktree, clones included.
 */
async function inMainCheckout(repoPath: string, worktree: string): Promise<boolean> {
  const checkout = mainCheckoutOf(worktree);
  const copy = checkout && path.join(checkout, path.relative(worktree, realOrResolved(repoPath)));
  if (!copy || !fs.existsSync(path.join(copy, '.git'))) return false;
  // Tags too, and whatever else a tool keeps commits by.
  const refs = ['--exclude=refs/remotes/*', '--all'];
  const tips = ['--no-walk', '--ignore-missing', 'HEAD', ...refs];
  const commits = (await askRepo(repoPath, 'rev-list', ...tips)).split('\n').filter(Boolean);
  // Fails where the copy does not even know one of them.
  return askRepo(copy, 'rev-list', '-n1', ...commits, '--not', '--all').then(
    (missing) => !missing.trim(),
    () => false,
  );
}

/**
 * A repository of its own in the worktree, or one linked into its top level. It
 * has no place in the task's commit, which would hold a bare link to a commit
 * only that folder has. A link further down is a file like any other.
 */
export function isNestedRepoRoot(worktreePath: string, gitPath: string): boolean {
  const at = path.join(worktreePath, gitPath);
  if (!fs.existsSync(path.join(at, '.git'))) return false;
  return !gitPath.includes('/') || !fs.lstatSync(at).isSymbolicLink();
}

/**
 * Every uncommitted file. Unlike a list to look at, this fails when git cannot tell. A submodule
 * is one where another of its commits is checked out; its own files are listed for itself.
 */
export async function listUncommitted(repoPath: string): Promise<UncommittedFile[]> {
  const everything = ['--untracked-files=all', '--ignore-submodules=dirty', '--no-renames'];
  const status = ['--no-optional-locks', 'status', '--porcelain', '-z', ...everything];
  return (
    (await askRepo(repoPath, ...status))
      .split('\0')
      // A folder is a repository of its own.
      .filter((entry) => entry && !entry.endsWith('/'))
      .map((entry) => ({ path: entry.slice(3), status: entry.slice(0, 2).trim().charAt(0) }))
  );
}

/** Commits no other repository is known to have. */
async function countLocalCommits(repoPath: string, ownGitDir: boolean): Promise<number> {
  const count = async (...revisions: string[]) =>
    Number(await askRepo(repoPath, 'rev-list', '--count', ...revisions, '--'));
  // Names after this are skipped where they are no commit.
  const ifThere = '--ignore-missing';
  const list = async (...args: string[]) =>
    (await askRepo(repoPath, ...args, '--')).split('\n').filter(Boolean);
  // With a HEAD that is on no branch. Of all refs it is what remains, and unlike when it is
  // named, git does not mind that there is none before the first commit.
  const head = ['rev-list', '--single-worktree', '--exclude=refs/*', '--all', '--not'];
  const making = '--grep-reflog=^(commit|cherry-pick|revert|am|rebase)';
  const onNoBranch = async () => {
    const commits = await list(...head, '--branches', '--remotes');
    if (commits.length === 0) return 0;
    const [unnamed, made] = await Promise.all([
      // A tag can be all that says where a commit came from. A build tool that needs one commit
      // of a dependency fetches just that, which only FETCH_HEAD then says.
      list(...head, '--branches', '--remotes', '--tags', ifThere, 'FETCH_HEAD'),
      // Either can name one that was made here, too.
      list('log', '--walk-reflogs', '--extended-regexp', making, '--format=%H', 'HEAD'),
    ]);
    const local = new Set([...unnamed, ...made]);
    return commits.filter((commit) => local.has(commit)).length;
  };
  if (!ownGitDir) return onNoBranch();

  // Those of this repository, as settings for all of them can name some too.
  const pattern = String.raw`^remote\..*\.(url|fetch)$`;
  const remotes = await askRepo(repoPath, 'config', '--local', '--get-regexp', pattern).catch(
    // Git's answer when there is none.
    () => '',
  );
  if (!remotes) return count('--exclude=refs/stash', '--all');
  // The tag a clone was made of, where it has nothing else from its remote. Any other tag could
  // be one that was made here, as a release is, also where all tags are fetched.
  const clonedTags = Array.from(remotes.matchAll(/\+(refs\/tags\/[^:\s*]+):/g), ([, tag]) => tag);
  const [onBranches, loose] = await Promise.all([
    count('--branches', '--not', '--remotes', ifThere, ...clonedTags),
    onNoBranch(),
  ]);
  return onBranches + loose;
}

async function countStashes(repoPath: string): Promise<number> {
  const stashes = await askRepo(repoPath, 'stash', 'list', '--format=%H');
  return stashes.split('\n').filter(Boolean).length;
}
