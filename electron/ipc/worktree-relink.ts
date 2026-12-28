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
  gitFileTarget,
  markSandboxedWorktree,
} from './sandboxed-worktrees.js';

export interface TaskWorktree {
  /** Where the task's worktree was when the project was last linked. */
  path: string;
  /** A Docker agent could write it, so host git must be guarded there. */
  docker: boolean;
}

function gitFileOf(folder: string): string {
  return path.join(folder, '.git');
}

/** Git marks a linked worktree with a `.git` file; a main checkout has a folder there. */
function isWorktree(folder: string): boolean {
  return fs.statSync(gitFileOf(folder), { throwIfNoEntry: false })?.isFile() === true;
}

/** Whether the worktree names a git dir that is gone, as it does once its repository moved. */
function isDisconnected(folder: string): boolean {
  const target = gitFileTarget(gitFileOf(folder));
  return target !== null && !fs.existsSync(target);
}

/**
 * Where a worktree is now: its old place if it is still there, else the same place under
 * the new root. The part after `.worktrees` is enough for that, so a project linked to a
 * wrong folder first can still be corrected.
 */
function currentPlace(projectRoot: string, oldPath: string): string | null {
  if (isWorktree(oldPath)) return oldPath;
  const parts = oldPath.split(/[\\/]/);
  const at = parts.lastIndexOf(WORKTREES_FOLDER);
  if (at === -1 || at === parts.length - 1) return null;
  const moved = worktreePathFor(projectRoot, parts.slice(at + 1).join('/'));
  return isWorktree(moved) ? moved : null;
}

/** Git fails when it could not repair one of them, after repairing the others. */
async function reconnect(projectRoot: string, places: string[]): Promise<void> {
  try {
    await exec('git', ['worktree', 'repair', ...places], { cwd: projectRoot });
  } catch (err) {
    logWarn('git', 'could not reconnect every worktree of a moved project', {
      projectRoot,
      err: errMessage(err),
    });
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
  const disconnected = places.filter((p): p is string => p !== null && isDisconnected(p));
  if (disconnected.length > 0) await reconnect(projectRoot, disconnected);
  return places.map((place, i) => {
    if (place === null || commonGitDirOf(place) !== commonDir) return null;
    const { path: oldPath, docker } = worktrees[i];
    if (docker && (place !== oldPath || disconnected.includes(place))) {
      // The mark holds the git dirs the folder had, which moved.
      forgetSandboxedWorktree(place);
      markSandboxedWorktree(place);
    }
    return place;
  });
}
