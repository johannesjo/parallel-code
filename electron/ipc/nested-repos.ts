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
import { exec, MAX_BUFFER } from './git-exec.js';
import { sandboxedWorktreeOf } from './sandboxed-worktrees.js';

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
export async function findNestedWork(worktreePath: string): Promise<NestedWork[]> {
  const list = (args: string[], maxBuffer = MAX_BUFFER) =>
    exec('git', ['ls-files', '-z', ...args], { cwd: worktreePath, maxBuffer });
  const [topLevel, untracked, index] = await Promise.all([
    // An ignored folder is in neither list below.
    fs.promises.readdir(worktreePath),
    list(['--others', '--exclude-standard']),
    // Names every file of the project, which has no limit.
    list(['--stage'], Infinity),
  ]);
  const names = (out: string, entry: RegExp) =>
    Array.from(out.matchAll(entry), (match) => match[1]);
  const tracked = names(index.stdout, /(?:^|\0)160000 [^\t]*\t([^\0]+)/g);
  // Git lists files, and an untracked repository as its folder.
  const folders = new Set([...topLevel, ...names(untracked.stdout, /([^\0]+)\/\0/g), ...tracked]);
  const stat = (at: string) => fs.promises.lstat(at).catch(() => undefined);
  const found: NestedWork[] = [];
  for (const repo of [...folders].sort()) {
    const at = path.join(worktreePath, repo);
    const gitDir = await stat(path.join(at, '.git'));
    // A linked one lives elsewhere and stays.
    if (!gitDir || !(await stat(at))?.isDirectory()) continue;
    // A file leads to a git dir elsewhere: a submodule's, whose changes git lists as the
    // worktree's own, or one that keeps the commits of this checkout.
    const holdsCommits = gitDir.isDirectory();
    if (!holdsCommits && tracked.includes(repo)) continue;
    const work = await readNestedWork(at, holdsCommits);
    if (!work || work.commits > 0 || work.files.length > 0) found.push({ path: repo, work });
  }
  return found;
}

async function readNestedWork(
  repoPath: string,
  holdsCommits: boolean,
): Promise<NestedWork['work']> {
  // A Docker agent could have made it, git dir and all, so git must not run there.
  if (sandboxedWorktreeOf(repoPath)) return null;
  // A tag, such as the one a shallow clone was made of, is known elsewhere.
  const unpushed = ['--exclude=refs/stash', '--all', '--not', '--remotes', '--tags'];
  try {
    const [commits, files] = await Promise.all([
      holdsCommits
        ? exec('git', ['rev-list', '--count', ...unpushed], { cwd: repoPath })
        : { stdout: '0' },
      getUncommittedChangedFiles(repoPath),
    ]);
    return { commits: Number(commits.stdout), files };
  } catch (err) {
    console.warn(`Failed to read what the repository ${repoPath} holds:`, err);
    return null;
  }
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
