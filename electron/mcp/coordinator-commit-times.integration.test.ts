// Integration tests against real git for landing a sub-task. Mostly "Keep
// original commit times when merging": the commits the coordinator adds first,
// for uncommitted work and to take its instructions out again, get the newest
// author date among the sub-task's own commits. Also for what no merge takes along,
// and so must not be deleted with the sub-task's worktree, and for a sub-task that the
// user merges themselves.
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
import { mergeTask } from '../ipc/git.js';
import { loadSandboxedWorktrees, markSandboxedWorktree } from '../ipc/sandboxed-worktrees.js';
import { CoordinatorLanding, type LandingHost } from './coordinator/landing.js';
import type { CoordinatorNotifications } from './coordinator/notifications.js';
import { injectSubTaskPreamble } from './preamble.js';
import type { CoordinatedTask, CoordinatorState, LandSelfInput } from './types.js';

// Landing starts about a hundred git processes, and some of these land three times.
vi.setConfig({ testTimeout: 60_000 });

const FIRST = '2026-03-02T09:15:00+01:00';
const NEWEST = '2026-03-04T23:30:00-05:00';
const MOVED = '2026-03-09T08:00:00+01:00';
const EPOCH = 1;
/** What a sub-task says that lands itself. */
const PASSED: LandSelfInput = {
  verification: { checks: [{ name: 'tests', command: 'npm test', result: 'passed' }] },
};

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

