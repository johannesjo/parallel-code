import type { BrowserWindow } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerAllHandlers } from './register.js';
import { IPC } from './channels.js';
import * as git from './git.js';
import * as tasks from './tasks.js';
import type { DeleteTaskResult } from './shared-types.js';
import { verificationRunner } from './verify.js';
import { DelegationService } from '../mcp/delegation.js';
import { ConsultService } from '../mcp/consult.js';

const { handlers, spawnAgent, killAgent } = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, args: Record<string, unknown>) => unknown>(),
  spawnAgent: vi.fn(),
  killAgent: vi.fn(),
}));
vi.mock('electron', () => ({
  ipcMain: {
    handle: (
      channel: string,
      handler: (event: unknown, args: Record<string, unknown>) => unknown,
    ) => handlers.set(channel, handler),
  },
  app: { getPath: () => os.tmpdir(), isPackaged: false },
  dialog: {},
  shell: {},
  clipboard: {},
  BrowserWindow: {},
  Notification: {},
}));
vi.mock('./pty.js', async (original) => ({
  ...(await original<typeof import('./pty.js')>()),
  spawnAgent,
  killAgent,
  getAgentMeta: vi.fn(() => null),
  validateCommand: vi.fn(),
}));

const tempDirs: string[] = [];

beforeEach(() => {
  registerAllHandlers({
    on: vi.fn(),
    isDestroyed: () => false,
    webContents: { send: vi.fn() },
  } as unknown as BrowserWindow);
});

