import type { MergeTargetChanges } from '../../electron/ipc/shared-types';
import { fileList } from '../../electron/shared/file-list';
import { countLabel } from './plural';

/**
 * Whether a merge can set the uncommitted changes of the checkout it lands in
 * aside and put them back. The backend refuses the other cases.
 */
export function canSetAside(target: MergeTargetChanges): boolean {
  return !target.overlap.length && !target.blocked;
}

/** Says where the uncommitted changes are, which files, and how the merge gets past them. */
export function describeTargetChanges(target: MergeTargetChanges): string {
  const { path, files, overlap, blocked } = target;
  const changes = `uncommitted changes in ${countLabel(files.length, 'file')}: ${fileList(files)}`;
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
