// Which repository a task's worktree belongs to. A project can be linked to another folder while
// its tasks stay in the old one, so a task's worktree need not be one of its project's repository.

import fs from 'fs';
import path from 'path';
import { commonGitDirOf } from './sandboxed-worktrees.js';
import { commonDirAt, requireUnlocked } from './worktree-lock.js';

/**
 * Refuses to delete a worktree that is locked, or that belongs to another repository than the one
 * at `repoRoot`: its files may be nowhere else, and a branch of the same name here is not its own.
 */
export async function requireRemovable(
  repoRoot: string,
  worktreePath: string,
  deleteBranch: boolean,
): Promise<void> {
  await requireUnlocked(repoRoot, worktreePath);
  if (!fs.existsSync(repoRoot) || !(deleteBranch || fs.existsSync(worktreePath))) return;
  const owner = repositoryOf(worktreePath);
  if (owner === null || owner === (await commonDirAt(repoRoot))) return;
  const other = path.basename(owner) === '.git' ? path.dirname(owner) : owner;
  throw new Error(
    `The task's worktree belongs to another repository (${other}) than its project ` +
      `(${repoRoot}), so nothing was deleted. To take the task out of the app and leave ` +
      `${worktreePath} and its branch as they are, close it and choose “Remove from app”.`,
  );
}

/**
 * The common git dir of the repository a worktree belongs to, or null if nothing says so. A
 * worktree whose `.git` file is broken or leads nowhere belongs to the checkout it lies in, as
 * the app makes its worktrees inside the project.
 */
function repositoryOf(worktreePath: string): string | null {
  return usableCommonDir(worktreePath) ?? usableCommonDir(path.dirname(worktreePath));
}

function usableCommonDir(folder: string): string | null {
  try {
    const commonDir = commonGitDirOf(folder);
    // What a `.git` file names may be gone, as after its repository moved.
    return fs.existsSync(path.join(commonDir, 'objects')) ? commonDir : null;
  } catch {
    // In no checkout, or its `.git` cannot be read: neither names a repository.
    return null;
  }
}
