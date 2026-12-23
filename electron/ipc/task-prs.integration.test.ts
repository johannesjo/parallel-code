// Integration test against real git: whether a merged PR is a task's own
// depends on how its branch came to hold the PR head, which only a real commit
// graph tells. GitHub's answers are mocked.
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const { mockListOpenPrUrls, mockFetchPrHead } = vi.hoisted(() => ({
  mockListOpenPrUrls: vi.fn(),
  mockFetchPrHead: vi.fn(),
}));

vi.mock('./pr-checks.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./pr-checks.js')>()),
  listOpenPrUrlsForBranch: mockListOpenPrUrls,
  fetchPrHead: mockFetchPrHead,
}));

import { detectTaskPrs } from './task-prs.js';

const PR_URL = 'https://github.com/a/b/pull/9';
let base: string;

function run(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
}

function commit(cwd: string, message: string): void {
  run(cwd, ['commit', '--allow-empty', '-m', message]);
}

beforeAll(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'task-prs-it-'));
});

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  mockListOpenPrUrls.mockResolvedValue([]);
});

/** A repository on main, pushed to its origin. */
function repository(): string {
  const dir = fs.mkdtempSync(path.join(base, 'case-'));
  const origin = path.join(dir, 'origin.git');
  const root = path.join(dir, 'repo');
  run(dir, ['init', '--bare', '-b', 'main', origin]);
  run(dir, ['init', '-b', 'main', root]);
  run(root, ['config', 'user.email', 'test@test.local']);
  run(root, ['config', 'user.name', 'Test']);
  run(root, ['config', 'commit.gpgsign', 'false']);
  commit(root, 'initial');
  run(root, ['remote', 'add', 'origin', origin]);
  run(root, ['push', '-u', 'origin', 'main']);
  return root;
}

/** A task worktree on `branch`, created from main, with a commit of its own pushed as `pushedAs`. */
function task(root: string, branch: string, pushedAs: string): string {
  const worktree = path.join(root, '.worktrees', branch.replace('/', '-'));
  run(root, ['worktree', 'add', '-b', branch, worktree, 'main']);
  commit(worktree, `${branch} work`);
  run(worktree, ['push', '-u', 'origin', `HEAD:refs/heads/${pushedAs}`]);
  return worktree;
}

/** Merges the task's PR into main as GitHub does, pushes main, and returns the PR as `gh` sees it. */
function mergePr(root: string, worktree: string, name: string, squash = false) {
  const headRefOid = run(worktree, ['rev-parse', 'HEAD']);
  if (squash) {
    run(root, ['merge', '--squash', headRefOid]);
    commit(root, `Squashed pull request #9 from ${name}`);
  } else {
    run(root, ['merge', '--no-ff', '-m', `Merge pull request #9 from ${name}`, headRefOid]);
  }
  run(root, ['push', 'origin', 'main']);
  return {
    state: 'MERGED',
    headRefOid,
    headRefName: name,
    mergeCommitOid: run(root, ['rev-parse', 'main']),
  };
}

it.each([
  ['a merge commit', false],
  ['a squash merge', true],
])('adopts the printed PR of the task, merged with %s', async (_, squash) => {
  const root = repository();
  const worktree = task(root, 'task/x', 'fix/x');
  mockFetchPrHead.mockResolvedValue(mergePr(root, worktree, 'fix/x', squash));

  await expect(
    detectTaskPrs(worktree, 'task/x', { printedPrUrl: PR_URL, baseBranch: 'main' }),
  ).resolves.toEqual({ url: PR_URL, extras: [] });
});

it('still adopts it after the task merged main back in and went on', async () => {
  const root = repository();
  const worktree = task(root, 'task/x', 'fix/x');
  mockFetchPrHead.mockResolvedValue(mergePr(root, worktree, 'fix/x'));
  commit(root, 'someone else’s work');
  commit(worktree, 'follow-up');
  run(worktree, ['merge', '--no-ff', '-m', 'Merge main', 'main']);

  await expect(
    detectTaskPrs(worktree, 'task/x', { printedPrUrl: PR_URL, baseBranch: 'main' }),
  ).resolves.toEqual({ url: PR_URL, extras: [] });
});

// The new task holds the older PR's head and its merge commit, both through main.
it('ignores a merged PR whose link a task created after the merge printed', async () => {
  const root = repository();
  const earlier = task(root, 'task/earlier', 'fix/earlier');
  mockFetchPrHead.mockResolvedValue(mergePr(root, earlier, 'fix/earlier'));
  run(root, ['worktree', 'remove', '--force', earlier]);
  run(root, ['branch', '-D', 'task/earlier']);
  run(root, ['push', 'origin', ':refs/heads/fix/earlier']);
  const worktree = task(root, 'task/x', 'fix/x');

  await expect(
    detectTaskPrs(worktree, 'task/x', { printedPrUrl: PR_URL, baseBranch: 'main' }),
  ).resolves.toEqual({ url: null, extras: [] });
});
