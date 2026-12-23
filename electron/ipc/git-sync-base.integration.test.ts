import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  writeFileSync,
  appendFileSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkMergeStatus, mergeBaseIntoTask, mergeTask, rebaseTask } from './git.js';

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
function fixture(childEdit: { file: string; content: string }) {
  const root = mkdtempSync(join(tmpdir(), 'sync-base-'));
  directories.push(root);
  git(root, 'init', '-b', 'main');
  git(root, 'config', 'user.email', 'test@example.test');
  git(root, 'config', 'user.name', 'Test');
  git(root, 'config', 'commit.gpgsign', 'false');
  appendFileSync(join(root, '.git/info/exclude'), '/.worktrees/\n');
  commit(root, 'base.txt', 'base\n');
  const child = join(root, '.worktrees/child');
  git(root, 'worktree', 'add', '-b', 'child', child);
  commit(child, childEdit.file, childEdit.content);
  commit(root, 'base.txt', 'main moved on\n');
  return { root, child };
}
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe('mergeBaseIntoTask', () => {
  it('merges the base into the task branch and keeps the task commits', async () => {
    const { child } = fixture({ file: 'result.txt', content: 'task work\n' });
    const before = git(child, 'rev-parse', 'HEAD');

    await mergeBaseIntoTask(child, 'main');

    expect(() => git(child, 'merge-base', '--is-ancestor', 'main', 'HEAD')).not.toThrow();
    expect(() => git(child, 'merge-base', '--is-ancestor', before, 'HEAD')).not.toThrow();
    expect(git(child, 'status', '--porcelain')).toBe('');
  });

  it('aborts a conflicting merge and leaves the branch as it was', async () => {
    const { child } = fixture({ file: 'base.txt', content: 'task edit\n' });
    const before = git(child, 'rev-parse', 'HEAD');

    await expect(mergeBaseIntoTask(child, 'main')).rejects.toThrow(
      'Merge stopped on conflicts in base.txt and was undone; the branch is unchanged.',
    );

    expect(git(child, 'rev-parse', 'HEAD')).toBe(before);
    expect(git(child, 'status', '--porcelain')).toBe('');
    expect(existsSync(join(git(child, 'rev-parse', '--git-dir'), 'MERGE_HEAD'))).toBe(false);
  });

  it('names a conflicting file with accents as it is, not quoted', async () => {
    const { root, child } = fixture({ file: 'café.txt', content: 'task\n' });
    commit(root, 'café.txt', 'main\n');

    await expect(mergeBaseIntoTask(child, 'main')).rejects.toThrow(
      'Merge stopped on conflicts in café.txt and was undone; the branch is unchanged.',
    );
  });

  it('keeps uncommitted changes the base does not touch', async () => {
    const { child } = fixture({ file: 'result.txt', content: 'task work\n' });
    writeFileSync(join(child, 'result.txt'), 'still editing\n');

    await mergeBaseIntoTask(child, 'main');

    expect(() => git(child, 'merge-base', '--is-ancestor', 'main', 'HEAD')).not.toThrow();
    expect(readFileSync(join(child, 'result.txt'), 'utf8')).toBe('still editing\n');
    expect(git(child, 'stash', 'list')).toBe('');
  });
});

