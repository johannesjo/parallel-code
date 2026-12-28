// Which repository a task's worktree belongs to. A project can be linked to another folder while
// its tasks stay in the old one, so a task's worktree need not be one of its project's repository.

import fs from 'fs';
import path from 'path';
import { getCurrentBranchName } from './git-diff-base.js';
import { WORKTREES_FOLDER, commonGitDirOf, realOrResolved } from './sandboxed-worktrees.js';
import { commonDirAt, listedFolder, requireUnlocked } from './worktree-lock.js';

/**
 * Refuses to delete a worktree that is locked, or that does not count as one of the repository at
 * `repoRoot`: its files may be nowhere else, and a branch of the same name here is not its own.
 * A loose folder may go, but the caller has to keep the branch then (`isLooseFolder`).
 */
export async function requireRemovable(
  repoRoot: string,
  worktreePath: string,
  deleteBranch: boolean,
): Promise<void> {
  await requireUnlocked(repoRoot, worktreePath);
  if (!fs.existsSync(repoRoot) || !(deleteBranch || fs.existsSync(worktreePath))) return;
  const foreign = await whyForeign(repoRoot, worktreePath);
  if (foreign === null || isLooseFolder(repoRoot, worktreePath)) return;
  throw new Error(
    `${foreign}, so nothing was deleted. To take the task out of the app and ` +
      `leave ${worktreePath} and its branch as they are, close it and choose “Remove from app”.`,
  );
}

const folderBack = (to: 'merge' | 'push') =>
  `To ${to} the task, change the project's folder back in the project settings first.`;

/**
 * Refuses a merge at `repoRoot` that would not bring in the task's work: the worktree belongs to
 * another repository, whose branch of that name is another one, or it is not on the task's
 * branch. AI agents sometimes check out a different branch (or detach HEAD), and merging the
 * original branch would silently discard their work.
 */
export async function requireTaskBranch(
  repoRoot: string,
  worktreePath: string,
  branchName: string,
): Promise<void> {
  const foreign = await whyForeign(repoRoot, worktreePath);
  if (foreign !== null) {
    throw new Error(`${foreign}, so nothing was merged. ${folderBack('merge')}`);
  }
  if (!fs.existsSync(worktreePath)) return;
  const actualBranch = await getCurrentBranchName(worktreePath).catch(() => null);
  if (actualBranch === null) {
    throw new Error(
      `The worktree for '${branchName}' has a detached HEAD. ` +
        `Merging would use the stale branch ref and discard work. ` +
        `Please check out '${branchName}' in the worktree first.`,
    );
  }
  if (actualBranch !== branchName) {
    throw new Error(
      `Branch mismatch: the worktree is on '${actualBranch}' but the task expects '${branchName}'. ` +
        `Changes on '${actualBranch}' would be lost. Please check out '${branchName}' in the worktree first, or update the task branch.`,
    );
  }
}

/**
 * Refuses a merge at `repoRoot` that would land in a checkout of another repository, such as the
 * worktree that a parent task still has there.
 */
export async function requireOwnTarget(repoRoot: string, target: string): Promise<void> {
  const other = await otherRepository(repoRoot, target);
  if (other === null) return;
  throw new Error(
    `The merge would land in ${target}, which belongs to another repository (${other}) than the ` +
      `project (${repoRoot}), so nothing was merged. ${folderBack('merge')}`,
  );
}

/**
 * Refuses a push at `repoRoot` when the task's worktree belongs to another repository: a branch
 * of the same name here is not the task's, and would be published as its work.
 */
export async function requirePushable(repoRoot: string, worktreePath: string): Promise<void> {
  const foreign = await whyForeign(repoRoot, worktreePath);
  if (foreign !== null) throw new Error(`${foreign}, so nothing was pushed. ${folderBack('push')}`);
}

/**
 * Refuses to read a task's branch at `repoRoot` in place of its worktree when that belongs to
 * another repository: a branch of the same name here is not the task's.
 */
