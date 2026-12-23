import { fileList } from '../../electron/shared/file-list';
import type { WorktreeStatus } from '../ipc/types';

/**
 * What closing a task would lose, one sentence each, by the status its worktree has when that is
 * asked for a close. Without a status, Git could not tell.
 */
export function closeWarnings(status: WorktreeStatus | undefined): string[] {
  if (!status || status.unreadable)
    return ['Git could not check this worktree for uncommitted changes or unmerged commits.'];
  const warnings: string[] = [];
  if (status.has_uncommitted_changes)
    warnings.push('There are uncommitted changes that will be permanently lost.');
  if (status.nested_work?.length)
    warnings.push(
      `Repositories inside this worktree may hold work that is nowhere else: ${fileList(status.nested_work)}.`,
    );
  if (status.has_commits_ahead ?? status.has_committed_changes)
    warnings.push(
      `This branch has commits outside the history of ${status.base_branch ?? 'its base branch'}.`,
    );
  return warnings;
}
