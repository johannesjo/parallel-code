// `git worktree lock`, with which someone protects a worktree from being deleted.

import fs from 'fs';
import path from 'path';
import { exec, gitErrorText } from './git-exec.js';
import { gitFileTarget, realOrResolved, sameOrInside } from './sandboxed-worktrees.js';

interface WorktreeLock {
  /** Where the locked worktree is inside the one asked about; empty for that one itself. */
  inside: string;
  /** The folder `git worktree unlock` knows it by. */
  listed: string;
  /** Empty if none was given. */
  reason: string;
}

/** Claude Code locks the worktrees of its sub agents, and leaves the locks when it is killed. */
const AGENT_WORKTREE = /(^|[\\/])\.claude[\\/]worktrees[\\/][^\\/]+$/;

/**
 * Refuses to delete a worktree that someone protects with `git worktree lock`, or that holds
 * another one which is. Git itself would refuse only the former, and nothing else that deletes a
 * folder does.
 */
export async function requireUnlocked(repoRoot: string, worktreePath: string): Promise<void> {
  if (!fs.existsSync(repoRoot) || !fs.existsSync(worktreePath)) return;
  const lock = await findLock(repoRoot, worktreePath).catch((err: unknown) => {
    throw new Error(
      `The worktree ${worktreePath} was not deleted, as Git could not say whether it is locked: ` +
        `${gitErrorText(err)}\nFix that in ${repoRoot} and try again. If you cannot, delete the ` +
        "folder yourself, turn off branch deletion in the project's settings and close the task " +
        'in the app.',
    );
  });
  if (!lock) return;
  const { inside, listed } = lock;
  const reason = lock.reason && ` (${lock.reason})`;
  const what = inside
    ? `was not deleted, as the worktree ${inside} inside it is locked${reason}. To delete both`
    : `is locked${reason}, so it was not deleted. To delete it`;
  throw new Error(
    `The worktree ${worktreePath} ${what}, ` +
      `run \`git worktree unlock "${listed}"\` in ${repoRoot} and try again.`,
  );
}

/**
 * Reads what git keeps about each worktree in `worktrees/<name>` of the git dir, as
 * `git worktree list` says nothing about locks before 2.31.
 *
 * This misses an inner worktree that was renamed by hand, and one of another repository in the
 * folder. The Close dialog warns about their work (`findNestedWork`), but a coordinator that closes
 * a sub-task has no dialog. It also misses one whose project was moved if its `.git` file is gone,
 * as nothing in the folder names it then.
 */
async function findLock(repoRoot: string, worktreePath: string): Promise<WorktreeLock | null> {
  const worktrees = path.join(await commonDirAt(repoRoot), 'worktrees');
  if (!fs.existsSync(worktrees)) return null;
  const folder = realOrResolved(worktreePath);

  for (const name of fs.readdirSync(worktrees)) {
    const gitDir = path.join(worktrees, name);
    const reason = readIfThere(path.join(gitDir, 'locked'));
    const listed = listedFolder(gitDir);
    if (reason === null || !listed) continue;
    const inside = placeInside(folder, listed, gitDir);
    if (inside === null || AGENT_WORKTREE.test(inside)) continue;
    return { inside, listed: realOrResolved(listed) === folder ? worktreePath : listed, reason };
  }
  return null;
}

/**
 * Where the worktree of `gitDir` is inside `folder`, empty for `folder` itself, or null if it is
 * not there. Git goes on listing it where it was before its project was moved. It is known then by
 * its `.git` file, which leads nowhere but still ends in the name of its git dir.
 */
function placeInside(folder: string, listed: string, gitDir: string): string | null {
  const at = realOrResolved(listed);
  if (sameOrInside(at, folder)) return fs.existsSync(at) ? path.relative(folder, at) : null;
  const linked = gitDirOf(listed);
  if (linked && realOrResolved(linked) === realOrResolved(gitDir)) return null;
  const parts = listed.split(path.sep);
  const ends = parts.map((_, i) => parts.slice(i + 1).join(path.sep));
  const isThere = (end: string) =>
    path.basename(gitDirOf(path.join(folder, end)) ?? '') === path.basename(gitDir);
  return ends.find(isThere) ?? null;
}

/** The real path of the common git dir of the repository at `repoRoot`. */
export async function commonDirAt(repoRoot: string): Promise<string> {
  const { stdout } = await exec('git', ['rev-parse', '--git-common-dir'], { cwd: repoRoot });
  // Git answers relative to where the folder really is, so not to a link to it.
  return realOrResolved(path.resolve(realOrResolved(repoRoot), stdout.trim()));
}

/** What the `.git` file of a worktree names, or null if there is none. */
export function gitDirOf(worktreePath: string): string | null {
  const gitFile = path.join(worktreePath, '.git');
  if (!fs.statSync(gitFile, { throwIfNoEntry: false })?.isFile()) return null;
  return gitFileTarget(gitFile);
}

/** Where git last knew a worktree to be, or null if it does not count `gitDir` as one. */
export function listedFolder(gitDir: string): string | null {
  const gitFile = readIfThere(path.join(gitDir, 'gitdir'));
  return gitFile && path.dirname(path.resolve(gitDir, gitFile));
}

function readIfThere(file: string): string | null {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : null;
}
