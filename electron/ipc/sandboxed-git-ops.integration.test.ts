import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MergeConflictsError, rebaseWithoutTodo } from './sandboxed-git-ops.js';

// The rebase the app runs where a Docker agent could write the git dir must
// come out as `git rebase` would, without ever writing a todo list there.

const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempRepo(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'replay-')));
  made.push(dir);
  git(dir, 'init', '-q', '-b', 'main');
  // The replay commits with the repository's identity, as `git rebase` would.
  git(dir, 'config', 'user.name', IDENTITY.GIT_COMMITTER_NAME);
  git(dir, 'config', 'user.email', IDENTITY.GIT_COMMITTER_EMAIL);
  git(dir, 'config', 'commit.gpgSign', 'false');
  return dir;
}

const IDENTITY = {
  GIT_AUTHOR_NAME: 'Ada',
  GIT_AUTHOR_EMAIL: 'ada@example.test',
  GIT_COMMITTER_NAME: 'Ada',
  GIT_COMMITTER_EMAIL: 'ada@example.test',
};

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', `core.hooksPath=${os.devNull}`, ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ...IDENTITY, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull },
  });
}

/**
 * Commits `files`, a null content deleting the file, with its own author and
 * date, so a replay must carry them over.
 */
function commit(
  cwd: string,
  message: string,
  files: Record<string, string | null>,
  author = 'Bea <bea@example.test>',
): void {
  for (const [name, content] of Object.entries(files)) {
    if (content === null) git(cwd, 'rm', '-q', '--', name);
    else {
      fs.writeFileSync(path.join(cwd, name), content);
      git(cwd, 'add', '--', name);
    }
  }
  git(
    cwd,
    'commit',
    '-q',
    '--allow-empty',
    '--cleanup=verbatim',
    `--author=${author}`,
    '--date=@1600000000 +0130',
    '-m',
    message,
  );
}

/** What a rebase must keep of each commit it replays. */
function replayed(cwd: string, range: string): string {
  return git(cwd, 'log', '-z', '--date=raw', '--format=%T %an <%ae> %ad%n%B', range);
}

