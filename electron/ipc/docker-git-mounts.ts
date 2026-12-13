import fs from 'fs';
import path from 'path';
import { errMessage, warn as logWarn } from '../log.js';
import {
  WORKTREES_FOLDER,
  commonDirNamed,
  gitFileTarget,
  readsConfigWorktree,
  sandboxedWorktreeOf,
} from './sandboxed-worktrees.js';

export interface DockerGitMounts {
  /** `-v` arguments for `docker run`. */
  args: string[];
  /** The folder to mark sandboxed before the container starts, if any (sandboxed-worktrees.ts). */
  sandboxed: { path: string; checkout: boolean } | null;
}

const readOnly = (p: string): string[] => ['-v', `${p}:${p}:ro`];
const readWrite = (p: string): string[] => ['-v', `${p}:${p}`];

function sameOrInside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/**
 * The git dir and common dir of the linked worktree at `cwd`, or null unless
 * its `.git` file names an admin dir under a repository's `worktrees/` that
 * names this worktree back, outside every worktree a container can write.
 */
function linkedGitDirs(cwd: string, pointer: string): { gitDir: string; commonDir: string } | null {
  try {
    const target = gitFileTarget(pointer);
    if (!target) return null;
    const gitDir = fs.realpathSync(target);
    if (path.basename(path.dirname(gitDir)) !== 'worktrees') return null;
    const commonDir = path.dirname(path.dirname(gitDir));
    const named = commonDirNamed(gitDir);
    if (named === null || fs.realpathSync(named) !== commonDir) return null;
    // `git worktree` reads this back with trailing whitespace dropped.
    const back = fs
      .readFileSync(path.join(gitDir, 'gitdir'), 'utf8')
      .replace(/[ \t\n\v\f\r]+$/, '');
    const realCwd = fs.realpathSync(cwd);
    if (fs.realpathSync(path.dirname(path.resolve(gitDir, back))) !== realCwd) return null;
    if (sameOrInside(commonDir, realCwd) || sandboxedWorktreeOf(commonDir)) return null;
    if (!fs.statSync(path.join(commonDir, 'objects')).isDirectory()) return null;
    return { gitDir, commonDir };
  } catch {
    return null;
  }
}

/**
 * Whether names in the repository at `commonDir` match whatever their case,
 * as on macOS and Windows disks. There a read-only mount of one file in a
 * writable folder does not hold: the container reaches the file by another
 * spelling. Asked of the repository's config, which no container writes: in
 * a git dir one wrote, a file it removed would read as a disk that minds
 * case. Unsure counts as yes.
 */
function caseInsensitiveAt(commonDir: string): boolean {
  let lower: fs.Stats;
  try {
    lower = fs.statSync(path.join(commonDir, 'config'));
  } catch {
    return true;
  }
  try {
    const upper = fs.statSync(path.join(commonDir, 'CONFIG'));
    return upper.ino === lower.ino && upper.dev === lower.dev;
  } catch (err) {
    return (err as { code?: unknown }).code !== 'ENOENT';
  }
}

/** Mounts that let git in the container commit without changing what host git trusts. */
function worktreeGitDirMounts(cwd: string, pointer: string): string[] {
  const dirs = linkedGitDirs(cwd, pointer);
  if (!dirs) {
    logWarn('docker', 'git dir not mounted: the .git file names no linked worktree', { cwd });
    return [];
  }
  const { gitDir, commonDir } = dirs;
  // Host git reads config.worktree from the git dir the container writes, and
  // could read it just after the container rewrote it under another spelling.
  if (readsConfigWorktree(commonDir) && caseInsensitiveAt(commonDir)) {
    logWarn(
      'docker',
      'git dir not mounted: on this disk the container could rewrite its config.worktree',
      { cwd },
    );
    return [];
  }
  try {
    // Read when extensions.worktreeConfig is on: made, empty, so it can be held read-only.
    fs.writeFileSync(path.join(gitDir, 'config.worktree'), '', { flag: 'a' });
    // A commit's reflog goes here; the container cannot make it in a read-only git dir.
    fs.mkdirSync(path.join(commonDir, 'logs'), { recursive: true });
  } catch (err) {
    logWarn('docker', 'git dir not mounted: could not prepare it', { cwd, err: errMessage(err) });
    return [];
  }
  const writable = ['objects', 'refs', 'logs', 'lfs']
    .map((name) => path.join(commonDir, name))
    .filter((dir) => fs.existsSync(dir));
  // Each of these redirects git: to another common dir, another worktree, more config.
  const pinned = ['commondir', 'gitdir', 'config.worktree'].map((name) => path.join(gitDir, name));
  return [
    ...readOnly(commonDir),
    ...writable.flatMap(readWrite),
    ...readWrite(gitDir),
    ...pinned.flatMap(readOnly),
  ];
}

