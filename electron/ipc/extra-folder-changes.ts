import fs from 'fs';
import { exec } from './git-exec.js';
import { getUncommittedChangedFiles } from './git.js';
import type { ExtraFolderChanges } from './shared-types.js';

/**
 * Uncommitted changes in a task's extra folder, which its agent edits in place.
 * Read-only by design: the folder is shared by every task of the project, so
 * nothing here commits, merges or cleans it.
 */
export async function getExtraFolderChanges(folder: string): Promise<ExtraFolderChanges> {
  // Any stat failure, not only ENOENT, leaves nothing to list.
  const stat = await fs.promises.stat(folder).catch(() => null);
  if (!stat?.isDirectory()) return { kind: 'missing' };
  if (!(await isRepoRoot(folder))) return { kind: 'not-git' };
  return { kind: 'changes', files: await getUncommittedChangedFiles(folder) };
}

/**
 * Only a repository's own root counts: a folder inside a larger repository,
 * such as a dotfiles repository in the home folder, would list that
 * repository's changes, or every untracked file below the folder.
 */
async function isRepoRoot(folder: string): Promise<boolean> {
  let stdout: string;
  try {
    ({ stdout } = await exec('git', ['rev-parse', '--is-inside-work-tree', '--show-prefix'], {
      cwd: folder,
    }));
  } catch {
    // Git exits non-zero outside any repository; that is the answer, not a failure.
    return false;
  }
  const [inside, prefix] = stdout.split(/\r?\n/);
  return inside === 'true' && prefix === '';
}
