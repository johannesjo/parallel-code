// Integration test against real git. Its aliases stand in for what it can wait
// for: they run a shell command, as a hook does.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import {
  dropDriverFiles,
  dropLeftLocks,
  GitStoppedError,
  runGit,
  writingSince,
} from './git-exec.js';
import { createRepo, git, isAlive, tempFolder, write } from './merge-test-helpers.js';
import { forgetSandboxedWorktree, markSandboxedCheckout } from './sandboxed-worktrees.js';

vi.setConfig({ testTimeout: 30_000 });

// Windows ends git without asking, and its shell has process ids of its own.
const describeOnPosix = describe.skipIf(process.platform === 'win32');

let base: string;
let repo: string;
beforeAll(() => {
  base = tempFolder('run-git-it-');
  repo = path.join(base, 'repo');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
});
afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

const shell = (script: string) => ['-c', `alias.run-shell=!${script}`, 'run-shell'];

/** A shell command that notes its process in `file`, and then waits longer than any test. */
const hang = (file: string) => `echo $$ > ${file}; exec sleep 300`;

/** The process a command has noted in `file`. */
const noted = (file: string) =>
  vi.waitFor(
    () => {
      const pid = Number(fs.readFileSync(path.join(repo, file), 'utf8'));
      expect(pid).toBeGreaterThan(0);
      return pid;
    },
    { timeout: 10_000, interval: 10 },
  );

describe('runGit', () => {
  it('gives git its input, and returns what it printed', async () => {
    const args = ['hash-object', '--stdin'];
    const { stdout } = await runGit(args, { cwd: repo, input: 'grüße\n' });
    expect(stdout).toBe('2f14a913aa8fad37b6ed19148d25b34e0c611ef3\n');
    // Without any, git does not wait for the app's own.
    const empty = await runGit(args, { cwd: repo });
    expect(empty.stdout).toBe('e69de29bb2d1d6434b8b29ae775ad8c2e48c5391\n');
  });

  it('rejects as exec does', async () => {
    const failed = runGit(['rev-parse', '--verify', 'nowhere'], { cwd: repo });
    await expect(failed).rejects.toMatchObject({
      message: expect.stringMatching(/^Command failed: git rev-parse --verify nowhere\nfatal: /),
      stderr: 'fatal: Needed a single revision\n',
      code: 128,
    });
    await expect(runGit(['status'], { cwd: path.join(base, 'away') })).rejects.toThrow('ENOENT');
  });
});