/**
 * Whether `entry` is a `.git` git could use: any gitfile, or a directory with
 * a HEAD. A HEAD-less directory (e.g. only `info/exclude`, left by a tool) is
 * skipped as git skips it; anything less clear counts, so doubt mounts more
 * read-only rather than less.
 */
function usableGitEntry(entry: string): boolean {
  try {
    if (!fs.statSync(entry).isDirectory()) return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'ENOENT';
  }
  try {
    // lstat: git takes a symlinked HEAD to an unborn branch, which dangles.
    fs.lstatSync(path.join(entry, 'HEAD'));
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}

/** Whether `dir` lies in a git checkout without being its top. */
function belowCheckoutTop(dir: string): boolean {
  for (let up = path.dirname(dir); up !== dir; dir = up, up = path.dirname(up)) {
    if (usableGitEntry(path.join(up, '.git'))) return true;
  }
  return false;
}

/**
 * Mounts for a checkout a task works in directly: its `.git`, if there, and the
 * worktrees the app makes for other tasks under it, which host git trusts as
 * much as their own tasks do. The worktrees folder is made now, so one made
 * while the container runs is covered too.
 */
function checkoutMounts(cwd: string, gitHere: boolean): string[] {
  const args = gitHere ? readOnly(path.join(cwd, '.git')) : [];
  const worktrees = path.join(cwd, WORKTREES_FOLDER);
  try {
    fs.mkdirSync(worktrees, { recursive: true });
    args.push(...readOnly(worktrees));
  } catch (err) {
    logWarn('docker', 'task worktrees not mounted read-only', { cwd, err: errMessage(err) });
  }
  return args;
}

/**
 * Git mounts for a container whose working directory, `cwd`, it mounts
 * read-write.
 *
 * Host git trusts a checkout's `.git` and the git dir it leads to, so the
 * container must not change either: a rewritten pointer or a config line it
 * plants would run a program on the host at the app's next `git status`.
 *
 * - A worktree task's worktree has a `.git` file, mounted read-only. With
 *   `withGitDir` (coordinators and their sub-tasks, whose agents commit), git
 *   works inside: the repository's git dir is mounted read-only with what a
 *   commit writes read-write (objects, refs, reflogs and the worktree's own
 *   admin dir), and sibling worktrees are visible read-only.
 * - A direct task's checkout keeps its `.git` and the other tasks' worktrees
 *   in it read-only; git inside can read but not commit.
 *
 * Either is returned for marking: the agent still writes the files host git
 * reads from the folder itself.
 */
export function dockerGitMounts(cwd: string, withGitDir: boolean): DockerGitMounts {
  const pointer = path.join(cwd, '.git');
  let stat: fs.Stats | null = null;
  try {
    stat = fs.lstatSync(pointer);
  } catch {
    // Not the top of a checkout: perhaps a folder inside one, or no git at all.
  }
  const checkout = { path: cwd, checkout: true };
  if (!stat) {
    if (!belowCheckoutTop(cwd)) return { args: [], sandboxed: null };
    return { args: checkoutMounts(cwd, false), sandboxed: checkout };
  }
  if (stat.isDirectory()) return { args: checkoutMounts(cwd, true), sandboxed: checkout };
  if (!stat.isFile()) {
    logWarn('docker', '.git is neither a file nor a directory; git dir not mounted', { cwd });
    return { args: [], sandboxed: { path: cwd, checkout: false } };
  }
  // A linked worktree used as a project, with task worktrees of its own.
  if (fs.existsSync(path.join(cwd, WORKTREES_FOLDER))) {
    return { args: checkoutMounts(cwd, true), sandboxed: checkout };
  }
  const args = readOnly(pointer);
  if (withGitDir) {
    args.push(...readOnly(path.dirname(cwd)), ...worktreeGitDirMounts(cwd, pointer));
  }
  return { args, sandboxed: { path: cwd, checkout: false } };
}