export async function requireReadable(repoRoot: string, worktreePath: string): Promise<void> {
  const foreign = await whyForeign(repoRoot, worktreePath);
  if (foreign !== null) throw new Error(`${foreign}, so its changes cannot be read there.`);
}

/** Why a worktree does not count as one of the repository at `repoRoot`, or null if it does. */
async function whyForeign(repoRoot: string, worktreePath: string): Promise<string | null> {
  const listed = isListed(await commonDirAt(repoRoot), worktreePath);
  // Asked first: the folder that a gone worktree was in may lie in another repository.
  if (listed && !fs.existsSync(worktreePath)) return null;
  const other = await otherRepository(repoRoot, worktreePath);
  if (other !== null) return belongsTo(other, repoRoot);
  if (listed || isConnected(worktreePath) || isPlaceOf(repoRoot, worktreePath)) return null;
  // Its repository is gone or was moved, or it is gone itself. Lying in the project proves
  // nothing then, as its repository may have been in there too.
  return (
    `No repository was found for the task's worktree (${worktreePath}), and its project ` +
    `(${repoRoot}) does not list it as its own`
  );
}

const belongsTo = (other: string, repoRoot: string) =>
  `The task's worktree belongs to another repository (${other}) than its project (${repoRoot})`;

/** The folder of the repository a worktree belongs to, if that is not the one at `repoRoot`. */
export async function otherRepository(
  repoRoot: string,
  worktreePath: string,
): Promise<string | null> {
  const owner = repositoryOf(worktreePath);
  if (owner === null || owner === (await commonDirAt(repoRoot))) return null;
  return path.basename(owner) === '.git' ? path.dirname(owner) : owner;
}

/**
 * The common git dir of the repository a worktree belongs to, or null if nothing says so. A
 * worktree whose `.git` file is broken or leads nowhere belongs to the checkout it lies in, as
 * the app makes its worktrees inside the project.
 */
function repositoryOf(worktreePath: string): string | null {
  return usableCommonDir(worktreePath) ?? usableCommonDir(path.dirname(worktreePath));
}

/** Whether a worktree has a `.git` of its own that leads to a repository. */
const isConnected = (worktreePath: string) =>
  fs.existsSync(path.join(worktreePath, '.git')) && usableCommonDir(worktreePath) !== null;

/** Whether that is the project's folder itself, or a place where the app puts its worktrees. */
function isPlaceOf(repoRoot: string, worktreePath: string): boolean {
  const project = realOrResolved(repoRoot);
  if (realOrResolved(worktreePath) === project) return true;
  const madeFor = folderAroundWorktrees(worktreePath);
  return madeFor !== null && realOrResolved(madeFor) === project;
}

/** The folder with the innermost `.worktrees` around a path, or null if there is none. */
function folderAroundWorktrees(inside: string): string | null {
  const folder = path.dirname(inside);
  if (folder === inside) return null;
  if (path.basename(folder) === WORKTREES_FOLDER) return path.dirname(folder);
  return folderAroundWorktrees(folder);
}

/**
 * Whether a folder is there that nothing connects to a repository, not even to one that is gone.
 * It is no worktree, so a branch at `repoRoot` with the name of the task's need not be the task's.
 */
export function isLooseFolder(repoRoot: string, folder: string): boolean {
  if (!fs.existsSync(folder) || repositoryOf(folder) !== null) return false;
  if (fs.lstatSync(path.join(folder, '.git'), { throwIfNoEntry: false })) return false;
  const commonDir = usableCommonDir(repoRoot);
  return commonDir === null || !isListed(commonDir, folder);
}

/** Whether git still knows a worktree at that place, even if nothing is there any more. */
function isListed(commonDir: string, worktreePath: string): boolean {
  const worktrees = path.join(commonDir, 'worktrees');
  if (!fs.existsSync(worktrees)) return false;
  const folder = realOrResolved(worktreePath);
  return fs.readdirSync(worktrees).some((name) => {
    const listed = listedFolder(path.join(worktrees, name));
    return listed !== null && realOrResolved(listed) === folder;
  });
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
