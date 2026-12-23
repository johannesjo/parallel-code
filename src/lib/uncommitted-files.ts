import { IPC } from '../../electron/ipc/channels';
import { describeNestedWork } from '../../electron/shared/uncommitted-work';
import type { ChangedFile, NestedRepo, NestedWork } from '../ipc/types';
import { invoke } from './ipc';
import { warn as logWarn } from './log';

/**
 * The files a commit in a worktree takes. The list git gives also holds those of
 * repositories inside the worktree, which `readNestedWork` tells about.
 */
export async function readUncommittedFiles(worktreePath: string): Promise<ChangedFile[]> {
  const [files, nested] = await Promise.all([
    invoke<ChangedFile[]>(IPC.GetUncommittedChangedFiles, { worktreePath }),
    invoke<NestedRepo[]>(IPC.GetNestedRepos, { worktreePath }),
  ]);
  return files.filter(
    ({ path }) =>
      // One below the top level is listed as its folder.
      !path.endsWith('/') &&
      !nested.some(({ name }) => path === name || path.startsWith(`${name}/`)),
  );
}

/** Work in repositories inside a worktree that goes when it is deleted, a sentence each. */
export async function readNestedWork(worktreePath: string): Promise<string[]> {
  try {
    return describeNestedWork(await invoke<NestedWork[]>(IPC.GetNestedWork, { worktreePath }));
  } catch (err) {
    logWarn('git', 'Reading the repositories inside a worktree failed', { err: String(err) });
    return ['Could not check the repositories inside this worktree for work that would be lost.'];
  }
}
