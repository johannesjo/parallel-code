// Integration test against real git: a plain (non-squash) merge into a base that
// moved on after the task branched keeps the base's history linear, unless only
// replaying commit by commit conflicts.
import { afterEach, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mergeTask, rebaseTask } from './git.js';

// Each case runs git dozens of times, on machines that may be busy.
vi.setConfig({ testTimeout: 60_000 });

const directories: string[] = [];
function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}
function commit(cwd: string, file: string, content: string): void {
  writeFileSync(join(cwd, file), content);
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-m', `${file}: ${content.trim()}`);
}
/** A repo whose `main` moved on after the `child` task branch was created. */
function fixture(mainEdit: { file: string; content: string }) {
  const root = mkdtempSync(join(tmpdir(), 'merge-linear-'));
  directories.push(root);
  git(root, 'init', '-b', 'main');
  git(root, 'config', 'user.email', 'test@example.test');
  git(root, 'config', 'user.name', 'Test');
  git(root, 'config', 'commit.gpgsign', 'false');
  appendFileSync(join(root, '.git/info/exclude'), '/.worktrees/\n');
  commit(root, 'base.txt', 'base\n');
  const child = join(root, '.worktrees/child');
  git(root, 'worktree', 'add', '-b', 'child', child);
  commit(child, 'base.txt', 'task work\n');
  commit(root, mainEdit.file, mainEdit.content);
  return { root, child };
}
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

it('replays the task onto a base that moved on instead of adding a merge commit', async () => {
  const { root, child } = fixture({ file: 'other.txt', content: 'main moved on\n' });

  await mergeTask(root, 'child', false, null, false, 'main', child);

  expect(git(root, 'rev-list', '--merges', 'main')).toBe('');
  expect(git(root, 'log', '--format=%s', 'main')).toBe(
    ['base.txt: task work', 'other.txt: main moved on', 'base.txt: base'].join('\n'),
  );
  expect(git(child, 'rev-parse', 'HEAD')).toBe(git(root, 'rev-parse', 'main'));
});

it('leaves both branches unchanged when the task conflicts with the base', async () => {
  const { root, child } = fixture({ file: 'base.txt', content: 'main moved on\n' });
  const mainBefore = git(root, 'rev-parse', 'main');
  const childBefore = git(child, 'rev-parse', 'HEAD');

  await expect(mergeTask(root, 'child', false, null, false, 'main', child)).rejects.toThrow(
    /conflicts in .*base\.txt/,
  );

  expect(git(root, 'rev-parse', 'main')).toBe(mainBefore);
  expect(git(child, 'rev-parse', 'HEAD')).toBe(childBefore);
  expect(git(child, 'status', '--porcelain')).toBe('');
  expect(git(root, 'status', '--porcelain')).toBe('');
});

it('merges in one step when only replaying the task commit by commit conflicts', async () => {
  // The task's first commit clashes with the base, its second matches it: the
  // branches agree overall, which is all the Finish dialog's conflict check sees.
  const { root, child } = fixture({ file: 'base.txt', content: 'main moved on\n' });
  commit(child, 'base.txt', 'main moved on\n');
  commit(child, 'task.txt', 'more task work\n');

  await mergeTask(root, 'child', false, null, false, 'main', child);

  expect(git(root, 'show', 'main:base.txt')).toBe('main moved on');
  expect(git(root, 'show', 'main:task.txt')).toBe('more task work');
  expect(git(root, 'merge-base', '--is-ancestor', 'child', 'main')).toBe('');
  expect(git(root, 'rev-list', '--merges', 'main')).not.toBe('');
  expect(git(child, 'status', '--porcelain')).toBe('');
  expect(git(root, 'status', '--porcelain')).toBe('');
});

/** The task merged `main` and fixed what that broke inside the merge commit; `main` then moved on. */
function fixtureWithMergeFix() {
  const { root, child } = fixture({ file: 'other.txt', content: 'main moved on\n' });
  git(child, 'merge', '--no-edit', 'main');
  writeFileSync(join(child, 'fix.txt'), 'fixed in the merge\n');
  git(child, 'add', 'fix.txt');
  git(child, 'commit', '--amend', '--no-edit');
  commit(root, 'later.txt', 'main moved on again\n');
  return { root, child };
}

it('keeps a change made inside a merge commit instead of rebasing it away', async () => {
  const { root, child } = fixtureWithMergeFix();

  await mergeTask(root, 'child', false, null, false, 'main', child);

  expect(git(root, 'show', 'main:fix.txt')).toBe('fixed in the merge');
  expect(git(root, 'show', 'main:base.txt')).toBe('task work');
  expect(git(root, 'show', 'main:later.txt')).toBe('main moved on again');
});

it('refuses to rebase away merge commits, or merges the base in when asked', async () => {
  const { child } = fixtureWithMergeFix();
  const before = git(child, 'rev-parse', 'HEAD');

  await expect(rebaseTask(child, 'main')).rejects.toThrow('merge commits');
  expect(git(child, 'rev-parse', 'HEAD')).toBe(before);

  await rebaseTask(child, 'main', { mayMerge: true });
  expect(git(child, 'merge-base', '--is-ancestor', 'main', 'HEAD')).toBe('');
  expect(git(child, 'show', 'HEAD:fix.txt')).toBe('fixed in the merge');
});