describeOnPosix.concurrent('runGit, when git does not end', () => {
  it('stops it when the time is up, and says what it printed last', async () => {
    const script = `echo 'Checking 12 files' >&2; printf '\\033[2mwaiting for the server\\033[0m' >&2; ${hang('limit')}`;
    const stopped = runGit(shell(script), { cwd: repo, timeoutMs: 2_000 }).catch((err) => err);
    const pid = await noted('limit');
    expect(isAlive(pid)).toBe(true);
    const err = await stopped;
    expect(err).toBeInstanceOf(GitStoppedError);
    expect(err).toMatchObject({
      reason: 'timed out',
      message: expect.stringMatching(
        /^Git did not finish within 2 s and was stopped\. .* The last output was: waiting for the server$/,
      ),
    });
    expect(isAlive(pid)).toBe(false);
  });

  it('stops it when it is told to', async () => {
    const cancel = new AbortController();
    const options = { cwd: repo, signal: cancel.signal };
    const stopped = runGit(shell(hang('cancel')), options).catch((err) => err);
    const pid = await noted('cancel');
    cancel.abort();
    expect(await stopped).toMatchObject({ reason: 'cancelled', message: 'Cancelled.' });
    expect(isAlive(pid)).toBe(false);
    // And does not start it after that.
    await expect(runGit(shell('touch started'), options)).rejects.toThrow('Cancelled.');
    expect(fs.existsSync(path.join(repo, 'started'))).toBe(false);
  });

  it('kills what does not listen', async () => {
    const cancel = new AbortController();
    const script = "trap '' TERM; echo $$ > deaf; while :; do sleep 0.1; done";
    const options = { cwd: repo, signal: cancel.signal };
    const stopped = runGit(shell(script), options).catch((err) => err);
    const pid = await noted('deaf');
    cancel.abort();
    expect(await stopped).toMatchObject({ reason: 'cancelled' });
    expect(isAlive(pid)).toBe(false);
  });

  it('removes the locks it leaves, as it may when it has just made them', async () => {
    const { root, worktree } = createRepo(base);
    const locks = [
      ...['worktrees/a/index.lock', 'worktrees/a/ORIG_HEAD.lock', 'packed-refs.lock'],
      // Of the branch it commits to, and of the stash it makes.
      ...['refs/heads/task/a.lock', 'refs/stash.lock'],
    ].map((file) => path.join(root, '.git', file));
    const cancel = new AbortController();
    const script = `touch '${locks.join("' '")}'; ${hang(path.join(repo, 'locks'))}`;
    const options = { cwd: worktree, signal: cancel.signal };
    const stopped = runGit(shell(script), options).catch((err) => err);
    await noted('locks');
    cancel.abort();
    expect(await stopped).toMatchObject({ reason: 'cancelled' });
    expect(locks.filter((file) => fs.existsSync(file))).toEqual([]);
  });

  it('stops it when it prints more than fits', async () => {
    const script = `echo $$ > loud; while :; do echo ${'x'.repeat(100)}; done`;
    await expect(runGit(shell(script), { cwd: repo, maxBuffer: 10_000 })).rejects.toThrow(
      'printed more than 10000 characters',
    );
    expect(isAlive(await noted('loud'))).toBe(false);
  });

  it('neither waits for nor stops what a hook left in the background', async () => {
    const started = Date.now();
    const { stdout } = await runGit(shell('sleep 300 & echo $! > job; echo done'), { cwd: repo });
    expect(stdout).toBe('done\n');
    expect(Date.now() - started).toBeLessThan(10_000);
    const pid = await noted('job');
    expect(isAlive(pid)).toBe(true);
    process.kill(pid);
  });
});

// Of what it was writing then, it may have left the beginning.
describeOnPosix('whether git may have been writing files as it ended', () => {
  const stoppedIn = async (cwd: string, file: string) => {
    const cancel = new AbortController();
    const options = { cwd, signal: cancel.signal };
    const stopped = runGit(shell(hang(path.join(repo, file))), options).catch((err) => err);
    await noted(file);
    cancel.abort();
    return writingSince(await stopped);
  };

  it('is told by its lock when it is stopped', async () => {
    const { root, worktree } = createRepo(base);
    for (const [cwd, gitDir] of [
      [root, path.join(root, '.git')],
      [worktree, path.join(root, '.git', 'worktrees', 'a')],
    ]) {
      const name = path.basename(gitDir);
      // As while a hook runs.
      expect(await stoppedIn(cwd, `hook-${name}`)).toBeUndefined();
      write(gitDir, 'index.lock', '');
      expect(await stoppedIn(cwd, `files-${name}`)).toBeLessThan(Date.now());
      // Git writes the index once the files are done.
      write(gitDir, 'index.lock', 'DIRC');
      expect(await stoppedIn(cwd, `index-${name}`)).toBeUndefined();
    }
  });

  it('is not known when something else kills it', async () => {
    const killed = runGit(shell('kill -TERM $PPID; sleep 300'), { cwd: repo });
    expect(writingSince(await killed.catch((err) => err))).toBeLessThan(Date.now());
  });

  it('is in what it says when it fails', async () => {
    const { root } = createRepo(base);
    git(root, 'stash', '-q');
    git(root, 'checkout', '-q', '-b', 'large');
    write(root, 'large.txt', 'some text\n'.repeat(10_000));
    git(root, 'add', 'large.txt');
    git(root, 'commit', '-qm', 'large');
    git(root, 'checkout', '-q', 'dev');
    write(root, 'large.txt', 'mine\n');
    const merge = ['merge', '-q', '--ff-only', 'large'];
    const refused = await runGit(merge, { cwd: root }).catch((err) => err);
    expect(refused.message).toContain('would be overwritten by merge');
    expect(writingSince(refused)).toBeUndefined();
    fs.rmSync(path.join(root, 'large.txt'));

    // As on a full disk: no file can get as large as that.
    const found = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    const lines = ['#!/bin/sh', "trap '' XFSZ", 'ulimit -f 8', `exec "${found}" "$@"`, ''];
    const bin = path.join(base, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'git'), lines.join('\n'), { mode: 0o755 });
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
    const failed = await runGit(merge, { cwd: root, env }).catch((err) => err);
    expect(failed.message).toContain('large.txt');
    expect(fs.statSync(path.join(root, 'large.txt')).size).toBeLessThan(100_000);
    expect(writingSince(failed)).toBeLessThan(Date.now());
  });
});

