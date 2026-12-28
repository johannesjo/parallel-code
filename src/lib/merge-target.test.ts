import { expect, it } from 'vitest';
import { canSetAside, describeTargetChanges } from './merge-target';

const files = ['1.ts', '2.ts', '3.ts', '4.ts', '5.ts', '6.ts', '7.ts'];

it('names a few files and counts the rest', () => {
  expect(describeTargetChanges({ path: '/repo', files, overlap: [] })).toBe(
    '/repo has uncommitted changes in 7 files: 1.ts, 2.ts, 3.ts, 4.ts, 5.ts and 2 more. This merge does not touch them: merging sets them aside and puts them back afterwards.',
  );
});

it('names every file the merge touches: each needs a commit or a stash', () => {
  expect(describeTargetChanges({ path: '/repo', files, overlap: files })).toBe(
    'Uncommitted changes in /repo touch files this merge changes: 1.ts, 2.ts, 3.ts, 4.ts, 5.ts, 6.ts, 7.ts. Commit or stash them first.',
  );
});

const IGNORED =
  'This merge would overwrite files in /repo that Git ignores: docs/plan.md, out/. ' +
  'Git has no copy of them. Move them elsewhere first.';

it.each([
  ['alone', { files: [], overlap: [] }, IGNORED],
  ['before edits that the merge sets aside', { files: ['1.ts'], overlap: [] }, IGNORED],
  [
    'after edits that need a commit too',
    { files: ['1.ts'], overlap: ['1.ts'] },
    `Uncommitted changes in /repo touch files this merge changes: 1.ts. Commit or stash them first. ${IGNORED}`,
  ],
  [
    'after conflicts',
    { files: ['1.ts'], overlap: [], blocked: 'conflicts' as const },
    `/repo has unresolved conflicts, with uncommitted changes in 1 file: 1.ts. Resolve them first. ${IGNORED}`,
  ],
])('names the ignored files that the merge would overwrite %s', (_where, changes, text) => {
  const target = { path: '/repo', ignored: ['docs/plan.md', 'out/'], ...changes };
  expect(canSetAside(target)).toBe(false);
  expect(describeTargetChanges(target)).toBe(text);
});

it('never offers to set aside changes a Docker agent could have written', () => {
  const target = { path: '/repo', files: ['1.ts'], overlap: [], blocked: 'docker' as const };
  expect(canSetAside(target)).toBe(false);
  expect(describeTargetChanges(target)).toBe(
    '/repo has uncommitted changes in 1 file: 1.ts. Commit or discard them first: a Docker agent can write there, so Parallel Code does not set them aside.',
  );
});

it('asks to finish a merge under way there first, even when files overlap', () => {
  const target = {
    path: '/repo',
    files: ['1.ts', '2.ts'],
    overlap: ['1.ts'],
    blocked: 'operation' as const,
  };
  expect(canSetAside({ ...target, overlap: [] })).toBe(false);
  expect(describeTargetChanges(target)).toBe(
    'A merge, rebase, cherry-pick or revert is in progress in /repo, with uncommitted changes in 2 files: 1.ts, 2.ts. Finish or abort it first.',
  );
});

it('names an unfinished merge that has no uncommitted changes', () => {
  expect(
    describeTargetChanges({ path: '/repo', files: [], overlap: [], blocked: 'operation' }),
  ).toBe(
    'A merge, rebase, cherry-pick or revert is in progress in /repo. Finish or abort it first.',
  );
});

it('names the Docker reason even when files overlap', () => {
  expect(
    describeTargetChanges({
      path: '/repo',
      files: ['1.ts', '2.ts'],
      overlap: ['1.ts'],
      blocked: 'docker',
    }),
  ).toBe(
    'Uncommitted changes in /repo touch files this merge changes: 1.ts. Commit or discard them first: a Docker agent can write there, so Parallel Code does not set them aside.',
  );
});

it('asks to resolve conflicts, which git cannot set aside', () => {
  const target = {
    path: '/repo',
    files: ['1.ts', '2.ts'],
    overlap: [],
    blocked: 'conflicts' as const,
  };
  expect(canSetAside(target)).toBe(false);
  expect(describeTargetChanges(target)).toBe(
    '/repo has unresolved conflicts, with uncommitted changes in 2 files: 1.ts, 2.ts. Resolve them first.',
  );
});

it('names the repository of the worktree when that is not the one of the project', () => {
  const target = { path: '/old', files: [], overlap: [], blocked: 'repository' as const };
  expect(canSetAside(target)).toBe(false);
  expect(describeTargetChanges(target)).toBe(
    "The task's worktree belongs to another repository than its project: /old. To merge the task, change the project's folder back in the project settings first.",
  );
});
