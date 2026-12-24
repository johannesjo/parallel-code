// Integration test against real git: in-memory merges report conflicts by
// file name, read a failed check as unknown rather than clean, and survive
// paths with spaces and non-ASCII characters.
import { it, expect, beforeAll, afterAll, vi } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { mergeTrees, parseMergeTreeOutput } from './git-merge-tree.js';
import { checkMergeStatus } from './git.js';

// Makes merge-tree fail the way git older than 2.38 does with --write-tree:
// a usage error, exit 129. Every other git call runs for real.
const failMergeTree = vi.hoisted(() => ({ on: false }));
vi.mock('./git-exec.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./git-exec.js')>();
  const runGit: typeof real.runGit = (args, options) => {
    if (!failMergeTree.on || args[0] !== 'merge-tree') return real.runGit(args, options);
    const err = Object.assign(new Error('usage'), {
      code: 129,
      stdout: '',
      stderr: 'usage: git merge-tree <base-tree> <branch1> <branch2>\n',
    });
    return Promise.reject(err);
  };
  return { ...real, runGit };
});

let base: string;

function run(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });
}

function commit(cwd: string, file: string, content: string, message: string): void {
  fs.writeFileSync(path.join(cwd, file), content);
  run(cwd, ['add', '--', file]);
  run(cwd, ['commit', '-m', message]);
}

beforeAll(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-tree-it-'));
});

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

/** A repo on main with a task worktree on task/a. */
function repo(files: Record<string, string>): { root: string; worktree: string } {
  const root = fs.mkdtempSync(path.join(base, 'repo-'));
  run(root, ['init', '-b', 'main']);
  run(root, ['config', 'user.email', 'test@test.local']);
  run(root, ['config', 'user.name', 'Test']);
  run(root, ['config', 'commit.gpgsign', 'false']);
  fs.appendFileSync(path.join(root, '.git', 'info', 'exclude'), '/.worktrees/\n');
  for (const [file, content] of Object.entries(files)) commit(root, file, content, `add ${file}`);
  const worktree = path.join(root, '.worktrees', 'task', 'a');
  run(root, ['worktree', 'add', '-b', 'task/a', worktree]);
  return { root, worktree };
}

it('reports the files both sides changed on the same lines', async () => {
  const { root, worktree } = repo({ 'app.txt': 'one\n', 'other.txt': 'x\n' });
  commit(worktree, 'app.txt', 'task\n', 'task change');
  commit(root, 'app.txt', 'main\n', 'main change');
  commit(root, 'other.txt', 'y\n', 'unrelated main change');

  const result = await mergeTrees(root, 'task/a', 'main');

  expect(result).toMatchObject({ kind: 'conflicts', files: ['app.txt'] });
});

it('reads a clean merge as clean, with the merged tree', async () => {
  const { root, worktree } = repo({ 'app.txt': 'one\n', 'other.txt': 'x\n' });
  commit(worktree, 'app.txt', 'task\n', 'task change');
  commit(root, 'other.txt', 'y\n', 'main change');

  const result = await mergeTrees(root, 'task/a', 'main');

  expect(result.kind).toBe('clean');
  if (result.kind !== 'clean') return;
  expect(run(root, ['show', `${result.tree}:app.txt`])).toBe('task\n');
  expect(run(root, ['show', `${result.tree}:other.txt`])).toBe('y\n');
});

it('keeps paths with spaces and non-ASCII characters intact', async () => {
  const name = 'notes ü 2.txt';
  const { root, worktree } = repo({ [name]: 'one\n' });
  commit(worktree, name, 'task\n', 'task change');
  commit(root, name, 'main\n', 'main change');

  const result = await mergeTrees(root, 'task/a', 'main');

  expect(result).toMatchObject({ kind: 'conflicts', files: [name] });
});

it('does not run merge drivers when only the names count', async () => {
  const { root, worktree } = repo({ 'app.txt': 'one\n', '.gitattributes': '*.txt merge=My.own\n' });
  commit(worktree, 'app.txt', 'task\n', 'task change');
  commit(root, 'app.txt', 'main\n', 'main change');
  const ran = path.join(root, '.git', 'ran');
  run(root, ['config', 'merge.My.own.driver', `echo > '${ran}'`]);

  expect(await mergeTrees(root, 'task/a', 'main', { namesOnly: true })).toMatchObject({
    kind: 'clean',
  });
  expect(fs.existsSync(ran)).toBe(false);
  await mergeTrees(root, 'task/a', 'main');
  expect(fs.existsSync(ran)).toBe(true);
});

it('reports a modify/delete conflict by name', async () => {
  const { root, worktree } = repo({ 'app.txt': 'one\n' });
  commit(worktree, 'app.txt', 'task\n', 'task change');
  run(root, ['rm', '-q', 'app.txt']);
  run(root, ['commit', '-m', 'delete on main']);

  const result = await mergeTrees(root, 'task/a', 'main');

  expect(result).toMatchObject({ kind: 'conflicts', files: ['app.txt'] });
});

it('reads a missing ref as unknown, naming it', async () => {
  const { root } = repo({ 'app.txt': 'one\n' });

  const result = await mergeTrees(root, 'task/a', 'no-such-branch');

  expect(result).toEqual({ kind: 'unknown', reason: 'no-such-branch is not a commit' });
});

it('reads a merge-tree that fails as unknown, never as clean', async () => {
  const { root, worktree } = repo({ 'app.txt': 'one\n' });
  commit(worktree, 'app.txt', 'task\n', 'task change');
  commit(root, 'app.txt', 'main\n', 'main change');
  failMergeTree.on = true;
  try {
    expect(await mergeTrees(root, 'task/a', 'main')).toEqual({
      kind: 'unknown',
      reason: 'this needs Git 2.38 or later',
    });

    const status = await checkMergeStatus(worktree, 'main');
    expect(status.conflicting_files).toEqual([]);
    expect(status.conflicts_unknown).toBe('this needs Git 2.38 or later');
  } finally {
    failMergeTree.on = false;
  }
});

it('reads a base it cannot count commits against as unknown, never as clean', async () => {
  const { worktree } = repo({ 'app.txt': 'one\n' });
  commit(worktree, 'app.txt', 'task\n', 'task change');

  // The base branch was deleted, or never fetched.
  const status = await checkMergeStatus(worktree, 'gone');

  expect(status.conflicting_files).toEqual([]);
  expect(status.conflicts_unknown).toBeDefined();
});

it('reports conflicts through the merge status, with no unknown reason', async () => {
  const { root, worktree } = repo({ 'app.txt': 'one\n' });
  commit(worktree, 'app.txt', 'task\n', 'task change');
  commit(root, 'app.txt', 'main\n', 'main change');

  const status = await checkMergeStatus(worktree, 'main');

  expect(status.conflicting_files).toEqual(['app.txt']);
  expect(status.conflicts_unknown).toBeUndefined();
});

it('parses output that does not start with a tree id as nothing', () => {
  expect(parseMergeTreeOutput('')).toBeNull();
  expect(parseMergeTreeOutput('fatal: something\n')).toBeNull();
  expect(parseMergeTreeOutput(`${'a'.repeat(40)}\0x.txt\0x.txt\0\0info`)).toEqual({
    tree: 'a'.repeat(40),
    files: ['x.txt'],
  });
});