/** A coordinator with one sub-task, in a worktree of its own and without commits. */
function fixture(verifyCommand = 'git --version', baseBranch = 'main') {
  const root = tempDir();
  git(root, 'init', '-b', 'main');
  git(root, 'config', 'user.email', 'test@example.test');
  git(root, 'config', 'user.name', 'Test');
  git(root, 'config', 'commit.gpgsign', 'false');
  appendFileSync(join(root, '.git/info/exclude'), '/.worktrees/\n');
  commit(root, 'base.txt', FIRST);
  const child = join(root, '.worktrees/child');
  if (baseBranch !== 'main') git(root, 'branch', baseBranch);
  git(root, 'worktree', 'add', '-b', 'child', child);

  const task: CoordinatedTask = {
    id: 'child-1',
    name: 'Child',
    projectId: 'project-1',
    projectRoot: root,
    branchName: 'child',
    baseBranch,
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
  const cleanup = vi.fn(async () => undefined);
  const host: LandingHost = {
    tasks: new Map([[task.id, task]]),
    coordinators: new Map([[coordinator.taskId, coordinator]]),
    // Used only when the user merges the sub-task in the app.
    notifications: {
      suppressPendingNotificationForTask: () => undefined,
    } as Partial<CoordinatorNotifications> as CoordinatorNotifications,
    assertOrchestrationEnabled: () => undefined,
    cleanupLandedTaskResources: cleanup,
    cleanupTask: cleanup,
    notifyRenderer: () => undefined,
  };
  return { root, child, task, cleanup, landing: new CoordinatorLanding(host) };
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
const noDocker = process.platform === 'win32';
const FOLDERS = noDocker ? ['normal'] : ['normal', 'sandboxed'];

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

  await landing.landSelfUnchecked('child-1', PASSED, EPOCH);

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

/** The user squashes and merges the sub-task in the Finish dialog, and keeps it open. */
const mergeByUser = (
  { root, child, landing }: ReturnType<typeof fixture>,
  into = 'main',
  /** Runs before another merge can begin. */
  onLanded = () => {},
) =>
  mergeTask(
    ...([root, 'child', true, 'By the user', false, into, child, undefined, false, {}] as const),
    {
      onLanded: async (landed) => {
        onLanded();
        await landing.recordUserMerge('child-1', landed);
      },
    },
  );

it.each(['land_self', 'merge_task'])('%s leaves what the user merges to them', async (tool) => {
  const merged = fixture();
  const { root, child, cleanup, landing } = merged;
  commit(child, 'one.txt', FIRST);
  commit(child, 'two.txt', NEWEST);
  const land = () =>
    tool === 'land_self'
      ? landing.landSelfUnchecked('child-1', PASSED, EPOCH)
      : landing.mergeTaskUnchecked('child-1', { cleanup: true }, EPOCH);
  const head = git(child, 'rev-parse', 'HEAD').slice(0, 7);
  const refused = `The user has merged this task into main, up to commit ${head}, so nothing was merged now.`;

  const merging = mergeByUser(merged);
  await expect(land()).rejects.toThrow(refused);
  await merging;
  await expect(land()).rejects.toThrow(refused);

  expect(git(root, 'log', '--format=%s', 'main')).toBe('By the user\nbase.txt');
  expect(cleanup).not.toHaveBeenCalled();
});

it.each(['land_self', 'merge_task'])(
  '%s changes nothing when the project is another repository than the worktree',
  async (tool) => {
    const { root, child, task, landing } = fixture();
    await injectSubTaskPreamble({ worktreePath: child, agentCommand: 'codex', queue: new Map() });
    commit(child, 'one.txt', FIRST);
    if (tool === 'merge_task') writeFileSync(join(child, 'open.txt'), 'not committed\n');
    // As after the project was linked to another clone, which has a branch of that name.
    task.projectRoot = join(tempDir(), 'clone');
    git(root, 'clone', '-q', '--branch', 'child', root, task.projectRoot);
    git(task.projectRoot, 'checkout', '-q', '-b', 'main', 'origin/main');
    const state = () =>
      [root, child, task.projectRoot].map((cwd) => [
        git(cwd, 'for-each-ref'),
        git(cwd, 'status', '--porcelain'),
      ]);
    const before = state();

    await expect(
      tool === 'land_self'
        ? landing.landSelfUnchecked('child-1', PASSED, EPOCH)
        : landing.mergeTaskUnchecked('child-1', undefined, EPOCH),
    ).rejects.toThrow('belongs to another repository');

    expect(state()).toEqual(before);
  },
);

it('lands what a sub-task did after the user merged it', async () => {
  const merged = fixture();
  const { root, child, cleanup, landing } = merged;
  commit(child, 'one.txt', FIRST);
  await mergeByUser(merged);
  commit(child, 'later.txt', NEWEST);

  await landing.landSelfUnchecked('child-1', PASSED, EPOCH);

  expect(git(root, 'log', '--format=%s', 'main')).toBe('later.txt\nBy the user\nbase.txt');
  expect(cleanup).toHaveBeenCalledOnce();
});

it('lands what a sub-task commits while the user merges it', async () => {
  const merged = fixture();
  const { root, child, cleanup, landing } = merged;
  commit(child, 'one.txt', FIRST);

  const merging = mergeByUser(merged, 'main', () => commit(child, 'later.txt', NEWEST));
  await landing.landSelfUnchecked('child-1', PASSED, EPOCH);
  await merging;

  expect(git(root, 'log', '--format=%s', 'main')).toBe('later.txt\nBy the user\nbase.txt');
  expect(cleanup).toHaveBeenCalledOnce();
});

it('lands on its own base when the user has merged it into another branch', async () => {
  const merged = fixture('git --version', 'parent');
  const { root, child, cleanup, landing } = merged;
  commit(child, 'one.txt', FIRST);
  await mergeByUser(merged);

  await landing.landSelfUnchecked('child-1', PASSED, EPOCH);

  expect(git(root, 'log', '--format=%s', 'main')).toBe('By the user\nbase.txt');
  expect(git(root, 'log', '--format=%s', 'parent')).toBe('one.txt\nbase.txt');
  expect(cleanup).toHaveBeenCalledOnce();
});

it('does not land again when the user has merged it into its base and another branch', async () => {
  const merged = fixture('git --version', 'parent');
  const { root, child, landing } = merged;
  commit(child, 'one.txt', FIRST);
  commit(child, 'two.txt', NEWEST);
  await mergeByUser(merged, 'parent');
  await mergeByUser(merged, 'main');

  await expect(landing.landSelfUnchecked('child-1', PASSED, EPOCH)).rejects.toThrow(
    'The user has merged this task into parent',
  );

  expect(git(root, 'log', '--format=%s', 'parent')).toBe('By the user\nbase.txt');
});

it.each(['commits', 'ignores'])('lands again once the agent %s a late file', async (what) => {
  // A check that leaves a file behind, the same one each time.
  const { root, child, cleanup, landing } = fixture('git archive --output=late.tar start');
  git(root, 'tag', 'start');
  commit(child, 'first.txt', FIRST);
  const land = () => landing.landSelfUnchecked('child-1', PASSED, EPOCH);

  await expect(land()).rejects.toThrow(/^Merged into main\. .*\(late\.tar\)/);

  expect(git(root, 'show', 'main:first.txt')).toBe('first.txt');
  expect(existsSync(join(child, 'late.tar'))).toBe(true);
  expect(cleanup).not.toHaveBeenCalled();

  if (what === 'ignores') writeFileSync(join(child, '.gitignore'), 'late.tar\n');
  git(child, 'add', '.');
  git(child, 'commit', '-q', '-m', what);
  await land();

  const landed = git(root, 'ls-tree', '--name-only', 'main').split('\n');
  expect(landed).toContain(what === 'commits' ? 'late.tar' : '.gitignore');
  expect(cleanup).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'child-1' }),
    expect.objectContaining({ mergedHead: git(child, 'rev-parse', 'HEAD') }),
  );
});

