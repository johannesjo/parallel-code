import { IPC } from '../../electron/ipc/channels';
import type { ChangedFile, NestedRepo, NestedWork, WorktreeStatus } from '../ipc/types';
import { summarizeUncommitted, uncommittedLabel } from './claude-cloud';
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

/** The uncommitted work in a worktree, as a sentence if there is any. `files` is empty when they
 *  could not be listed. */
export function describeUncommitted(
  status: WorktreeStatus | undefined,
  files: readonly ChangedFile[],
): string[] {
  if (!status?.has_uncommitted_changes) return [];
  const work = files.length ? uncommittedLabel(summarizeUncommitted(files)) : 'uncommitted changes';
  return [`The worktree has ${work}.`];
}

/** Work in repositories inside a worktree that goes when it is deleted, a sentence each. */
export async function readNestedWork(worktreePath: string): Promise<string[]> {
  let found: NestedWork[];
  try {
    found = await invoke<NestedWork[]>(IPC.GetNestedWork, { worktreePath });
  } catch (err) {
    logWarn('git', 'Reading the repositories inside a worktree failed', { err: String(err) });
    return ['Could not check the repositories inside this worktree for work that would be lost.'];
  }
  return found.map(({ path, work }) => {
    if (!work) return `Could not check the repository ${path} for work that would be lost.`;
    const { commits, stashes, files } = work;
    const held = [
      ...(commits
        ? [`${commits} commit${commits === 1 ? ' that is' : 's that are'} on no remote`]
        : []),
      ...(stashes ? [`${stashes} stash${stashes === 1 ? '' : 'es'}`] : []),
      ...(files.length ? [uncommittedLabel(summarizeUncommitted(files))] : []),
    ];
    const last = held.pop();
    const all = held.length ? `${held.join(', ')} and ${last}` : last;
    return `The repository ${path} in this worktree has ${all}.`;
  });
}
