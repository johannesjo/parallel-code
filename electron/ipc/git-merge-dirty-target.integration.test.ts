// Integration test against real git: Finish merges into a base checkout with
// uncommitted changes by setting them aside and putting them back afterwards.
import { describe, it, expect, beforeAll, afterAll, onTestFinished } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { checkMergeStatus, mergeTask } from './git.js';
import {
  forgetSandboxedWorktree,
  loadSandboxedWorktrees,
  markSandboxedCheckout,
} from './sandboxed-worktrees.js';

let base: string;

function run(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });
}

beforeAll(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-dirty-target-it-'));
});

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

/** A repo on main with a task worktree whose branch adds feature.txt. */
function repo(): { root: string; worktree: string } {
  const root = fs.mkdtempSync(path.join(base, 'repo-'));
  run(root, ['init', '-b', 'main']);
  run(root, ['config', 'user.email', 'test@test.local']);
  run(root, ['config', 'user.name', 'Test']);
  run(root, ['config', 'commit.gpgsign', 'false']);
  fs.appendFileSync(path.join(root, '.git', 'info', 'exclude'), '/.worktrees/\n');
  fs.writeFileSync(path.join(root, 'README.md'), 'hello\n');
  fs.writeFileSync(path.join(root, 'notes.txt'), 'notes\n');
  run(root, ['add', '.']);
  run(root, ['commit', '-m', 'initial']);
  const worktree = path.join(root, '.worktrees', 'task', 'a');
  run(root, ['worktree', 'add', '-b', 'task/a', worktree]);
  fs.writeFileSync(path.join(worktree, 'feature.txt'), 'work\n');
  fs.writeFileSync(path.join(worktree, 'README.md'), 'hello from the task\n');
  run(worktree, ['add', '.']);
  run(worktree, ['commit', '-m', 'work']);
  return { root, worktree };
}