describe('rebaseTask', () => {
  it('keeps uncommitted changes the base does not touch', async () => {
    const { child } = fixture({ file: 'result.txt', content: 'task work\n' });
    writeFileSync(join(child, 'result.txt'), 'still editing\n');
    writeFileSync(join(child, 'new.txt'), 'untracked\n');

    await rebaseTask(child, 'main');

    expect(() => git(child, 'merge-base', '--is-ancestor', 'main', 'HEAD')).not.toThrow();
    expect(readFileSync(join(child, 'result.txt'), 'utf8')).toBe('still editing\n');
    expect(readFileSync(join(child, 'new.txt'), 'utf8')).toBe('untracked\n');
    expect(git(child, 'stash', 'list')).toBe('');
  });

  it('refuses when uncommitted changes touch files the base changed', async () => {
    const { child } = fixture({ file: 'result.txt', content: 'task work\n' });
    writeFileSync(join(child, 'base.txt'), 'local edit\n');
    const before = git(child, 'rev-parse', 'HEAD');

    await expect(rebaseTask(child, 'main')).rejects.toThrow(
      'Commit or stash your changes to base.txt first: main changed them too.',
    );

    expect(git(child, 'rev-parse', 'HEAD')).toBe(before);
    expect(readFileSync(join(child, 'base.txt'), 'utf8')).toBe('local edit\n');
  });

  it('says the base is gone rather than blaming merge commits', async () => {
    const { child } = fixture({ file: 'result.txt', content: 'task work\n' });
    await expect(rebaseTask(child, 'deleted-base')).rejects.toThrow(
      'The base branch deleted-base was not found.',
    );
  });

  it('names the conflicting files when the rebase stops', async () => {
    const { child } = fixture({ file: 'base.txt', content: 'task edit\n' });
    const before = git(child, 'rev-parse', 'HEAD');

    await expect(rebaseTask(child, 'main')).rejects.toThrow(
      'Rebase stopped on conflicts in base.txt and was undone; the branch is unchanged.',
    );

    expect(git(child, 'rev-parse', 'HEAD')).toBe(before);
    expect(git(child, 'status', '--porcelain')).toBe('');
  });
});

describe('a task whose worktree has unresolved conflicts', () => {
  /** As `git stash pop` leaves them, with no operation in progress. */
  function conflicted() {
    const { root, child } = fixture({ file: 'plan.txt', content: 'plan\n' });
    writeFileSync(join(child, 'plan.txt'), 'set aside\n');
    git(child, 'stash');
    commit(child, 'plan.txt', 'committed\n');
    expect(() => git(child, 'stash', 'pop')).toThrow();
    const state = () => ({
      index: git(child, 'ls-files', '--unmerged'),
      file: readFileSync(join(child, 'plan.txt'), 'utf8'),
    });
    return { root, child, state, before: state() };
  }

  it.each([
    ['merge the base in', mergeBaseIntoTask],
    ['rebase', rebaseTask],
  ])('is not updated, and keeps them: %s', async (_how, update) => {
    const { child, state, before } = conflicted();
    await expect(update(child, 'main')).rejects.toThrow(
      `${child} has unresolved conflicts. Resolve them first.`,
    );
    expect(state()).toEqual(before);
  });

  it('is merged, and keeps them', async () => {
    const { root, child, state, before } = conflicted();
    await mergeTask(root, 'child', false, null, false, 'main', child);
    expect(git(root, 'show', 'main:plan.txt')).toBe('committed');
    expect(state()).toEqual(before);
  });
});

describe('checkMergeStatus', () => {
  it('lists uncommitted files the base changed too', async () => {
    const { child } = fixture({ file: 'result.txt', content: 'task work\n' });
    writeFileSync(join(child, 'base.txt'), 'local edit\n');
    writeFileSync(join(child, 'result.txt'), 'still editing\n');

    const status = await checkMergeStatus(child, 'main');

    expect(status.uncommitted_overlap).toEqual(['base.txt']);
  });

  it('lists files with accents once, under their own names', async () => {
    const { root, child } = fixture({ file: 'café.txt', content: 'task\n' });
    commit(child, 'naïve.txt', 'same\n');
    commit(root, 'café.txt', 'main\n');
    // Another file in the commit, so --cherry-pick does not drop it as a copy of the task's.
    writeFileSync(join(root, 'other.txt'), 'other\n');
    commit(root, 'naïve.txt', 'same\n');

    const status = await checkMergeStatus(child, 'main');

    expect(status.conflicting_files).toEqual(['café.txt']);
    expect(status.overlapping_files).toEqual(['naïve.txt']);
  });
});
