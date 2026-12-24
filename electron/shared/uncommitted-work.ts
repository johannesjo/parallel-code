// How work in a worktree that no branch of its repository has is told to people.

import type { NestedWork, UncommittedFile } from '../ipc/shared-types.js';

/** Uncommitted changes, with a few paths to name in a dialog. */
export interface UncommittedSummary {
  count: number;
  /** New files, untracked or staged: a commit would add them, and a push publish them. */
  untracked: number;
  paths: string[];
}

export const NAMED_UNCOMMITTED_PATHS = 5;

export function summarizeUncommitted(files: readonly UncommittedFile[]): UncommittedSummary {
  return {
    count: files.length,
    untracked: files.filter((f) => f.status === '?' || f.status === 'A').length,
    paths: files.slice(0, NAMED_UNCOMMITTED_PATHS).map((f) => f.path),
  };
}

/**
 * "3 uncommitted changed files (a.ts, b.ts, …), 1 of them new": what a WIP commit would
 * take along. New files are called out because the push publishes them too.
 */
export function uncommittedLabel(changes: {
  count: number;
  untracked?: number;
  paths: readonly string[];
}): string {
  const noun = changes.count === 1 ? 'changed file' : 'changed files';
  const more = changes.count > changes.paths.length ? ', …' : '';
  const untracked = changes.untracked ?? 0;
  const fresh =
    untracked === 0
      ? ''
      : untracked === changes.count
        ? changes.count === 1
          ? ', a new file'
          : ', all new'
        : `, ${untracked} of them new`;
  return `${changes.count} uncommitted ${noun} (${changes.paths.join(', ')}${more})${fresh}`;
}

/** Whether a sentence is one of `describeNestedWork`. */
export const isAboutNestedWork = (sentence: string) =>
  /^(?:The|Could not check the) (?:submodule|repository) /.test(sentence);

/** Work in repositories inside a worktree that goes when it is deleted, a sentence each. */
export function describeNestedWork(found: readonly NestedWork[]): string[] {
  return found.map(({ path, submodule, work }) => {
    const repo = `${submodule ? 'submodule' : 'repository'} ${path}`;
    if (!work) return `Could not check the ${repo} for work that would be lost.`;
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
    return `The ${repo} in this worktree has ${all}.`;
  });
}