afterEach(async () => {
  await handlers.get(IPC.StopRemoteServer)?.(undefined, {});
  handlers.clear();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const shellSpawn = (extra: Record<string, unknown>) => ({
  command: '',
  args: ['-l'],
  taskId: 'task',
  agentId: 'setup-shell',
  cols: 80,
  rows: 24,
  cwd: os.tmpdir(),
  isShell: true,
  ...extra,
});

it.skipIf(process.platform === 'win32')(
  'turns a setup script into a shell invocation chosen by the main process',
  async () => {
    await handlers.get(IPC.SpawnAgent)?.(undefined, shellSpawn({ shellScript: 'npm ci' }));
    const [, spawned] = spawnAgent.mock.calls[0] as [unknown, { command: string; args: string[] }];
    expect(spawned.args).toEqual(['-e', '-c', 'npm ci']);
    expect(spawned.command).toMatch(/(^|\/)(sh|bash|zsh|dash|ksh|mksh|ash)$/);
  },
);

it('runs a setup script inside Docker with /bin/sh', async () => {
  await handlers.get(IPC.SpawnAgent)?.(
    undefined,
    shellSpawn({ shellScript: 'npm ci', dockerMode: true }),
  );
  const [, spawned] = spawnAgent.mock.calls[0] as [unknown, { command: string; args: string[] }];
  expect(spawned).toMatchObject({ command: '/bin/sh', args: ['-e', '-c', 'npm ci'] });
});

it('refuses a script for an agent terminal and leaves plain shells untouched', async () => {
  await expect(
    handlers.get(IPC.SpawnAgent)?.(
      undefined,
      shellSpawn({ isShell: false, command: 'claude', shellScript: 'npm ci' }),
    ),
  ).rejects.toThrow('only allowed for shell terminals');

  await handlers.get(IPC.SpawnAgent)?.(undefined, shellSpawn({}));
  const [, spawned] = spawnAgent.mock.lastCall as [unknown, { command: string; args: string[] }];
  expect(spawned).toMatchObject({ command: '', args: ['-l'] });
});

it('validates the teardown script before deleting anything', async () => {
  const del = vi.spyOn(tasks, 'deleteTask');
  await expect(
    handlers.get(IPC.DeleteTask)?.(undefined, {
      agentIds: [],
      projectRoot: '/repo',
      branchName: 'task/x',
      deleteBranch: true,
      teardownScript: ['rm', '-rf'],
    }),
  ).rejects.toThrow('teardownScript');
  expect(del).not.toHaveBeenCalled();
});

const HEAD = 'a'.repeat(40);

it('only merges on MergeTask: agents, scripts and the worktree are left to DeleteTask', async () => {
  vi.spyOn(DelegationService.prototype, 'assertDirectMergeAllowed').mockResolvedValue();
  const recorded = vi.spyOn(DelegationService.prototype, 'recordDirectMerge').mockResolvedValue();
  const merged = { main_branch: 'main', lines_added: 1, lines_removed: 0, merged_head: HEAD };
  const landed = { head: HEAD, into: 'main' };
  const merge = vi.spyOn(git, 'mergeTask').mockImplementation(async (...args) => {
    await args[10]?.onLanded?.(landed);
    return merged;
  });
  const del = vi.spyOn(tasks, 'deleteTask');

  const result = await handlers.get(IPC.MergeTask)?.(undefined, {
    projectRoot: '/repo',
    branchName: 'task/x',
    squash: false,
    cleanup: true,
    shown: { files: ['notes.md'], repositories: [] },
  });

  expect(result).toEqual(merged);
  // The merge is told of the cleanup, to say what it would lose beyond what the user agreed to.
  expect(merge.mock.calls[0]?.[4]).toBe(true);
  expect(merge.mock.calls[0]?.[9]).toEqual({ shown: { files: ['notes.md'], repositories: [] } });
  expect(recorded).toHaveBeenCalledWith('/repo', 'task/x', landed);
  expect(del).not.toHaveBeenCalled();
  expect(killAgent).not.toHaveBeenCalled();
});

describe('DeleteTask after a merge', () => {
  const request = (extra: Record<string, unknown> = {}) =>
    handlers.get(IPC.DeleteTask)?.(undefined, {
      taskId: 'task',
      agentIds: ['agent-1', 'shell-1'],
      projectRoot: '/repo',
      branchName: 'task/x',
      deleteBranch: true,
      mergedHead: HEAD,
      ...extra,
    }) as Promise<unknown>;

  it('deletes only what the merge has, and forgets the task', async () => {
    const unregister = vi.spyOn(DelegationService.prototype, 'unregister').mockReturnValue();
    const del = vi.spyOn(tasks, 'deleteTask').mockResolvedValue({ teardownWarning: 'Exit 1.' });
    await expect(request()).resolves.toEqual({ teardownWarning: 'Exit 1.' });
    expect(del).toHaveBeenCalledWith(expect.objectContaining({ mergedHead: HEAD }));
    expect(unregister).toHaveBeenCalledWith('task');
  });

  it.each([
    { kept: ['The branch has commits that are not in the merge.'] },
    { removalWarning: 'Busy.' },
  ])('keeps the authority of a task that stays: %j', async (result) => {
    const unregister = vi.spyOn(DelegationService.prototype, 'unregister').mockReturnValue();
    vi.spyOn(tasks, 'deleteTask').mockResolvedValue(result);
    await expect(request()).resolves.toEqual(result);
    expect(unregister).not.toHaveBeenCalled();
  });

  /** The runs asked to stop so far, by key or key prefix. */
  const watchStoppedRuns = () => {
    const stopped: string[] = [];
    const record = (key: string) => stopped.push(key) > 0;
    vi.spyOn(verificationRunner, 'cancel').mockImplementation(record);
    vi.spyOn(verificationRunner, 'cancelPrefix').mockImplementation(record);
    return stopped;
  };

  it('stops the check runs of the task before its worktree goes', async () => {
    vi.spyOn(DelegationService.prototype, 'unregister').mockReturnValue();
    const stopped = watchStoppedRuns();
    let atDeletion: string[] = [];
    vi.spyOn(tasks, 'deleteTask').mockImplementation(async () => {
      atDeletion = [...stopped];
      return {};
    });

    await request();

    expect(atDeletion).toEqual(['task', 'task:suite:', 'task:card:']);
  });

  it.each([
    ['keeps it after a merge', HEAD],
    ['refuses to close it', undefined],
  ])('leaves the check runs of a parent alone when it %s', async (_name, mergedHead) => {
    vi.spyOn(DelegationService.prototype, 'getTask').mockReturnValue({
      taskId: 'task',
      delegationParent: true,
    } as ReturnType<DelegationService['getTask']>);
    vi.spyOn(DelegationService.prototype, 'closeParent').mockRejectedValue(
      new Error('A child launch is still settling.'),
    );
    const stopped = watchStoppedRuns();

    const result = request({ mergedHead });
    if (mergedHead) await expect(result).resolves.toHaveProperty('kept');
    else await expect(result).rejects.toThrow('still settling');

    expect(stopped).toEqual([]);
  });

  describe('and its consults', () => {
    const parent = { taskId: 'task', delegationParent: true } as ReturnType<
      DelegationService['getTask']
    >;
    let steps: string[];
    const step = (name: string) => () => void steps.push(name);
    beforeEach(() => {
      steps = [];
      vi.spyOn(ConsultService.prototype, 'cancelForClose').mockImplementation(step('cancel'));
      vi.spyOn(ConsultService.prototype, 'closeTask').mockImplementation(step('forget'));
      vi.spyOn(DelegationService.prototype, 'unregister').mockReturnValue();
    });
    const removal = (result: DeleteTaskResult) =>
      vi.spyOn(tasks, 'deleteTask').mockImplementation(async () => {
        steps.push('delete');
        return result;
      });

    it('stops them before the worktree goes and forgets them once it is gone', async () => {
      removal({});
      await request();
      expect(steps).toEqual(['cancel', 'delete', 'forget']);
    });

    it.each([{ kept: ['It has late.txt.'] }, { removalWarning: 'Busy.' }])(
      'still knows them when the task stays: %j',
      async (result) => {
        removal(result);
        await request();
        expect(steps).toEqual(['cancel', 'delete']);
      },
    );

    it('leaves them alone when a merged parent stays for its sub-tasks', async () => {
      vi.spyOn(DelegationService.prototype, 'getTask').mockReturnValue(parent);
      await request();
      expect(steps).toEqual([]);
    });

    const closeParent = { action: 'closeParent', taskId: 'task', removal: null };
    it.each([
      ['DeleteTask', () => request({ mergedHead: undefined })],
      ['closeParent', () => handlers.get(IPC.DelegationRequest)?.(undefined, closeParent)],
    ])('stops those of a parent first, and forgets them once closed: %s', async (_name, close) => {
      vi.spyOn(DelegationService.prototype, 'getTask').mockReturnValue(parent);
      const closing = vi
        .spyOn(DelegationService.prototype, 'closeParent')
        .mockImplementation(async () => {
          steps.push('delete');
          return { detachedChildIds: [] };
        });
      await close();
      expect(steps).toEqual(['cancel', 'delete', 'forget']);

      steps = [];
      closing.mockRejectedValue(new Error('A child launch is still settling.'));
      await expect(close()).rejects.toThrow('still settling');
      expect(steps).toEqual(['cancel']);
    });

    it('still knows those of a parent that has to close like any other task', async () => {
      vi.spyOn(DelegationService.prototype, 'closeParent').mockResolvedValue(null);
      await handlers.get(IPC.DelegationRequest)?.(undefined, closeParent);
      expect(steps).toEqual(['cancel']);
    });
  });

  it('keeps a task that started sub-tasks while it merged', async () => {
    vi.spyOn(DelegationService.prototype, 'getTask').mockReturnValue({
      taskId: 'task',
      delegationParent: true,
    } as ReturnType<DelegationService['getTask']>);
    const close = vi.spyOn(DelegationService.prototype, 'closeParent');
    const del = vi.spyOn(tasks, 'deleteTask');
    await expect(request()).resolves.toEqual({ kept: [expect.stringContaining('sub-tasks')] });
    expect(close).not.toHaveBeenCalled();
    expect(del).not.toHaveBeenCalled();
  });

  it('takes along what the user was told about, and nothing it cannot read as that', async () => {
    vi.spyOn(DelegationService.prototype, 'unregister').mockReturnValue();
    const del = vi.spyOn(tasks, 'deleteTask').mockResolvedValue({});
    const shown = { files: ['notes.md'], repositories: ['The repository tool has 1 stash.'] };
    await request({ shown });
    expect(del).toHaveBeenLastCalledWith(expect.objectContaining({ shown }));

    del.mockClear();
    for (const bad of [null, 'all', { files: ['a'] }, { files: [1], repositories: [] }])
      await expect(request({ shown: bad })).rejects.toThrow('shown.');
    expect(del).not.toHaveBeenCalled();
  });

  it.each(['', 'main', 'a'.repeat(12), 42])('refuses %j as the merged commit', async (bad) => {
    const del = vi.spyOn(tasks, 'deleteTask');
    await expect(request({ mergedHead: bad })).rejects.toThrow('mergedHead');
    expect(del).not.toHaveBeenCalled();
  });
});

it.skipIf(process.platform === 'win32')(
  'runs suspend and then resume in the worktree with the script variables and project env',
  async () => {
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-code-suspend-'));
    tempDirs.push(projectRoot);
    const worktreePath = path.join(projectRoot, '.worktrees', 'task', 'x');
    const gitCmd = (args: string[]) =>
      execFileSync('git', args, { cwd: projectRoot, stdio: 'ignore' });
    gitCmd(['init', '--quiet', '--initial-branch=main']);
    gitCmd(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-m', 'init']);
    gitCmd(['worktree', 'add', '-b', 'task/x', worktreePath]);
    await handlers.get(IPC.SetProjectAgentEnv)?.(undefined, {
      projectId: 'p1',
      env: { STACK: 'web' },
    });
    const run = (kind: string, script: string) =>
      handlers.get(IPC.RunWorktreeLifecycleScript)?.(undefined, {
        kind,
        projectId: 'p1',
        projectRoot,
        worktreePath,
        branchName: 'task/x',
        script,
      });
    const log = 'echo "$0 $STACK $PARALLEL_CODE_BRANCH" >> lifecycle.log';

    // Sent back to back, as a quick minimize and restore would: resume waits.
    const [suspended, resumed] = await Promise.all([
      run('suspend', `sleep 0.3\n${log.replace('$0', 'suspend')}`),
      run('resume', log.replace('$0', 'resume')),
    ]);

    expect(suspended).toEqual({});
    expect(resumed).toEqual({});
    expect(fs.readFileSync(path.join(worktreePath, 'lifecycle.log'), 'utf8')).toBe(
      'suspend web task/x\nresume web task/x\n',
    );
  },
);

it.skipIf(process.platform === 'win32')(
  'reports a failed suspend as a warning instead of an error',
  async () => {
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-code-suspend-'));
    tempDirs.push(projectRoot);
    const worktreePath = path.join(projectRoot, '.worktrees', 'task', 'x');
    const gitCmd = (args: string[]) =>
      execFileSync('git', args, { cwd: projectRoot, stdio: 'ignore' });
    gitCmd(['init', '--quiet', '--initial-branch=main']);
    gitCmd(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-m', 'init']);
    gitCmd(['worktree', 'add', '-b', 'task/x', worktreePath]);

    const result = await handlers.get(IPC.RunWorktreeLifecycleScript)?.(undefined, {
      kind: 'suspend',
      projectRoot,
      worktreePath,
      branchName: 'task/x',
      script: 'echo no such service\nexit 2',
    });

    expect((result as { warning?: string }).warning).toMatch(
      /^Suspend script exited with code 2\.\nno such service$/,
    );
  },
);

it('validates a suspend or resume request before running anything', async () => {
  const base = { projectRoot: '/repo', worktreePath: '/repo/.worktrees/x', script: 'true' };
  const run = (args: Record<string, unknown>) =>
    handlers.get(IPC.RunWorktreeLifecycleScript)?.(undefined, { ...base, ...args });
  await expect(run({ kind: 'teardown' })).rejects.toThrow('kind');
  await expect(run({ kind: 'suspend', script: '  ' })).rejects.toThrow('script');
  await expect(run({ kind: 'resume', worktreePath: 'relative' })).rejects.toThrow('worktreePath');
});

it('never takes the verbatim Windows command-line flag from the renderer', async () => {
  await handlers.get(IPC.SpawnAgent)?.(undefined, shellSpawn({ windowsVerbatimArgs: true }));
  const [, spawned] = spawnAgent.mock.lastCall as [unknown, { windowsVerbatimArgs?: boolean }];
  expect(spawned.windowsVerbatimArgs).toBeUndefined();
});
