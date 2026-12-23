// Integration tests against real git for landing a sub-task. Mostly "Keep
// original commit times when merging": the commits the coordinator adds first,
// for uncommitted work and to take its instructions out again, get the newest
// author date among the sub-task's own commits.
import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setKeepCommitTimes } from '../ipc/commit-times.js';
import { loadSandboxedWorktrees, markSandboxedWorktree } from '../ipc/sandboxed-worktrees.js';
import { CoordinatorLanding, type LandingHost } from './coordinator/landing.js';
import type { CoordinatorNotifications } from './coordinator/notifications.js';
import { injectSubTaskPreamble } from './preamble.js';
import type { CoordinatedTask, CoordinatorState } from './types.js';

const FIRST = '2026-03-02T09:15:00+01:00';
const NEWEST = '2026-03-04T23:30:00-05:00';
const MOVED = '2026-03-09T08:00:00+01:00';
const EPOCH = 1;

const directories: string[] = [];

function tempDir(): string {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'landing-times-')));
  directories.push(directory);
  return directory;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function commit(cwd: string, file: string, written: string): void {
  writeFileSync(join(cwd, file), `${file}\n`);
  git(cwd, 'add', '.');
  execFileSync('git', ['commit', '-q', `--date=${written}`, '-m', file], {
    cwd,
    env: { ...process.env, GIT_COMMITTER_DATE: written },
  });
}

/** A coordinator on `main` with one sub-task, in a worktree of its own and without commits. */
function fixture(verifyCommand = 'git --version') {
  const root = tempDir();
  git(root, 'init', '-b', 'main');
  git(root, 'config', 'user.email', 'test@example.test');
  git(root, 'config', 'user.name', 'Test');
  git(root, 'config', 'commit.gpgsign', 'false');
  appendFileSync(join(root, '.git/info/exclude'), '/.worktrees/\n');
  commit(root, 'base.txt', FIRST);
  const child = join(root, '.worktrees/child');
  git(root, 'worktree', 'add', '-b', 'child', child);

  const task: CoordinatedTask = {
    id: 'child-1',
    name: 'Child',
    projectId: 'project-1',
    projectRoot: root,
    branchName: 'child',
    baseBranch: 'main',
    worktreePath: child,
    agentId: 'agent-1',
    coordinatorTaskId: 'coordinator-1',
    status: 'idle',
    exitCode: null,
  };
  const coordinator: CoordinatorState = {
    taskId: 'coordinator-1',
    lifecycle: 'ready',
    projectId: 'project-1',
    projectRoot: root,
    mcpServerInfo: null,
    spawnDefaults: { command: 'codex', args: [], skipArgs: [] },
    pendingNotifications: [],
    stagedBatches: new Map(),
    ackedBatchIds: [],
    restageTimer: null,
    propagateSkipPermissions: false,
    // Has the sub-task rebased and checked before it is merged.
    verifyCommand,
    mcpJsonPath: '',
    createdMcpJson: false,
  };
  const cleanUp = vi.fn(async () => undefined);
  const host: LandingHost = {
    tasks: new Map([[task.id, task]]),
    coordinators: new Map([[coordinator.taskId, coordinator]]),
    // Used only when the user merges the sub-task in the app.
    notifications: {} as CoordinatorNotifications,
    assertOrchestrationEnabled: () => undefined,
    cleanupLandedTaskResources: cleanUp,
    cleanupTask: async () => undefined,
    notifyRenderer: () => undefined,
  };
  return { root, child, cleanUp, landing: new CoordinatorLanding(host) };
}

/** `subject|author date|committer date` of each commit in `range`, oldest first. */
function times(cwd: string, range: string): string[] {
  return git(cwd, 'log', '--reverse', '--format=%s|%aI|%cI', range).split('\n');
}

beforeEach(() => {
  loadSandboxedWorktrees(join(tempDir(), 'sandboxed-worktrees.json'), null);
  setKeepCommitTimes(true);
});