describe.skipIf(process.platform === 'win32')('rebaseWithoutTodo', () => {
  it('replays commits as git rebase does', async () => {
    // Lines apart, so that changes to neighbouring lines merge cleanly.
    const lines = (...l: string[]) => `${l.join('\n-\n')}\n`;
    const repo = tempRepo();
    commit(repo, 'base', { 'f.txt': lines('a', 'b', 'c', 'd'), 'shared.txt': 'one\n' });
    git(repo, 'checkout', '-q', '-b', 'task');
    commit(repo, 'change b\n\nwith a body\n', { 'f.txt': lines('a', 'B', 'c', 'd') });
    commit(repo, 'started empty', {});
    commit(repo, 'picked upstream too', { 'shared.txt': 'two\n' }, 'Cy <cy@example.test>');
    commit(repo, 'becomes empty', { 'f.txt': lines('a', 'B', 'C', 'd') });
    commit(repo, 'add g', { 'g.txt': 'g\n' });
    // Replayed against its own parent, the second undoes the first.
    commit(repo, 'add h', { 'h.txt': 'h\n' });
    commit(repo, 'remove h', { 'h.txt': null });
    git(repo, 'checkout', '-q', 'main');
    commit(repo, 'change a', { 'f.txt': lines('A', 'b', 'c', 'd') });
    git(repo, 'cherry-pick', 'task~4');
    // Replayed again, the picked commit would now conflict.
    commit(repo, 'change shared', { 'shared.txt': 'three\n' });
    // Changes c as the task does, and d: the same change, but not a cherry-pick.
    commit(repo, 'change c and d', { 'f.txt': lines('A', 'b', 'C', 'D') });
    git(repo, 'branch', 'by-git', 'task');
    git(repo, 'checkout', '-q', 'by-git');
    git(repo, 'rebase', '-q', 'main');
    git(repo, 'checkout', '-q', 'task');

    await rebaseWithoutTodo(repo, 'main');

    expect(replayed(repo, 'main..task')).toBe(replayed(repo, 'main..by-git'));
    expect(git(repo, 'log', '--format=%s', 'main..task').trim().split('\n')).toEqual([
      'remove h',
      'add h',
      'add g',
      'started empty',
      'change b',
    ]);
    expect(fs.existsSync(path.join(repo, 'h.txt'))).toBe(false);
    expect(git(repo, 'symbolic-ref', '--short', 'HEAD').trim()).toBe('task');
    expect(git(repo, 'status', '--porcelain')).toBe('');
    expect(fs.readFileSync(path.join(repo, 'f.txt'), 'utf8')).toBe(lines('A', 'B', 'C', 'D'));
  });

  it('stops on conflicts without changing anything or leaving rebase state', async () => {
    const repo = tempRepo();
    commit(repo, 'base', { 'f.txt': 'a\n' });
    git(repo, 'checkout', '-q', '-b', 'task');
    commit(repo, 'first', { 'other.txt': 'x\n' });
    commit(repo, 'second', { 'f.txt': 'task\n' });
    git(repo, 'checkout', '-q', 'main');
    commit(repo, 'main', { 'f.txt': 'main\n' });
    git(repo, 'checkout', '-q', 'task');
    fs.writeFileSync(path.join(repo, 'untracked.txt'), 'mine\n');
    const before = git(repo, 'rev-parse', 'HEAD');

    const err = await rebaseWithoutTodo(repo, 'main').catch((e: unknown) => e);

    expect(err).toBeInstanceOf(MergeConflictsError);
    expect((err as MergeConflictsError).files).toEqual(['f.txt']);
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(before);
    expect(git(repo, 'status', '--porcelain')).toBe('?? untracked.txt\n');
    expect(fs.readFileSync(path.join(repo, 'f.txt'), 'utf8')).toBe('task\n');
    for (const state of ['rebase-merge', 'rebase-apply', 'sequencer', 'CHERRY_PICK_HEAD'])
      expect(fs.existsSync(path.join(repo, '.git', state)), state).toBe(false);
  });

  it('fast-forwards a branch with nothing of its own, and leaves one that is up to date', async () => {
    const repo = tempRepo();
    commit(repo, 'base', { 'f.txt': 'a\n' });
    git(repo, 'branch', 'task');
    commit(repo, 'main', { 'f.txt': 'main\n' });
    git(repo, 'checkout', '-q', 'task');

    await rebaseWithoutTodo(repo, 'main');
    expect(git(repo, 'rev-parse', 'task')).toBe(git(repo, 'rev-parse', 'main'));
    expect(fs.readFileSync(path.join(repo, 'f.txt'), 'utf8')).toBe('main\n');

    commit(repo, 'task', { 'g.txt': 'g\n' });
    const tip = git(repo, 'rev-parse', 'HEAD');
    await rebaseWithoutTodo(repo, 'main');
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(tip);
  });

  it('refuses to overwrite an untracked file, changing nothing', async () => {
    const repo = tempRepo();
    commit(repo, 'base', { 'f.txt': 'a\n' });
    git(repo, 'checkout', '-q', '-b', 'task');
    commit(repo, 'task', { 'g.txt': 'g\n' });
    git(repo, 'checkout', '-q', 'main');
    commit(repo, 'main adds new.txt', { 'new.txt': 'from main\n' });
    git(repo, 'checkout', '-q', 'task');
    fs.writeFileSync(path.join(repo, 'new.txt'), 'untracked\n');
    const before = git(repo, 'rev-parse', 'HEAD');

    await expect(rebaseWithoutTodo(repo, 'main')).rejects.toThrow(/new\.txt/);

    expect(git(repo, 'rev-parse', 'HEAD')).toBe(before);
    expect(fs.readFileSync(path.join(repo, 'new.txt'), 'utf8')).toBe('untracked\n');
  });
});