/** Makes a folder a repository of its own, with a commit. */
function initIn(folder: string): void {
  run(folder, ['init', '-q']);
  const identity = ['-c', 'user.name=Test', '-c', 'user.email=test@test.local'];
  const commit = ['commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'inner'];
  run(folder, [...identity, ...commit]);
}

const read = (root: string, file: string) => fs.readFileSync(path.join(root, file), 'utf8');

/** Staged, unstaged and untracked changes the task branch does not touch. */
function dirty(root: string): void {
  fs.writeFileSync(path.join(root, 'notes.txt'), 'staged\n');
  run(root, ['add', 'notes.txt']);
  fs.writeFileSync(path.join(root, 'notes.txt'), 'staged then edited\n');
  fs.writeFileSync(path.join(root, 'scratch.txt'), 'untracked\n');
}

function expectDirtyKept(root: string): void {
  expect(read(root, 'notes.txt')).toBe('staged then edited\n');
  expect(read(root, 'scratch.txt')).toBe('untracked\n');
  expect(run(root, ['diff', '--cached', '--name-only']).trim()).toBe('notes.txt');
  expect(run(root, ['stash', 'list'])).toBe('');
}

it('still refuses a dirty base checkout unless allowed', async () => {
  const { root, worktree } = repo();
  dirty(root);
  await expect(mergeTask(root, 'task/a', false, null, false, 'main', worktree)).rejects.toThrow(
    `${root} has uncommitted changes: notes.txt, scratch.txt. Commit or stash them before merging.`,
  );
  expectDirtyKept(root);
});

it('merges into a dirty base checkout and puts the changes back', async () => {
  const { root, worktree } = repo();
  dirty(root);
  const result = await mergeTask(
    root,
    'task/a',
    false,
    null,
    false,
    'main',
    worktree,
    undefined,
    true,
  );
  expect(result.warning).toBeUndefined();
  expect(read(root, 'feature.txt')).toBe('work\n');
  expect(() => run(root, ['merge-base', '--is-ancestor', 'task/a', 'main'])).not.toThrow();
  expectDirtyKept(root);
});

it('squash merges into a dirty base checkout and puts the changes back', async () => {
  const { root, worktree } = repo();
  dirty(root);
  await mergeTask(root, 'task/a', true, 'Squash', false, 'main', worktree, undefined, true);
  expect(run(root, ['log', '-1', '--format=%s']).trim()).toBe('Squash');
  expect(run(root, ['show', '--name-only', '--format=', 'HEAD']).trim().split('\n').sort()).toEqual(
    ['README.md', 'feature.txt'],
  );
  expectDirtyKept(root);
});

it('keeps the changes when the merge fails', async () => {
  const { root, worktree } = repo();
  // Main moves README.md the other way: the merge conflicts and is aborted.
  fs.writeFileSync(path.join(root, 'README.md'), 'hello from main\n');
  run(root, ['commit', '-am', 'main edit']);
  dirty(root);
  const head = run(root, ['rev-parse', 'HEAD']);
  await expect(
    mergeTask(root, 'task/a', false, null, false, 'main', worktree, undefined, true),
  ).rejects.toThrow('Merge stopped on conflicts in README.md; nothing was merged.');
  expect(run(root, ['rev-parse', 'HEAD'])).toBe(head);
  expectDirtyKept(root);
});

it('refuses when the uncommitted changes touch files the merge changes', async () => {
  const { root, worktree } = repo();
  fs.writeFileSync(path.join(root, 'README.md'), 'local edit\n');
  const head = run(root, ['rev-parse', 'HEAD']);
  await expect(
    mergeTask(root, 'task/a', false, null, false, 'main', worktree, undefined, true),
  ).rejects.toThrow(/README\.md/);
  expect(run(root, ['rev-parse', 'HEAD'])).toBe(head);
  expect(read(root, 'README.md')).toBe('local edit\n');
  expect(run(root, ['stash', 'list'])).toBe('');
});

describe('with something in place of a committed file', () => {
  /** Has git list no deleted file. */
  function stageRename(root: string): void {
    fs.writeFileSync(path.join(root, 'old-notes.txt'), 'notes\n');
    run(root, ['add', 'old-notes.txt']);
    run(root, ['rm', '-q', '--cached', 'notes.txt']);
    expect(run(root, ['status', '--porcelain'])).toBe('R  notes.txt -> old-notes.txt\n');
  }

  /** A checkout where the folder `notes.txt` has replaced the file, with `today.log` in it. */
  function withFolder(): { root: string; worktree: string; today: string } {
    const { root, worktree } = repo();
    fs.appendFileSync(path.join(root, '.git', 'info', 'exclude'), '*.log\n');
    fs.rmSync(path.join(root, 'notes.txt'));
    fs.mkdirSync(path.join(root, 'notes.txt'));
    const today = path.join('notes.txt', 'today.log');
    fs.writeFileSync(path.join(root, today), 'today\n');
    return { root, worktree, today };
  }
  const merge = (root: string, worktree: string, squash: boolean) =>
    mergeTask(root, 'task/a', squash, 'Squash', false, 'main', worktree, undefined, true);

  it.each<[string, boolean, (root: string) => void]>([
    ['an ignored file in a folder', false, () => {}],
    ['an ignored file in a folder', true, () => {}],
    ['an ignored file in a folder where the file was renamed', false, stageRename],
    ['a repository', false, (root) => initIn(path.join(root, 'notes.txt'))],
    ['a repository', true, (root) => initIn(path.join(root, 'notes.txt'))],
  ])('refuses to delete %s (squash: %s)', async (_, squash, prepare) => {
    const { root, worktree, today } = withFolder();
    prepare(root);
    await expect(merge(root, worktree, squash)).rejects.toThrow(
      `Commit or move notes.txt in ${root} first: the last commit has something else in its ` +
        'place, and Git would delete it when it sets your changes aside.',
    );
    expect(read(root, today)).toBe('today\n');
    expect(run(root, ['stash', 'list'])).toBe('');
    expect(run(root, ['log', '-1', '--format=%s', 'main']).trim()).toBe('initial');
  });

  it('puts it back when git can stash it, as it is staged', async () => {
    const { root, worktree, today } = withFolder();
    run(root, ['add', '-A', '-f', 'notes.txt']);
    await merge(root, worktree, false);
    expect(read(root, today)).toBe('today\n');
    expect(run(root, ['stash', 'list'])).toBe('');
    expect(run(root, ['merge-base', '--is-ancestor', 'task/a', 'main'])).toBe('');
  });

  it('does not mind an empty folder', async () => {
    const { root, worktree, today } = withFolder();
    fs.rmSync(path.join(root, today));
    await merge(root, worktree, false);
    expect(run(root, ['merge-base', '--is-ancestor', 'task/a', 'main'])).toBe('');
  });
});

it('reports the base checkout changes and those the merge touches', async () => {
  const { root, worktree } = repo();
  dirty(root);
  fs.writeFileSync(path.join(root, 'README.md'), 'local edit\n');
  const status = await checkMergeStatus(worktree, 'main', root);
  expect(status.target_uncommitted).toEqual({
    path: root,
    files: ['README.md', 'notes.txt', 'scratch.txt'],
    overlap: ['README.md'],
  });
});

it('says when a Docker agent can write the base checkout, whose changes stay unstashed', async () => {
  const { root, worktree } = repo();
  dirty(root);
  loadSandboxedWorktrees(path.join(base, 'sandboxed-worktrees.json'), null);
  markSandboxedCheckout(root);
  onTestFinished(() => forgetSandboxedWorktree(root));
  const status = await checkMergeStatus(worktree, 'main', root);
  expect(status.target_uncommitted).toEqual({
    path: root,
    files: ['notes.txt', 'scratch.txt'],
    overlap: [],
    blocked: 'docker',
  });
});

/** Leaves `operation` in the base checkout stopped on a conflict in notes.txt. */
function stopOnConflict(root: string, operation: string): void {
  run(root, ['checkout', '-b', 'other']);
  fs.writeFileSync(path.join(root, 'notes.txt'), 'theirs\n');
  run(root, ['commit', '-am', 'theirs']);
  run(root, ['checkout', 'main']);
  fs.writeFileSync(path.join(root, 'notes.txt'), 'ours\n');
  run(root, ['commit', '-am', 'ours']);
  expect(() => run(root, [operation, 'other'])).toThrow();
}

const mergeSettingAside = (root: string, worktree: string) =>
  mergeTask(root, 'task/a', false, null, false, 'main', worktree, undefined, true);

it.each([
  ['merge', 'MERGE_HEAD'],
  ['cherry-pick', 'CHERRY_PICK_HEAD'],
  ['revert', 'REVERT_HEAD'],
  ['rebase', 'rebase-merge'],
])('leaves a %s the user has not finished alone', async (operation, state) => {
  const { root, worktree } = repo();
  stopOnConflict(root, operation);
  fs.writeFileSync(path.join(root, 'notes.txt'), 'resolved\n');
  run(root, ['add', 'notes.txt']);

  const status = await checkMergeStatus(worktree, 'main', root);
  expect(status.target_uncommitted).toEqual({
    path: root,
    files: ['notes.txt'],
    overlap: [],
    blocked: 'operation',
  });
  await expect(mergeSettingAside(root, worktree)).rejects.toThrow(
    `in progress in ${root}. Finish or abort it first.`,
  );
  expect(fs.existsSync(path.join(root, '.git', state))).toBe(true);
  expect(read(root, 'notes.txt')).toBe('resolved\n');
});

it('leaves an unfinished merge alone even when resolving it changed no file', async () => {
  const { root, worktree } = repo();
  stopOnConflict(root, 'merge');
  run(root, ['checkout', '--ours', 'notes.txt']);
  run(root, ['add', 'notes.txt']);
  expect(run(root, ['status', '--porcelain'])).toBe('');
  const status = await checkMergeStatus(worktree, 'main', root);
  expect(status.target_uncommitted).toEqual({
    path: root,
    files: [],
    overlap: [],
    blocked: 'operation',
  });
  await expect(mergeSettingAside(root, worktree)).rejects.toThrow('Finish or abort it first.');
  expect(fs.existsSync(path.join(root, '.git', 'MERGE_HEAD'))).toBe(true);
});

it('leaves conflicts from a stash alone: git cannot stash them again', async () => {
  const { root, worktree } = repo();
  fs.writeFileSync(path.join(root, 'notes.txt'), 'stashed\n');
  run(root, ['stash', 'push']);
  fs.writeFileSync(path.join(root, 'notes.txt'), 'committed\n');
  run(root, ['commit', '-am', 'notes']);
  expect(() => run(root, ['stash', 'pop'])).toThrow();
  const conflicted = read(root, 'notes.txt');

  const status = await checkMergeStatus(worktree, 'main', root);
  expect(status.target_uncommitted).toEqual({
    path: root,
    files: ['notes.txt'],
    overlap: [],
    blocked: 'conflicts',
  });
  await expect(mergeSettingAside(root, worktree)).rejects.toThrow(
    `${root} has unresolved conflicts. Resolve them first.`,
  );
  expect(read(root, 'notes.txt')).toBe(conflicted);
});

it('reports nothing for a clean base checkout', async () => {
  const { root, worktree } = repo();
  const status = await checkMergeStatus(worktree, 'main', root);
  expect(status.target_uncommitted).toBeUndefined();
});

it('sees overlap in paths git quotes', async () => {
  const { root, worktree } = repo();
  for (const name of ['my notes.txt', 'café.txt']) {
    fs.writeFileSync(path.join(worktree, name), 'task\n');
    fs.writeFileSync(path.join(root, name), 'local\n');
  }
  run(worktree, ['add', '.']);
  run(worktree, ['commit', '-m', 'quoted names']);
  const status = await checkMergeStatus(worktree, 'main', root);
  expect(status.target_uncommitted?.overlap.sort()).toEqual(['café.txt', 'my notes.txt']);
  await expect(
    mergeTask(root, 'task/a', false, null, false, 'main', worktree, undefined, true),
  ).rejects.toThrow(/my notes\.txt/);
});

it('returns a detached checkout to its commit with its changes', async () => {
  const { root, worktree } = repo();
  run(root, ['checkout', '--detach']);
  const head = run(root, ['rev-parse', 'HEAD']);
  dirty(root);
  await mergeTask(root, 'task/a', false, null, false, 'main', worktree, undefined, true);
  expect(() => run(root, ['symbolic-ref', '-q', 'HEAD'])).toThrow();
  expect(run(root, ['rev-parse', 'HEAD'])).toBe(head);
  expect(run(root, ['show', 'main:feature.txt'])).toBe('work\n');
  expectDirtyKept(root);
});

it.each([false, true])('merges into another name for a branch (squash: %s)', async (squash) => {
  const { root, worktree } = repo();
  run(root, ['branch', '-m', 'main', 'trunk']);
  run(root, ['symbolic-ref', 'refs/heads/main', 'refs/heads/trunk']);
  run(root, ['checkout', '-q', '-b', 'dev']);
  await mergeTask(root, 'task/a', squash, 'Squashed', false, 'main', worktree);
  expect(run(root, ['show', 'trunk:feature.txt'])).toBe('work\n');
  expect(run(root, ['branch', '--show-current']).trim()).toBe('dev');
});

it('refuses a base that is not a branch here, where no branch would have the merge', async () => {
  const { root, worktree } = repo();
  run(root, ['update-ref', 'refs/remotes/origin/main', 'main']);
  dirty(root);
  await expect(
    mergeTask(root, 'task/a', false, null, true, 'origin/main', worktree, undefined, true),
  ).rejects.toThrow(/^Nothing was merged: there is no local branch origin\/main\.$/);
  expectDirtyKept(root);
  expect(run(root, ['branch', '--show-current']).trim()).toBe('main');
});

it('says what a cleanup would lose, back on the branch the changes belong to', async () => {
  const { root, worktree } = repo();
  run(root, ['checkout', '-b', 'other']);
  dirty(root);
  fs.writeFileSync(path.join(worktree, 'unfinished.txt'), 'later\n');
  const result = await mergeTask(
    root,
    'task/a',
    true,
    'Squash',
    true,
    'main',
    worktree,
    undefined,
    true,
  );
  expect(result.kept).toEqual([
    'The worktree has 1 uncommitted changed file (unfinished.txt), a new file.',
  ]);
  expect(result.warning).toBeUndefined();
  expect(run(root, ['log', '-1', '--format=%s', 'main']).trim()).toBe('Squash');
  expect(run(root, ['symbolic-ref', '--short', 'HEAD']).trim()).toBe('other');
  expectDirtyKept(root);
});
