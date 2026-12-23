import { describe, expect, it } from 'vitest';
import type { NestedWork } from '../ipc/shared-types.js';
import { describeNestedWork, isAboutNestedWork, uncommittedLabel } from './uncommitted-work.js';

describe('uncommittedLabel', () => {
  it('names the files and says when there are more', () => {
    expect(uncommittedLabel({ count: 1, paths: ['a.ts'] })).toBe(
      '1 uncommitted changed file (a.ts)',
    );
    expect(uncommittedLabel({ count: 7, paths: ['a.ts', 'b.ts'] })).toBe(
      '7 uncommitted changed files (a.ts, b.ts, …)',
    );
    expect(uncommittedLabel({ count: 3, untracked: 1, paths: ['a', 'b', 'c'] })).toBe(
      '3 uncommitted changed files (a, b, c), 1 of them new',
    );
    expect(uncommittedLabel({ count: 1, untracked: 1, paths: ['.env.local'] })).toBe(
      '1 uncommitted changed file (.env.local), a new file',
    );
  });
});

describe('describeNestedWork', () => {
  const file = (path: string, status = 'M') => ({ path, status });
  const work = { commits: 0, stashes: 0, files: [] };

  it.each<[Omit<NestedWork, 'path'>, string]>([
    [
      { work: { ...work, commits: 1 } },
      'The repository lib in this worktree has 1 commit that is on no remote.',
    ],
    [
      { work: { ...work, commits: 2, stashes: 1 } },
      'The repository lib in this worktree has 2 commits that are on no remote and 1 stash.',
    ],
    [
      { work: { commits: 1, stashes: 2, files: [file('a.ts'), file('b.ts', '?')] } },
      'The repository lib in this worktree has 1 commit that is on no remote, 2 stashes and ' +
        '2 uncommitted changed files (a.ts, b.ts), 1 of them new.',
    ],
    [
      { submodule: true, work: { ...work, commits: 1 } },
      'The submodule lib in this worktree has 1 commit that is on no remote.',
    ],
    [{ work: null }, 'Could not check the repository lib for work that would be lost.'],
    [
      { submodule: true, work: null },
      'Could not check the submodule lib for work that would be lost.',
    ],
  ])('says what %j holds', (found, sentence) => {
    expect(describeNestedWork([{ path: 'lib', ...found }])).toEqual([sentence]);
    expect(isAboutNestedWork(sentence)).toBe(true);
  });

  it.each([
    'The worktree has 1 uncommitted changed file (lib).',
    'The branch has commits that are not in the merge.',
    'Could not check the worktree for work that would be lost (fatal: lib).',
  ])('is not taken for %s', (sentence) => {
    expect(isAboutNestedWork(sentence)).toBe(false);
  });
});
