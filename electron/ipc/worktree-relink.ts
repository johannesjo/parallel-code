// Finds a project's task worktrees again after the user pointed the project at another folder.

import fs from 'fs';
import path from 'path';
import { errMessage, warn as logWarn } from '../log.js';
import { exec } from './git-exec.js';
import { worktreePathFor } from './git-worktree.js';
import {
  WORKTREES_FOLDER,
  commonGitDirOf,
  forgetSandboxedWorktree,
  markSandboxedWorktree,
  realOrResolved,
} from './sandboxed-worktrees.js';
import { gitDirOf, listedFolder } from './worktree-lock.js';

export interface TaskWorktree {
  /** Where the task's worktree was when the project was last linked. */
  path: string;
  /** A Docker agent could write it, so host git must be guarded there. */
  docker: boolean;
}

/** Whether the worktree names a git dir that is gone, as it does once its repository moved. */
function isDisconnected(folder: string): boolean {
  const target = gitDirOf(folder);
  return target !== null && !fs.existsSync(target);
}

/**
 * The git dir that is used in the folder git lists for the worktree of `gitDir`: `gitDir`
 * itself in a repository that is still in its place, another one if this is a copy of such
 * a repository, and null if nothing is there, as after a move.
 */
function gitDirInUse(gitDir: string): string | null {
  const listed = listedFolder(gitDir);
  const target = listed && gitDirOf(listed);
  return target && fs.existsSync(target) ? realOrResolved(target) : null;
}

/**
 * The places that `git worktree repair` can connect to the repository at `commonDir` without
 * taking a worktree that works away from its owner. It rewrites the `.git` file of every
 * worktree listed there, not only of those it is given, so none in a copy of a repository
 * that still exists. It also picks the git dir by name alone, so not one that is in use.
 */
function repairable(commonDir: string, places: string[]): string[] {
  const registered = path.join(commonDir, 'worktrees');
  if (!fs.existsSync(registered)) return [];
  const used = new Set<string>();
  for (const name of fs.readdirSync(registered)) {
    const inUse = gitDirInUse(path.join(registered, name));
    if (inUse === null) continue;
    if (inUse !== path.join(registered, name)) return [];
    used.add(name);
  }
  return places.filter((place) => {
    const name = path.basename(gitDirOf(place) ?? '');
    return isDisconnected(place) && !used.has(name);
  });
}

/** The project folder a worktree was in, and the rest of its path after `.worktrees`. */
function splitPlace(worktreePath: string): { root: string; rest: string } | null {
  const parts = worktreePath.split(/[\\/]/);
  const at = parts.lastIndexOf(WORKTREES_FOLDER);
  if (at === -1 || at === parts.length - 1) return null;
  const root = worktreePath.slice(0, parts.slice(0, at).join('/').length);
  return { root, rest: parts.slice(at + 1).join('/') };
}

/**
 * Where a worktree is now: its old place if it is still there, else the same place under
 * the new root. The part after `.worktrees` is enough for that, so a project linked to a
 * wrong folder first can still be corrected.
 */
function currentPlace(projectRoot: string, oldPath: string): string | null {
  if (gitDirOf(oldPath)) return oldPath;
  const old = splitPlace(oldPath);
  if (!old) return null;
  const moved = worktreePathFor(projectRoot, old.rest);
  return gitDirOf(moved) ? moved : null;
}

/** Whether `git worktree repair` got through all of `places`. */
async function repair(projectRoot: string, places: string[]): Promise<boolean> {
  try {
    await exec('git', ['worktree', 'repair', ...places], { cwd: projectRoot });
    return true;
  } catch (err) {
    logWarn('git', 'could not reconnect every worktree of a moved project', {
      projectRoot,
      places,
      err: errMessage(err),
    });
    return false;
  }
}

/**
 * Git stops at the first worktree whose `.git` file it cannot write, and may skip the rest, so
 * they get another try one by one. Not at once: git also writes into whatever is in the old
 * places of those it was not given.
 */
async function reconnect(projectRoot: string, commonDir: string, places: string[]): Promise<void> {
  if (await repair(projectRoot, places)) return;
  if (places.length > 1) for (const place of places) await repair(projectRoot, [place]);
  for (const place of places) finishRepair(commonDir, place);
}

