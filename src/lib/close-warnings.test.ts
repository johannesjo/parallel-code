import { expect, it } from 'vitest';
import type { WorktreeStatus } from '../ipc/types';
import { closeWarnings } from './close-warnings';

const CLEAN: WorktreeStatus = {
  has_commits_ahead: false,
  has_committed_changes: false,
  has_uncommitted_changes: false,
  current_branch: 'task/x',
  base_branch: 'main',
};
const COMMITS = 'This branch has commits outside the history of main.';

it.each<[string, Partial<WorktreeStatus>, string[]]>([
  ['a clean worktree', {}, []],
  [
    'uncommitted changes',
    { has_uncommitted_changes: true },
    ['There are uncommitted changes that will be permanently lost.'],
  ],
  ['commits', { has_commits_ahead: true }, [COMMITS]],
  // The list of changes can hold what the base has already, so the commits decide where known.
  ['changes the base has', { has_committed_changes: true }, []],
  [
    'changes, with the commits unknown',
    { has_commits_ahead: undefined, has_committed_changes: true },
    [COMMITS],
  ],
  [
    'work in repositories inside it',
    { nested_work: ['vendor/lib', 'service'] },
    ['Repositories inside this worktree may hold work that is nowhere else: vendor/lib, service.'],
  ],
])('says what closing would lose with %s', (_, status, warnings) => {
  expect(closeWarnings({ ...CLEAN, ...status })).toEqual(warnings);
});

it('does not take a worktree for clean that Git could not read', () => {
  const unknown = [
    'Git could not check this worktree for uncommitted changes or unmerged commits.',
  ];
  expect(closeWarnings(undefined)).toEqual(unknown);
  expect(closeWarnings({ ...CLEAN, unreadable: true })).toEqual(unknown);
});
