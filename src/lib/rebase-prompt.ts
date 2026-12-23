import { IPC } from '../../electron/ipc/channels';
import type { MergeStatus } from '../ipc/types';
import { store } from '../store/core';
import { invoke } from './ipc';
import { warn } from './log';

/**
 * The sentence that makes an agent's rebase keep the commit times, for a prompt
 * that asks for one. Empty while the setting is off, git is too old for it, or
 * the branch already holds its base: git would then re-create commits that need
 * no rebase, giving pushed ones new ids.
 */
export async function keepTimesSentence(
  worktreePath: string,
  baseBranch: string | undefined,
): Promise<string> {
  if (!store.keepCommitTimes) return '';
  try {
    const [unsupported, status] = await Promise.all([
      invoke<string | null>(IPC.CheckKeepCommitTimes),
      invoke<MergeStatus>(IPC.CheckMergeStatus, { worktreePath, baseBranch }),
    ]);
    if (unsupported !== null || status.main_ahead_count === 0) return '';
    // Without --merge, git ignores the option where rebase.backend is set to apply.
    return `Rebase with \`git rebase --merge --committer-date-is-author-date ${status.base_branch}\`, which keeps the commit times.`;
  } catch (err) {
    warn('git', 'Could not check whether a rebase can keep commit times', { err });
    return '';
  }
}
