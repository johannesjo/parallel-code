import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getBranchCommits, getChangedFiles, getWorktreeStatus } from './git.js';

// Records the arguments of every git command; each still runs for real.
const gitCalls = vi.hoisted((): string[][] => []);
vi.mock('./git-exec.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./git-exec.js')>();
  const exec = ((cmd: string, args: string[], opts: unknown) => {
    if (cmd === 'git') gitCalls.push(args);
    return (real.exec as unknown as (...a: unknown[]) => unknown)(cmd, args, opts);
  }) as typeof real.exec;
  return { ...real, exec };
});

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function commitFile(cwd: string, file: string, content: string): string {
  fs.writeFileSync(path.join(cwd, file), content);
  git(cwd, 'add', file);
  git(cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', file);
  return git(cwd, 'rev-parse', 'HEAD');
}

/** A task's worktree on a new branch from main, with an edit and a new file not committed. */
function taskWorktree(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-task-reads-'));
  dirs.push(root);
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  commitFile(repo, 'readme.txt', 'one\n');
  const worktree = path.join(root, 'task');
  git(repo, 'worktree', 'add', '-q', '-b', 'task', worktree);
  fs.writeFileSync(path.join(worktree, 'readme.txt'), 'one\ntwo\n');
  fs.writeFileSync(path.join(worktree, 'notes.txt'), 'new\n');
  return worktree;
}

const called = (cmd: string, ...rest: string[]) =>
  gitCalls.filter((args) => args[0] === cmd && rest.every((arg, i) => args[i + 1] === arg));

const UNCOMMITTED = [
  { path: 'notes.txt', lines_added: 1, lines_removed: 0, status: '?', committed: false },
  { path: 'readme.txt', lines_added: 1, lines_removed: 0, status: 'M', committed: false },
];

// Startup reads every task's status, changes and commits at once, and most
// tasks have no commits yet: their history needs no reading.
describe('reads of a task without commits of its own', () => {
  it('reports its status without reading its head again or its history', async () => {
    const worktree = taskWorktree();
    gitCalls.length = 0;

    expect(await getWorktreeStatus(worktree, 'main')).toMatchObject({
      has_committed_changes: false,
      has_uncommitted_changes: true,
      current_branch: 'task',
      lines_added: 0,
      lines_removed: 0,
    });
    expect([...called('rev-parse', 'HEAD'), ...called('log'), ...called('diff-tree')]).toEqual([]);
  });

  it('lists its changed files with one diff', async () => {
    const worktree = taskWorktree();
    gitCalls.length = 0;

    const files = await getChangedFiles(worktree, 'main');
    expect([...files].sort((a, b) => a.path.localeCompare(b.path))).toEqual(UNCOMMITTED);
    expect(gitCalls.filter((args) => args.includes('diff'))).toHaveLength(1);
  });

  it('lists no commits without reading the log', async () => {
    const worktree = taskWorktree();
    gitCalls.length = 0;

    expect(await getBranchCommits(worktree, 'main')).toEqual([]);
    expect(called('log')).toEqual([]);
  });
});

describe('reads of a task with a commit', () => {
  it('reports the commit in its status, changed files and commits', async () => {
    const worktree = taskWorktree();
    const head = commitFile(worktree, 'feature.txt', 'a\nb\n');

    expect(await getWorktreeStatus(worktree, 'main')).toMatchObject({
      has_committed_changes: true,
      head_sha: head,
      lines_added: 2,
      lines_removed: 0,
    });
    const files = await getChangedFiles(worktree, 'main');
    expect([...files].sort((a, b) => a.path.localeCompare(b.path))).toEqual([
      { path: 'feature.txt', lines_added: 2, lines_removed: 0, status: 'A', committed: true },
      ...UNCOMMITTED,
    ]);
    expect(await getBranchCommits(worktree, 'main')).toEqual([
      { hash: head, message: 'feature.txt' },
    ]);
  });
});

describe('reads of a task whose commits landed on main', () => {
  it('reports no committed work once main has its commit', async () => {
    const worktree = taskWorktree();
    const repo = path.join(path.dirname(worktree), 'repo');
    commitFile(worktree, 'feature.txt', 'a\nb\n');
    git(repo, 'merge', '-q', '--ff-only', 'task');
    commitFile(repo, 'later.txt', 'later\n');

    expect(await getWorktreeStatus(worktree, 'main')).toMatchObject({
      has_committed_changes: false,
      has_uncommitted_changes: true,
      lines_added: 0,
      lines_removed: 0,
    });
    const files = await getChangedFiles(worktree, 'main');
    expect([...files].sort((a, b) => a.path.localeCompare(b.path))).toEqual(UNCOMMITTED);
    expect(await getBranchCommits(worktree, 'main')).toEqual([]);
  });
});
