import { IPC } from '../../electron/ipc/channels';
import type { ChangedFile, NestedRepo } from '../ipc/types';
import { invoke } from './ipc';

/**
 * A worktree's uncommitted files. The list git gives also holds those of repositories
 * inside the worktree; `leaveOut` says for which of them the caller's question does not count.
 */
export async function readUncommittedFiles(
  worktreePath: string,
  leaveOut: (repo: NestedRepo) => boolean,
): Promise<ChangedFile[]> {
  const [files, nested] = await Promise.all([
    invoke<ChangedFile[]>(IPC.GetUncommittedChangedFiles, { worktreePath }),
    invoke<NestedRepo[]>(IPC.GetNestedRepos, { worktreePath }),
  ]);
  const left = nested.filter(leaveOut);
  return files.filter(
    ({ path }) => !left.some(({ name }) => path === name || path.startsWith(`${name}/`)),
  );
}