describe('dropLeftLocks', () => {
  const lock = (file: string, age = 0) => {
    write(path.join(repo, '.git'), file, '');
    const time = new Date(Date.now() - age);
    fs.utimesSync(path.join(repo, '.git', file), time, time);
  };
  const locks = () =>
    fs
      .readdirSync(path.join(repo, '.git'), { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.lock'))
      .map((file) => file.split(path.sep).join('/'))
      .sort();

  it('removes only those a git left that ran since', async () => {
    lock('index.lock');
    lock('HEAD.lock');
    lock('refs/heads/main.lock');
    // Not named, and so perhaps of another git; and one from before.
    lock('refs/heads/other.lock');
    lock('packed-refs.lock', 60_000);
    lock('ORIG_HEAD.lock');
    const dropped = dropLeftLocks(repo, Date.now(), ['refs/heads/main']);
    // One git ends meanwhile, and the next one begins.
    await vi.waitFor(() => expect(locks()).toHaveLength(6));
    await new Promise((resolve) => setTimeout(resolve, 300));
    lock('ORIG_HEAD.lock');
    await dropped;
    expect(locks()).toEqual(['ORIG_HEAD.lock', 'packed-refs.lock', 'refs/heads/other.lock']);
    for (const file of locks()) fs.rmSync(path.join(repo, '.git', file));
  });

  it('leaves the lock of a commit that runs, and those of another checkout', async () => {
    const { root, worktree } = createRepo(base);
    const index = path.join(root, '.git', 'index.lock');
    // `git commit -a` holds it with an index in it while its hooks run.
    fs.writeFileSync(index, 'DIRC');
    await dropLeftLocks(root, Date.now());
    expect(fs.existsSync(index)).toBe(true);
    fs.writeFileSync(index, '');
    await dropLeftLocks(worktree, Date.now());
    expect(fs.existsSync(index)).toBe(true);
    await dropLeftLocks(root, Date.now());
    expect(fs.existsSync(index)).toBe(false);
  });

  it('follows no path to a ref where a Docker agent could write', async () => {
    markSandboxedCheckout(repo);
    try {
      lock('index.lock');
      lock('refs/heads/main.lock');
      await dropLeftLocks(repo, Date.now(), ['refs/heads/main']);
      expect(locks()).toEqual(['refs/heads/main.lock']);
    } finally {
      forgetSandboxedWorktree(repo);
    }
  });
});

it('removes what a git that ran since has left of a merge driver', async () => {
  const files = ['.merge_file_a1B2c3', '.merge_file_from_before', '.merge_file_d4E5f6'];
  for (const file of files) write(repo, file, 'copy\n');
  const before = new Date(Date.now() - 60_000);
  fs.utimesSync(path.join(repo, '.merge_file_d4E5f6'), before, before);
  const folder = path.join(repo, 'folder');
  fs.mkdirSync(folder);
  await dropDriverFiles(folder, Date.now());
  expect(files.filter((file) => fs.existsSync(path.join(repo, file)))).toEqual(files.slice(1));
});
