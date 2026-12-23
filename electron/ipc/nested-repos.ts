import fs from 'fs';
import path from 'path';
import {
  getAllFileDiffs,
  getChangedFiles,
  getFileDiff,
  getUncommittedChangedFiles,
  getUncommittedFileDiffs,
} from './git.js';
import type { ChangedFile, FileDiffResult, NestedRepo, NestedWork } from './shared-types.js';
import { exec } from './git-exec.js';
import { realOrResolved, sameOrInside, sandboxedWorktreeOf } from './sandboxed-worktrees.js';

/** Caps the git calls a panel refresh can trigger in a folder full of clones. */
const MAX_NESTED_REPOS = 10;
/** Nested repos rarely appear or switch branch, and panels refresh every few seconds. */
const NESTED_REPO_TTL_MS = 30_000;

const nestedRepoCache = new Map<string, { expiresAt: number; repos: Promise<NestedRepo[]> }>();

/**
 * Git repositories in top-level folders of a task's worktree that the task's
 * own repository does not track (beyond a committed symlink to them) —
 * typically sibling projects symlinked into the worktree so one agent can
 * edit several repos at once. Cached briefly.
 */
export function findNestedRepos(worktreePath: string): Promise<NestedRepo[]> {
  const now = Date.now();
  const cached = nestedRepoCache.get(worktreePath);
  if (cached && cached.expiresAt > now) return cached.repos;
  for (const [key, entry] of nestedRepoCache) {
    if (entry.expiresAt <= now) nestedRepoCache.delete(key);
  }
  const repos = scanNestedRepos(worktreePath);
  nestedRepoCache.set(worktreePath, { expiresAt: now + NESTED_REPO_TTL_MS, repos });
  return repos;
}

async function scanNestedRepos(worktreePath: string): Promise<NestedRepo[]> {
  // A Docker agent could have made any repository in its worktree, git dir and all.
  if (sandboxedWorktreeOf(worktreePath)) return [];
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(worktreePath, { withFileTypes: true });
  } catch (err) {
    console.warn(`Failed to scan ${worktreePath} for nested repositories:`, err);
    return [];
  }
  // Only a filesystem check per entry, so projects without nested repos pay no git calls.
  const names = entries
    .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
    .map((entry) => entry.name)
    .filter((name) => name !== '.git' && fs.existsSync(path.join(worktreePath, name, '.git')))
    .sort()
    .slice(0, MAX_NESTED_REPOS);
  const repos = await Promise.all(names.map((name) => describeNestedRepo(worktreePath, name)));
  return repos.filter((repo): repo is NestedRepo => repo !== null);
}

async function describeNestedRepo(worktreePath: string, name: string): Promise<NestedRepo | null> {
  try {
    // Submodules and other tracked paths already appear in the task's own diff.
    // A committed symlink (mode 120000) tracks only the link, not the repo behind it.
    const { stdout: tracked } = await exec('git', ['ls-files', '--stage', '--', name], {
      cwd: worktreePath,
    });
    const trackedEntries = tracked.split('\n').filter(Boolean);
    if (trackedEntries.some((entry) => !entry.startsWith('120000 '))) return null;
    const { stdout: branch } = await exec('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: path.join(worktreePath, name),
    });
    const linked = (await fs.promises.lstat(path.join(worktreePath, name))).isSymbolicLink();
    return { name, branch: branch.trim(), ...(linked && { linked }) };
  } catch (err) {
    console.warn(`Skipping nested repository '${name}' in ${worktreePath}:`, err);
    return null;
  }
}

/**
 * Repositories inside a worktree with work that goes when the worktree is deleted. Also those the
 * task's branch tracks, as it then holds a link to a commit and nothing more.
 * shortcut: a submodule's commits go with the worktree too, unless pushed, and are not mentioned;
 * upgrade path: compare them with the commit the base pins.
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
    // A submodule, whose changes git lists as those of the repository around it.
    if (!gitDir.isDirectory() && tracked.includes(folder)) continue;
    // A Docker agent could have made it, git dir and all, so git must not run there.
    if (sandboxedWorktreeOf(at)) {
      found.push({ path: folder, work: null });
      continue;
    }
    try {
      const ownGitDir = gitDir.isDirectory() || (await hasGitDirInside(at, worktree));
      const [commits, stashes, files, inside] = await Promise.all([
        countLocalCommits(at, ownGitDir),
        // A checkout shares the stash of its repository, which stays.
        ownGitDir ? countStashes(at) : 0,
        listUncommitted(at),
        findWorkInside(at, worktree),
      ]);
      if (commits > 0 || stashes > 0 || files.length > 0)
        found.push({ path: folder, work: { commits, stashes, files } });
      found.push(...inside.map((nested) => ({ ...nested, path: `${folder}/${nested.path}` })));
    } catch (err) {
      console.warn(`Failed to read what the repository ${at} holds:`, err);
      found.push({ path: folder, work: null });
    }
  }
  return found;
}

/**
 * Whether the branches of a repository whose `.git` leads elsewhere go with the worktree. Those
 * of another repository inside it, which this is a checkout of, are counted there.
 */
