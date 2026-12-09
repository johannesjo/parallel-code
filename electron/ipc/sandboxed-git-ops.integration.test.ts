import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MergeConflictsError, mergeWithoutStash, rebaseWithoutTodo } from './sandboxed-git-ops.js';

// The rebase and merge the app runs where a Docker agent could write the git
// dir must come out as `git rebase` and `git merge` would, without ever writing
// a todo list there or stashing.

const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'replay-')));
  made.push(dir);
  return dir;
}

function tempRepo(): string {
  const dir = tempDir();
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
  return gitWithInput(cwd, '', ...args);
}

function gitWithInput(cwd: string, input: string | Buffer, ...args: string[]): string {
  return execFileSync('git', ['-c', `core.hooksPath=${os.devNull}`, ...args], {
    cwd,
    encoding: 'utf8',
    input,
    maxBuffer: 16 * 1024 * 1024,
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

function subjects(cwd: string, range: string): string[] {
  return git(cwd, 'log', '--format=%s', range).trim().split('\n');
}

/** Rebases a copy of `task` onto `main` with git itself, as branch `by-git`. */
function rebaseByGit(cwd: string): void {
  git(cwd, 'branch', 'by-git', 'task');
  git(cwd, 'checkout', '-q', 'by-git');
  git(cwd, 'rebase', '-q', 'main');
  git(cwd, 'checkout', '-q', 'task');
}

/** A task branch and main, each with a commit since `base`; main changes f.txt. */
function diverged(): string {
  const repo = tempRepo();
  commit(repo, 'base', { 'f.txt': 'a\n' });
  git(repo, 'checkout', '-q', '-b', 'task');
  commit(repo, 'task', { 'g.txt': 'g\n' });
  git(repo, 'checkout', '-q', 'main');
  commit(repo, 'main', { 'f.txt': 'main\n' });
  git(repo, 'checkout', '-q', 'task');
  return repo;
}

/** Commits what is staged with `message` as it is, which `git commit` would tidy. */
function commitAsIs(cwd: string, message: string | Buffer): void {
  const tree = git(cwd, 'write-tree').trim();
  const id = gitWithInput(cwd, message, 'commit-tree', tree, '-p', 'HEAD', '-F', '-').trim();
  git(cwd, 'update-ref', 'HEAD', id);
}

/** A `gpg.program` that signs anything, so a test can see git asked for a signature. */
function fakeGpg(): string {
  const program = path.join(tempDir(), 'gpg');
  const script = [
    '#!/bin/sh',
    'cat >/dev/null',
    "printf '\\n[GNUPG:] SIG_CREATED D 22 8 00 0 X\\n' >&2",
    "printf '%s\\n' '-----BEGIN PGP SIGNATURE-----' fake '-----END PGP SIGNATURE-----'",
  ];
  fs.writeFileSync(program, `${script.join('\n')}\n`, { mode: 0o755 });
  return program;
}

function signed(cwd: string, range: string): boolean[] {
  return git(cwd, 'log', '--format=%H', range)
    .trim()
    .split('\n')
    .map((id) => git(cwd, 'cat-file', 'commit', id).includes('\ngpgsig '));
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

  it('keeps a commit that started empty though main has an empty commit too', async () => {
    const repo = tempRepo();
    commit(repo, 'base', { 'f.txt': 'a\n' });
    git(repo, 'checkout', '-q', '-b', 'task');
    commit(repo, 'task started empty', {});
    commit(repo, 'task', { 'g.txt': 'g\n' });
    git(repo, 'checkout', '-q', 'main');
    // The same change as the task's empty commit: none.
    commit(repo, 'main started empty', {});
    commit(repo, 'main', { 'f.txt': 'main\n' });
    git(repo, 'checkout', '-q', 'task');
    rebaseByGit(repo);

    await rebaseWithoutTodo(repo, 'main');

    expect(subjects(repo, 'main..task')).toEqual(['task', 'task started empty']);
    expect(replayed(repo, 'main..task')).toBe(replayed(repo, 'main..by-git'));
  });

  it('keeps messages byte for byte: empty, with no final newline, and too long for an argument', async () => {
    const repo = tempRepo();
    commit(repo, 'base', { 'f.txt': 'a\n' });
    git(repo, 'checkout', '-q', '-b', 'task');
    const messages = ['', 'no final newline', `long\n\n${'x'.repeat(300_000)}\n`];
    messages.forEach((message, i) => {
      fs.writeFileSync(path.join(repo, `${i}.txt`), `${i}\n`);
      git(repo, 'add', '--', `${i}.txt`);
      commitAsIs(repo, message);
    });
    git(repo, 'checkout', '-q', 'main');
    commit(repo, 'main', { 'f.txt': 'main\n' });
    git(repo, 'checkout', '-q', 'task');
    rebaseByGit(repo);

    await rebaseWithoutTodo(repo, 'main');

    expect(git(repo, 'log', '--reverse', '-z', '--format=%B', 'main..task').split('\0')).toEqual([
      ...messages,
      '',
    ]);
    expect(replayed(repo, 'main..task')).toBe(replayed(repo, 'main..by-git'));
  });

  it('keeps the text of a commit in another encoding', async () => {
    const repo = tempRepo();
    git(repo, 'config', 'i18n.commitEncoding', 'ISO-8859-1');
    commit(repo, 'base', { 'f.txt': 'a\n' });
    git(repo, 'checkout', '-q', '-b', 'task');
    fs.writeFileSync(path.join(repo, 'g.txt'), 'g\n');
    git(repo, 'add', '--', 'g.txt');
    const tree = git(repo, 'write-tree').trim();
    const parent = git(repo, 'rev-parse', 'HEAD').trim();
    const latin1 = (text: string) => Buffer.from(text, 'latin1');
    const object = Buffer.concat([
      Buffer.from(`tree ${tree}\nparent ${parent}\n`),
      latin1('author Zoë <zoe@example.test> 1600000000 +0000\n'),
      Buffer.from('committer Ada <ada@example.test> 1600000000 +0000\n'),
      Buffer.from('encoding ISO-8859-1\n\n'),
      latin1('Café au lait\n'),
    ]);
    const id = gitWithInput(repo, object, 'hash-object', '-t', 'commit', '-w', '--stdin').trim();
    git(repo, 'update-ref', 'HEAD', id);
    git(repo, 'checkout', '-q', 'main');
    commit(repo, 'main', { 'f.txt': 'main\n' });
    git(repo, 'checkout', '-q', 'task');
    rebaseByGit(repo);

    await rebaseWithoutTodo(repo, 'main');

    const text = (range: string) => git(repo, 'log', '--encoding=UTF-8', '--format=%an %B', range);
    expect(text('main..task')).toBe('Zoë Café au lait\n\n');
    expect(text('main..task')).toBe(text('main..by-git'));
  });

  it('writes an author name stored in Latin-1 without an encoding back in UTF-8', async () => {
    const repo = tempRepo();
    commit(repo, 'base', { 'f.txt': 'a\n' });
    git(repo, 'checkout', '-q', '-b', 'task');
    fs.writeFileSync(path.join(repo, 'g.txt'), 'g\n');
    git(repo, 'add', '--', 'g.txt');
    const tree = git(repo, 'write-tree').trim();
    const parent = git(repo, 'rev-parse', 'HEAD').trim();
    const object = Buffer.concat([
      Buffer.from(`tree ${tree}\nparent ${parent}\n`),
      Buffer.from('author Zoë <zoe@example.test> 1600000000 +0000\n', 'latin1'),
      Buffer.from('committer Ada <ada@example.test> 1600000000 +0000\n\nlatin1 author\n'),
    ]);
    const id = gitWithInput(repo, object, 'hash-object', '-t', 'commit', '-w', '--stdin').trim();
    git(repo, 'update-ref', 'HEAD', id);
    git(repo, 'checkout', '-q', 'main');
    commit(repo, 'main', { 'f.txt': 'main\n' });
    git(repo, 'checkout', '-q', 'task');

    await rebaseWithoutTodo(repo, 'main');

    expect(git(repo, 'log', '-1', '--format=%an <%ae> %ad|%s', '--date=raw', 'task')).toBe(
      'Zoë <zoe@example.test> 1600000000 +0000|latin1 author\n',
    );
  });

  it('moves a file whose timestamp changed but not its content', async () => {
    const repo = diverged();
    const past = new Date('2001-01-01T00:00:00Z');
    fs.utimesSync(path.join(repo, 'f.txt'), past, past);

    await rebaseWithoutTodo(repo, 'main');

    expect(fs.readFileSync(path.join(repo, 'f.txt'), 'utf8')).toBe('main\n');
    expect(git(repo, 'status', '--porcelain')).toBe('');
  });

  it('signs the commits it writes when commit.gpgSign is set, as git rebase does', async () => {
    const repo = diverged();
    commit(repo, 'task again', { 'h.txt': 'h\n' });
    git(repo, 'config', 'gpg.program', fakeGpg());
    git(repo, 'config', 'commit.gpgSign', 'true');
    rebaseByGit(repo);

    await rebaseWithoutTodo(repo, 'main');

    expect(signed(repo, 'main..task')).toEqual([true, true]);
    expect(signed(repo, 'main..by-git')).toEqual([true, true]);
  });

  it('records where HEAD was in ORIG_HEAD, replacing a link there rather than following it', async () => {
    const repo = diverged();
    const before = git(repo, 'rev-parse', 'HEAD');
    const main = git(repo, 'rev-parse', 'main');
    // An agent that can write the git dir could make ORIG_HEAD lead to a branch.
    fs.writeFileSync(path.join(repo, '.git', 'ORIG_HEAD'), 'ref: refs/heads/main\n');

    await rebaseWithoutTodo(repo, 'main');

    expect(git(repo, 'rev-parse', 'ORIG_HEAD')).toBe(before);
    expect(git(repo, 'rev-parse', 'main')).toBe(main);
  });

  it('puts the files back when it cannot move the branch', async () => {
    const repo = diverged();
    const before = git(repo, 'rev-parse', 'HEAD');
    fs.writeFileSync(path.join(repo, '.git', 'refs', 'heads', 'task.lock'), '');

    await expect(rebaseWithoutTodo(repo, 'main')).rejects.toThrow(/task\.lock/);

    expect(git(repo, 'rev-parse', 'HEAD')).toBe(before);
    expect(fs.readFileSync(path.join(repo, 'f.txt'), 'utf8')).toBe('a\n');
    expect(git(repo, 'status', '--porcelain')).toBe('');
  });
});

describe.skipIf(process.platform === 'win32')('mergeWithoutStash', () => {
  it('writes the merge commit git merge writes, signed and recorded in ORIG_HEAD', async () => {
    const repo = diverged();
    git(repo, 'checkout', '-q', 'main');
    git(repo, 'config', 'gpg.program', fakeGpg());
    git(repo, 'config', 'commit.gpgSign', 'true');
    git(repo, 'branch', 'by-git');
    git(repo, 'checkout', '-q', 'by-git');
    git(repo, 'merge', '-q', '--no-edit', 'task');
    git(repo, 'checkout', '-q', 'main');
    const before = git(repo, 'rev-parse', 'HEAD').trim();
    const task = git(repo, 'rev-parse', 'task').trim();

    await mergeWithoutStash(repo, 'task', 'merge');

    expect(git(repo, 'log', '-1', '--format=%P%n%B', 'main')).toBe(
      `${before} ${task}\nMerge branch 'task' into main\n\n`,
    );
    expect(git(repo, 'rev-parse', 'main^{tree}')).toBe(git(repo, 'rev-parse', 'by-git^{tree}'));
    expect(signed(repo, 'main^!')).toEqual([true]);
    expect(git(repo, 'rev-parse', 'ORIG_HEAD').trim()).toBe(before);
    expect(git(repo, 'status', '--porcelain')).toBe('');
  });

  it('squashes into a checkout whose file changed its timestamp but not its content', async () => {
    const repo = tempRepo();
    commit(repo, 'base', { 'f.txt': 'a\n', 'g.txt': 'g\n' });
    git(repo, 'checkout', '-q', '-b', 'task');
    commit(repo, 'task', { 'f.txt': 'task\n' });
    git(repo, 'checkout', '-q', 'main');
    commit(repo, 'main', { 'g.txt': 'main\n' });
    const past = new Date('2001-01-01T00:00:00Z');
    fs.utimesSync(path.join(repo, 'f.txt'), past, past);

    await mergeWithoutStash(repo, 'task', 'squash');

    expect(git(repo, 'status', '--porcelain')).toBe('M  f.txt\n');
    expect(fs.readFileSync(path.join(repo, 'f.txt'), 'utf8')).toBe('task\n');
  });
});
