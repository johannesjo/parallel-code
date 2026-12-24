import { IPC } from '../../electron/ipc/channels';
import { describeNestedWork } from '../../electron/shared/uncommitted-work';
import type {
  ChangedFile,
  NestedRepo,
  NestedWork,
  UncommittedFile,
  WorktreeStatus,
} from '../ipc/types';
import { invoke } from './ipc';
import { warn as logWarn } from './log';

/**
 * The files a commit in a worktree takes. The list git gives also holds those of
 * repositories inside the worktree, which `readNestedWork` tells about.
 */
export async function readUncommittedFiles(worktreePath: string): Promise<ChangedFile[]> {
  const [files, nested] = await Promise.all([
    invoke<ChangedFile[]>(IPC.GetUncommittedChangedFiles, { worktreePath, forCommit: true }),
    invoke<NestedRepo[]>(IPC.GetNestedRepos, { worktreePath }),
  ]);
  return files.filter(
    ({ path }) =>
      // One below the top level is listed as its folder.
      !path.endsWith('/') &&
      !nested.some(({ name }) => path === name || path.startsWith(`${name}/`)),
  );
}

/** The paths of files, a moved one by both its names. */
export const pathsOf = (files: readonly UncommittedFile[]) =>
  files.flatMap(({ path, previous_path }) => (previous_path ? [path, previous_path] : [path]));

/**
 * Every uncommitted file that goes with a worktree about to close: those a commit takes, then what
 * else git has listed for its `status`, such as a new file that was staged and is deleted by now.
 */
export function allUncommitted(
  committable: readonly ChangedFile[],
  status: WorktreeStatus,
): UncommittedFile[] {
  const listed = new Set(pathsOf(committable));
  const others = status.uncommitted_files?.filter(({ path }) => !listed.has(path));
  return [...committable, ...(others ?? [])];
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