afterEach(() => {
  setKeepCommitTimes(false);
  loadSandboxedWorktrees(join(tempDir(), 'sandboxed-worktrees.json'), null);
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

// A Docker sub-task's folder has its own way to rebase.
const FOLDERS = process.platform === 'win32' ? ['normal'] : ['normal', 'sandboxed'];

it.each(FOLDERS)('dates uncommitted work by the newest commit (%s folder)', async (folder) => {
  const { root, child, landing } = fixture();
  if (folder === 'sandboxed') markSandboxedWorktree(child);
  commit(child, 'newest.txt', NEWEST);
  commit(child, 'first.txt', FIRST);
  writeFileSync(join(child, 'open.txt'), 'not committed\n');
  commit(root, 'moved.txt', MOVED);
  const moved = git(root, 'rev-parse', 'main');

  await landing.mergeTaskUnchecked('child-1', undefined, EPOCH);

  expect(times(root, `${moved}..main`)).toEqual([
    `newest.txt|${NEWEST}|${NEWEST}`,
    `first.txt|${FIRST}|${FIRST}`,
    `WIP: auto-commit before merge|${NEWEST}|${NEWEST}`,
  ]);
  expect(git(root, 'show', 'main:open.txt')).toBe('not committed');
});

it('dates the commit that takes out its instructions by the newest commit', async () => {
  const { root, child, landing } = fixture();
  await injectSubTaskPreamble({ worktreePath: child, agentCommand: 'codex', queue: new Map() });
  commit(child, 'newest.txt', NEWEST);
  expect(git(child, 'ls-files', 'AGENTS.md')).toBe('AGENTS.md');
  commit(child, 'first.txt', FIRST);
  commit(root, 'moved.txt', MOVED);
  const moved = git(root, 'rev-parse', 'main');

  await landing.landSelfUnchecked(
    'child-1',
    { verification: { checks: [{ name: 'tests', command: 'npm test', result: 'passed' }] } },
    EPOCH,
  );

  expect(times(root, `${moved}..main`)).toEqual([
    `newest.txt|${NEWEST}|${NEWEST}`,
    `first.txt|${FIRST}|${FIRST}`,
    `Remove Parallel Code sub-task preamble|${NEWEST}|${NEWEST}`,
  ]);
  expect(git(root, 'ls-files', 'AGENTS.md')).toBe('');
});

it('dates uncommitted work by the time of the merge when the sub-task has no commit', async () => {
  const { root, child, landing } = fixture();
  writeFileSync(join(child, 'open.txt'), 'not committed\n');
  commit(root, 'moved.txt', MOVED);
  const started = Math.floor(Date.now() / 1000) * 1000;

  await landing.mergeTaskUnchecked('child-1', { squash: true, message: 'Land it' }, EPOCH);

  const [written, applied] = git(root, 'log', '-1', '--format=%aI %cI', 'main').split(' ');
  expect(git(root, 'log', '-1', '--format=%s', 'main')).toBe('Land it');
  expect(Date.parse(written)).toBeGreaterThanOrEqual(started);
  expect(applied).toBe(written);
});

it.each(['commits', 'ignores'])('lands again once the agent %s a late file', async (what) => {
  // A check that leaves a file behind, the same one each time.
  const { root, child, cleanUp, landing } = fixture('git archive --output=late.tar start');
  git(root, 'tag', 'start');
  commit(child, 'first.txt', FIRST);
  const land = () =>
    landing.landSelfUnchecked(
      'child-1',
      { verification: { checks: [{ name: 'tests', command: 'npm test', result: 'passed' }] } },
      EPOCH,
    );

  await expect(land()).rejects.toThrow(/^Merged into main\. .*\(late\.tar\)/);

  expect(git(root, 'show', 'main:first.txt')).toBe('first.txt');
  expect(existsSync(join(child, 'late.tar'))).toBe(true);
  expect(cleanUp).not.toHaveBeenCalled();

  if (what === 'ignores') writeFileSync(join(child, '.gitignore'), 'late.tar\n');
  git(child, 'add', '.');
  git(child, 'commit', '-q', '-m', what);
  await land();

  const landed = git(root, 'ls-tree', '--name-only', 'main').split('\n');
  expect(landed).toContain(what === 'commits' ? 'late.tar' : '.gitignore');
  expect(cleanUp).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'child-1' }),
    expect.objectContaining({ mergedHead: git(child, 'rev-parse', 'HEAD') }),
  );
});
