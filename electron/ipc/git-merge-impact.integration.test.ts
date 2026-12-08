// Integration test against real git: merging task A reports only the
// conflicts it adds to other open tasks, never ones they already have.
import { it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { getMergeImpact } from './git-merge-impact.js';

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
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-impact-it-'));
});

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

const LINES = 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n';

function repo(): { root: string; worktree: (name: string) => string } {
  const root = fs.mkdtempSync(path.join(base, 'repo-'));
  run(root, ['init', '-b', 'main']);
  run(root, ['config', 'user.email', 'test@test.local']);
  run(root, ['config', 'user.name', 'Test']);
  run(root, ['config', 'commit.gpgsign', 'false']);
  fs.appendFileSync(path.join(root, '.git', 'info', 'exclude'), '/.worktrees/\n');
  commit(root, 'app.txt', LINES, 'initial');
  commit(root, 'other.txt', 'x\n', 'other');
  return {
    root,
    worktree: (name) => {
      const dir = path.join(root, '.worktrees', name);
      run(root, ['worktree', 'add', '-b', `task/${name}`, dir]);
      return dir;
    },
  };
}

function check(root: string, candidates: { name: string; dir?: string }[]) {
  return getMergeImpact({
    projectRoot: root,
    branch: 'task/a',
    base: 'main',
    candidates: candidates.map((c) => ({
      taskId: c.name,
      branch: `task/${c.name}`,
      ...(c.dir && { worktreePath: c.dir }),
    })),
  });
}

it('reports nothing for tasks forked from different main commits that touch other files', async () => {
  const { root, worktree } = repo();
  const a = worktree('a');
  commit(root, 'other.txt', 'y\n', 'main moves on');
  const b = worktree('b');
  commit(a, 'app.txt', LINES.replace('two', 'TWO-A'), 'a');
  commit(b, 'other.txt', 'z\n', 'b');

  expect(await check(root, [{ name: 'b', dir: b }])).toEqual({ status: 'ok', impacts: [] });
});

it('reports a conflict B gains on the same lines', async () => {
  const { root, worktree } = repo();
  const a = worktree('a');
  const b = worktree('b');
  commit(a, 'app.txt', LINES.replace('two', 'TWO-A'), 'a');
  commit(b, 'app.txt', LINES.replace('two', 'TWO-B'), 'b');

  expect(await check(root, [{ name: 'b' }])).toEqual({
    status: 'ok',
    impacts: [{ taskId: 'b', newConflicts: ['app.txt'], uncommittedOverlap: [] }],
  });
});

it('reports a file/directory clash B gains, though no path is shared exactly', async () => {
  const { root, worktree } = repo();
  const a = worktree('a');
  const b = worktree('b');
  commit(a, 'lib', 'a file\n', 'a adds a file');
  fs.mkdirSync(path.join(b, 'lib'));
  commit(b, 'lib/x.txt', 'b\n', 'b adds a directory');

  const result = await check(root, [{ name: 'b' }]);
  expect(result.status).toBe('ok');
  expect(result.impacts).toHaveLength(1);
  expect(result.impacts[0]?.newConflicts.length).toBeGreaterThan(0);
});

it('does not blame A for a conflict B already has with the base', async () => {
  const { root, worktree } = repo();
  const a = worktree('a');
  const b = worktree('b');
  commit(root, 'other.txt', 'main\n', 'main changes other');
  commit(b, 'other.txt', 'b\n', 'b changes other');
  commit(a, 'other.txt', 'main\n', 'a matches main there');
  commit(a, 'app.txt', LINES.replace('ten', 'TEN-A'), 'a');
  commit(b, 'app.txt', LINES.replace('one', 'ONE-B'), 'b');

  expect(await check(root, [{ name: 'b' }])).toEqual({ status: 'ok', impacts: [] });
});