async function hasGitDirInside(repoPath: string, worktree: string): Promise<boolean> {
  const named = (await askRepo(repoPath, 'rev-parse', '--git-common-dir')).trim();
  const gitDir = realOrResolved(path.resolve(repoPath, named));
  return path.basename(gitDir) !== '.git' && sameOrInside(gitDir, worktree);
}

/** Every uncommitted file. Unlike a list to look at, this fails when git cannot tell. */
async function listUncommitted(repoPath: string): Promise<Pick<ChangedFile, 'path' | 'status'>[]> {
  const everything = ['--untracked-files=all', '--ignore-submodules=none', '--no-renames'];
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

function isInsideRepo(filePath: string, repo: NestedRepo): boolean {
  return filePath === repo.name || filePath.startsWith(`${repo.name}/`);
}

function prefixChangedFile(file: ChangedFile, repo: NestedRepo): ChangedFile {
  return {
    ...file,
    path: `${repo.name}/${file.path}`,
    ...(file.previous_path ? { previous_path: `${repo.name}/${file.previous_path}` } : {}),
  };
}

/** Runs `read` in every nested repo; a broken nested repo must not hide the task's own changes. */
async function readNestedRepos<T>(
  worktreePath: string,
  read: (repoPath: string, repo: NestedRepo) => Promise<T>,
  fallback: T,
): Promise<{ repos: NestedRepo[]; results: T[] }> {
  const repos = await findNestedRepos(worktreePath);
  const results = await Promise.all(
    repos.map((repo) =>
      read(path.join(worktreePath, repo.name), repo).catch((err: unknown) => {
        console.warn(`Failed to read changes of nested repository '${repo.name}':`, err);
        return fallback;
      }),
    ),
  );
  return { repos, results };
}

async function withNestedChangedFiles(
  worktreePath: string,
  own: Promise<ChangedFile[]>,
  read: (repoPath: string) => Promise<ChangedFile[]>,
): Promise<ChangedFile[]> {
  const [ownFiles, nested] = await Promise.all([
    own,
    readNestedRepos(
      worktreePath,
      (repoPath, repo) =>
        read(repoPath).then((files) => files.map((file) => prefixChangedFile(file, repo))),
      [],
    ),
  ]);
  // An unignored nested folder shows up in the task's own list as one untracked entry.
  const ownOnly = ownFiles.filter(
    (file) => !nested.repos.some((repo) => isInsideRepo(file.path, repo)),
  );
  return [...ownOnly, ...nested.results.flat()];
}

async function withNestedDiffs(
  worktreePath: string,
  own: Promise<string>,
  read: (repoPath: string, pathPrefix: string) => Promise<string>,
): Promise<string> {
  const [ownDiff, nested] = await Promise.all([
    own,
    readNestedRepos(worktreePath, (repoPath, repo) => read(repoPath, `${repo.name}/`), ''),
  ]);
  return [ownDiff, ...nested.results].filter((part) => part.length > 0).join('\n');
}

/**
 * Changed files of the task plus those of its nested repos, each nested path
 * prefixed with its folder. Nested repos compare against their own main branch.
 */
export function getChangedFilesWithNested(
  worktreePath: string,
  baseBranch?: string,
): Promise<ChangedFile[]> {
  return withNestedChangedFiles(
    worktreePath,
    getChangedFiles(worktreePath, baseBranch),
    (repoPath) => getChangedFiles(repoPath),
  );
}

/** Uncommitted changes of the task and its nested repos. */
export function getUncommittedChangedFilesWithNested(worktreePath: string): Promise<ChangedFile[]> {
  return withNestedChangedFiles(
    worktreePath,
    getUncommittedChangedFiles(worktreePath),
    getUncommittedChangedFiles,
  );
}

/** Combined diff of the task and its nested repos, nested paths prefixed with their folder. */
export function getAllFileDiffsWithNested(
  worktreePath: string,
  baseBranch?: string,
): Promise<string> {
  return withNestedDiffs(
    worktreePath,
    getAllFileDiffs(worktreePath, baseBranch),
    (repoPath, prefix) => getAllFileDiffs(repoPath, undefined, prefix),
  );
}

/** Uncommitted diff of the task and its nested repos. */
export function getUncommittedFileDiffsWithNested(worktreePath: string): Promise<string> {
  return withNestedDiffs(
    worktreePath,
    getUncommittedFileDiffs(worktreePath),
    getUncommittedFileDiffs,
  );
}

/** File diff that routes a nested-repo path to the repo that owns it. */
export async function getFileDiffWithNested(
  worktreePath: string,
  filePath: string,
  baseBranch?: string,
): Promise<FileDiffResult> {
  const repos = await findNestedRepos(worktreePath);
  const repo = repos.find((candidate) => filePath.startsWith(`${candidate.name}/`));
  if (!repo) return getFileDiff(worktreePath, filePath, baseBranch);
  return getFileDiff(path.join(worktreePath, repo.name), filePath.slice(repo.name.length + 1));
}