/**
 * Writes the `.git` file of a worktree that git lists in `place` but did not get to. Git writes
 * these files last, and for every worktree of the repository whichever it is given, so it stops
 * at the same one each time. Since 2.48 it writes that of a given worktree first, but only if the
 * worktree moved. (Git before 2.31 does not list one that moved with its repository in the new
 * place, so there it stays disconnected.)
 */
function finishRepair(commonDir: string, place: string): void {
  const gitFile = path.join(place, '.git');
  try {
    const target = gitDirOf(place);
    if (target === null || fs.existsSync(target)) return;
    const gitDir = path.join(commonDir, 'worktrees', path.basename(target));
    const listed = listedFolder(gitDir);
    if (listed === null || realOrResolved(listed) !== realOrResolved(place)) return;
    // A link could lead out of the worktree. Windows has no flag that refuses one at open.
    if (!fs.lstatSync(gitFile).isFile()) return;
    overwrite(gitFile, `gitdir: ${gitDir.split(path.sep).join('/')}\n`);
  } catch (err) {
    logWarn('git', 'could not write the .git file of a moved worktree', {
      place,
      err: errMessage(err),
    });
  }
}

/** Not with `writeFileSync`: on Windows it cannot replace a hidden file, as git makes `.git`. */
function overwrite(file: string, text: string): void {
  const fd = fs.openSync(file, fs.constants.O_RDWR | fs.constants.O_NOFOLLOW);
  try {
    fs.ftruncateSync(fd, fs.writeSync(fd, text));
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Points a worktree's links to shared files, such as `.env`, at the project's new folder.
 * `createWorktree` links them by their full path, so they still name the folder the project
 * was in. Links to anything else, and ones the new folder has no file for, stay as they are.
 */
function repointSharedLinks(oldPath: string, place: string, projectRoot: string): void {
  const oldRoot = splitPlace(oldPath)?.root;
  if (!oldRoot) return;
  try {
    for (const entry of fs.readdirSync(place, { withFileTypes: true })) {
      const link = path.join(place, entry.name);
      if (!entry.isSymbolicLink()) continue;
      if (fs.readlinkSync(link) !== path.join(oldRoot, entry.name)) continue;
      const shared = path.join(projectRoot, entry.name);
      if (!fs.existsSync(shared)) continue;
      fs.unlinkSync(link);
      fs.symlinkSync(shared, link);
    }
  } catch (err) {
    logWarn('git', 'could not renew the shared links of a moved worktree', {
      place,
      err: errMessage(err),
    });
  }
}

/** One whose git dirs cannot be read belongs to no repository, and does not hold up the others. */
function belongsTo(commonDir: string, place: string): boolean {
  try {
    return commonGitDirOf(place) === commonDir;
  } catch (err) {
    logWarn('git', 'could not tell whose worktree this is', { place, err: errMessage(err) });
    return false;
  }
}

/**
 * Where each task worktree is after its project was linked to `projectRoot`, in the order
 * given; null for one that is not a worktree of the repository there. A worktree that lost
 * its repository because that moved is connected again. One whose old repository still
 * exists is left alone: it belongs to that one.
 */
export async function relocateWorktrees(
  projectRoot: string,
  worktrees: TaskWorktree[],
): Promise<(string | null)[]> {
  const commonDir = commonGitDirOf(projectRoot);
  const places = worktrees.map(({ path: oldPath }) => currentPlace(projectRoot, oldPath));
  const lost = repairable(
    commonDir,
    places.filter((place) => place !== null),
  );
  if (lost.length > 0) await reconnect(projectRoot, commonDir, lost);
  return places.map((place, i) => {
    if (place === null || !belongsTo(commonDir, place)) return null;
    const { path: oldPath, docker } = worktrees[i];
    if (place !== oldPath) repointSharedLinks(oldPath, place, projectRoot);
    if (docker && (place !== oldPath || lost.includes(place))) {
      // The mark holds the git dirs the folder had, which moved.
      forgetSandboxedWorktree(place);
      markSandboxedWorktree(place);
    }
    return place;
  });
}