it('reads the check as unknown when A itself conflicts with the base', async () => {
  const { root, worktree } = repo();
  const a = worktree('a');
  worktree('b');
  commit(a, 'app.txt', LINES.replace('two', 'TWO-A'), 'a');
  commit(root, 'app.txt', LINES.replace('two', 'TWO-MAIN'), 'main');

  const result = await check(root, [{ name: 'b' }]);
  expect(result.status).toBe('unknown');
  expect(result.reason).toContain('rebase it first');
  expect(result.impacts).toEqual([]);
});

it('reports no conflict for different hunks of the same file', async () => {
  const { root, worktree } = repo();
  const a = worktree('a');
  const b = worktree('b');
  commit(a, 'app.txt', LINES.replace('one', 'ONE-A'), 'a');
  commit(b, 'app.txt', LINES.replace('ten', 'TEN-B'), 'b');

  expect(await check(root, [{ name: 'b' }])).toEqual({ status: 'ok', impacts: [] });
});

it('reports an uncommitted file under a path this task makes a file', async () => {
  const { root, worktree } = repo();
  const a = worktree('a');
  const b = worktree('b');
  commit(a, 'lib', 'a file\n', 'a adds a file');
  fs.mkdirSync(path.join(b, 'lib'));
  fs.writeFileSync(path.join(b, 'lib', 'x.txt'), 'b\n');

  const result = await check(root, [{ name: 'b', dir: b }]);
  expect(result.impacts).toEqual([
    { taskId: 'b', newConflicts: [], uncommittedOverlap: ['lib/x.txt'] },
  ]);
});

it('reports uncommitted overlap as uncommitted only', async () => {
  const { root, worktree } = repo();
  const a = worktree('a');
  const b = worktree('b');
  commit(a, 'app.txt', LINES.replace('two', 'TWO-A'), 'a');
  fs.writeFileSync(path.join(b, 'app.txt'), LINES.replace('two', 'TWO-B'));

  expect(await check(root, [{ name: 'b', dir: b }])).toEqual({
    status: 'ok',
    impacts: [{ taskId: 'b', newConflicts: [], uncommittedOverlap: ['app.txt'] }],
  });
});

it('checks a pull request merge against origin’s copy of the base', async () => {
  const { root, worktree } = repo();
  const a = worktree('a');
  const b = worktree('b');
  commit(a, 'app.txt', LINES.replace('two', 'TWO-A'), 'a');
  commit(b, 'app.txt', LINES.replace('two', 'TWO-B'), 'b');
  // origin/main still points at the start; main itself moved on in a way that conflicts with A.
  run(root, ['update-ref', 'refs/remotes/origin/main', 'main']);
  commit(root, 'app.txt', LINES.replace('two', 'TWO-MAIN'), 'local main');

  const local = await check(root, [{ name: 'b' }]);
  expect(local.status).toBe('unknown');
  const viaPr = await getMergeImpact({
    projectRoot: root,
    branch: 'task/a',
    base: 'main',
    viaPullRequest: true,
    candidates: [{ taskId: 'b', branch: 'task/b' }],
  });
  expect(viaPr).toEqual({
    status: 'ok',
    impacts: [{ taskId: 'b', newConflicts: ['app.txt'], uncommittedOverlap: [] }],
  });
});

it('reads a task whose branch is gone, or could not be used, as unchecked rather than clean', async () => {
  const { root, worktree } = repo();
  const a = worktree('a');
  commit(a, 'app.txt', LINES.replace('two', 'TWO-A'), 'a');

  expect(
    await getMergeImpact({
      projectRoot: root,
      branch: 'task/a',
      base: 'main',
      candidates: [
        { taskId: 'gone', branch: 'task/gone' },
        { taskId: 'odd', branch: '', unusable: 'its branch name could not be used' },
      ],
    }),
  ).toEqual({
    status: 'ok',
    impacts: [
      {
        taskId: 'gone',
        newConflicts: [],
        uncommittedOverlap: [],
        unknown: 'task/gone is not a commit',
      },
      {
        taskId: 'odd',
        newConflicts: [],
        uncommittedOverlap: [],
        unknown: 'its branch name could not be used',
      },
    ],
  });
});