/** A repository with a commit in the sub-task's worktree, in a folder the project ignores, so
 *  that the worktree counts as clean. */
function nestedRepo(root: string, child: string): string {
  appendFileSync(join(root, '.git/info/exclude'), '/tmp/\n');
  const lib = join(child, 'tmp/lib');
  git(root, 'init', '-q', '-b', 'main', lib);
  git(lib, 'config', 'user.email', 'test@example.test');
  git(lib, 'config', 'user.name', 'Test');
  commit(lib, 'lib.txt', FIRST);
  return lib;
}

it('deletes no worktree while a repository inside it has commits of its own', async () => {
  const { root, child, cleanup, landing } = fixture();
  commit(child, 'work.txt', FIRST);
  const lib = nestedRepo(root, child);

  await expect(landing.landSelfUnchecked('child-1', PASSED, EPOCH)).rejects.toThrow('tmp/lib');
  expect(git(root, 'log', '-1', '--format=%s', 'main')).toBe('base.txt');
  await expect(landing.mergeTaskUnchecked('child-1', { cleanup: true }, EPOCH)).rejects.toThrow(
    /^Merged into main, but .* tmp\/lib/,
  );
  expect(git(root, 'show', 'main:work.txt')).toBe('work.txt');
  expect(cleanup).not.toHaveBeenCalled();

  // Files alone do not hold it back: a build can patch a dependency it cloned.
  rmSync(join(lib, '.git'), { recursive: true });
  git(root, 'init', '-q', '-b', 'main', lib);
  await landing.mergeTaskUnchecked('child-1', { cleanup: true }, EPOCH);
  expect(cleanup).toHaveBeenCalledOnce();
});

it('tells a sub-task how to land with work in a repository inside its worktree', async () => {
  const { root, child, cleanup, landing } = fixture();
  commit(child, 'work.txt', FIRST);
  const lib = nestedRepo(root, child);
  writeFileSync(join(lib, 'lib.txt'), 'stashed\n');
  git(lib, 'stash', 'push', '-q');
  const land = () => landing.landSelfUnchecked('child-1', PASSED, EPOCH);

  await expect(land()).rejects.toThrow(
    /in tmp\/lib that are not pushed\. .* you may push there, commit what is stashed, .* leave it/,
  );
  expect(cleanup).not.toHaveBeenCalled();

  git(lib, 'stash', 'pop', '-q');
  git(lib, 'commit', '-qam', 'stashed');
  const remote = join(root, '.git/remote.git');
  git(root, 'init', '-q', '--bare', remote);
  git(lib, 'push', '-q', remote, 'main');
  // A push to a remote without a name leaves no trace, so the agent has to know when to stop.
  await expect(land()).rejects.toThrow(
    /tmp\/lib .* if it is named here again after that, leave it/,
  );
  git(lib, 'remote', 'add', 'origin', remote);
  git(lib, 'push', '-q', 'origin', 'main');
  await land();
  expect(cleanup).toHaveBeenCalledOnce();
});

it.skipIf(noDocker)('has a Docker sub-task delete a repository nobody can check', async () => {
  const { root, child, cleanup, landing } = fixture();
  commit(child, 'work.txt', FIRST);
  const lib = nestedRepo(root, child);
  markSandboxedWorktree(child);
  const land = () => landing.landSelfUnchecked('child-1', PASSED, EPOCH);

  await expect(land()).rejects.toThrow(
    /could not be checked for commits: tmp\/lib\. .* delete .* If you are not sure .* leave it/,
  );
  expect(git(root, 'log', '-1', '--format=%s', 'main')).toBe('base.txt');
  await expect(landing.mergeTaskUnchecked('child-1', { cleanup: true }, EPOCH)).rejects.toThrow(
    /^Merged into main, but .* tmp\/lib/,
  );
  expect(cleanup).not.toHaveBeenCalled();

  rmSync(lib, { recursive: true });
  await land();
  expect(cleanup).toHaveBeenCalledOnce();
});
