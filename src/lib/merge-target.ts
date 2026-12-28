import type { MergeTargetChanges } from '../../electron/ipc/shared-types';
import { fileList, ignoredFilesNote } from '../../electron/shared/file-list';
import { countLabel } from './plural';

/**
 * Whether a merge can set the uncommitted changes of the checkout it lands in
 * aside and put them back. The backend refuses the other cases.
 */
export function canSetAside(target: MergeTargetChanges): boolean {
  return !target.overlap.length && !target.ignored?.length && !target.blocked;
}

/** Says what is in the way of the merge there, or which changes it sets aside, and what to do. */
export function describeTargetChanges(target: MergeTargetChanges): string {
  const { path, overlap, ignored = [], blocked } = target;
  if (ignored.length === 0) return describeUncommitted(target);
  const note = ignoredFilesNote('merge', path, ignored);
  // Changes that ask nothing of the user can wait until the merge can run.
  return overlap.length || blocked ? `${describeUncommitted(target)} ${note}` : note;
}

function describeUncommitted({ path, files, overlap, blocked }: MergeTargetChanges): string {
  const changes = `uncommitted changes in ${countLabel(files.length, 'file')}: ${fileList(files)}`;
  if (blocked === 'repository')
    return `The task's worktree belongs to another repository than its project: ${path}. To merge the task, change the project's folder back in the project settings first.`;
  if (blocked === 'operation')
    return `A merge, rebase, cherry-pick or revert is in progress in ${path}${files.length ? `, with ${changes}` : ''}. Finish or abort it first.`;
  if (blocked === 'conflicts')
    return `${path} has unresolved conflicts, with ${changes}. Resolve them first.`;
  const where = overlap.length
    ? `Uncommitted changes in ${path} touch files this merge changes: ${overlap.join(', ')}.`
    : `${path} has ${changes}.`;
  if (blocked === 'docker')
    return `${where} Commit or discard them first: a Docker agent can write there, so Parallel Code does not set them aside.`;
  return overlap.length
    ? `${where} Commit or stash them first.`
    : `${where} This merge does not touch them: merging sets them aside and puts them back afterwards.`;
}
