import type { BrowserWindow } from 'electron';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerAllHandlers } from './register.js';
import { IPC } from './channels.js';
import * as git from './git.js';
import * as tasks from './tasks.js';
import { DelegationService } from '../mcp/delegation.js';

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

it.skipIf(process.platform === 'win32')(
  'merges first, then runs teardown, then removes the worktree',
  async () => {
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-code-merge-teardown-'));
    tempDirs.push(projectRoot);
    const worktreePath = path.join(projectRoot, '.worktrees', 'task', 'x');
    const gitCmd = (args: string[]) =>
      execFileSync('git', args, { cwd: projectRoot, stdio: 'ignore' });
    gitCmd(['init', '--quiet', '--initial-branch=main']);
    gitCmd(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-m', 'init']);
    gitCmd(['worktree', 'add', '-b', 'task/x', worktreePath]);
    vi.spyOn(DelegationService.prototype, 'assertDirectMergeAllowed').mockResolvedValue();
    vi.spyOn(DelegationService.prototype, 'recordDirectMerge').mockResolvedValue();
    const order: string[] = [];
    const merge = vi.spyOn(git, 'mergeTask').mockImplementation(async () => {
      order.push('merge');
      return { main_branch: 'main', lines_added: 1, lines_removed: 0 };
    });
    killAgent.mockImplementation((id: string) => {
      order.push(fs.existsSync(path.join(worktreePath, 'torn-down')) ? 'late-kill' : `kill:${id}`);
    });
    vi.spyOn(git, 'removeWorktreeLocked').mockImplementation(async () => {
      order.push(fs.existsSync(path.join(worktreePath, 'torn-down')) ? 'remove-after' : 'remove');
    });

    const result = await handlers.get(IPC.MergeTask)?.(undefined, {
      projectRoot,
      branchName: 'task/x',
      worktreePath,
      squash: false,
      cleanup: true,
      teardownScript: 'touch torn-down\nexit 4',
      agentIds: ['agent-1', 'shell-1'],
    });

    // The merge itself never removes the worktree when a teardown must run first.
    expect(merge.mock.calls[0]?.[4]).toBe(false);
    // Agents stop after the merge lands and before teardown touches anything.
    expect(order).toEqual(['merge', 'kill:agent-1', 'kill:shell-1', 'remove-after']);
    expect(result).toMatchObject({ main_branch: 'main' });
    expect((result as { warning?: string }).warning).toContain('exited with code 4');
  },
);

it.skipIf(process.platform === 'win32')(
  'reports a landed merge whose worktree removal fails after teardown',
  async () => {
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-code-merge-remove-'));
    tempDirs.push(projectRoot);
    const worktreePath = path.join(projectRoot, '.worktrees', 'task', 'x');
    const gitCmd = (args: string[]) =>
      execFileSync('git', args, { cwd: projectRoot, stdio: 'ignore' });
    gitCmd(['init', '--quiet', '--initial-branch=main']);
    gitCmd(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-m', 'init']);
    gitCmd(['worktree', 'add', '-b', 'task/x', worktreePath]);
    vi.spyOn(DelegationService.prototype, 'assertDirectMergeAllowed').mockResolvedValue();
    const recorded = vi.spyOn(DelegationService.prototype, 'recordDirectMerge').mockResolvedValue();
    vi.spyOn(git, 'mergeTask').mockResolvedValue({
      main_branch: 'main',
      lines_added: 1,
      lines_removed: 0,
    });
    vi.spyOn(git, 'removeWorktreeLocked').mockRejectedValue(new Error('EBUSY: resource busy'));

    const result = await handlers.get(IPC.MergeTask)?.(undefined, {
      projectRoot,
      branchName: 'task/x',
      worktreePath,
      squash: false,
      cleanup: true,
      teardownScript: 'true',
    });

    expect(result).toMatchObject({
      main_branch: 'main',
      warning: `The task's worktree ${worktreePath} and branch task/x could not be removed: EBUSY: resource busy`,
    });
    expect(recorded).toHaveBeenCalledWith(projectRoot, 'task/x');
  },
);

it('keeps the merge-time cleanup path unchanged without a teardown script', async () => {
  vi.spyOn(DelegationService.prototype, 'assertDirectMergeAllowed').mockResolvedValue();
  vi.spyOn(DelegationService.prototype, 'recordDirectMerge').mockResolvedValue();
  const merge = vi
    .spyOn(git, 'mergeTask')
    .mockResolvedValue({ main_branch: 'main', lines_added: 0, lines_removed: 0 });
  const remove = vi.spyOn(git, 'removeWorktree');

  await handlers.get(IPC.MergeTask)?.(undefined, {
    projectRoot: '/repo',
    branchName: 'task/x',
    squash: false,
    cleanup: true,
  });

  expect(merge.mock.calls[0]?.[4]).toBe(true);
  expect(remove).not.toHaveBeenCalled();
});

it.skipIf(process.platform === 'win32')(
  'lets a running suspend script end before a merge without teardown removes the worktree',
  async () => {
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-code-merge-suspend-'));
    tempDirs.push(projectRoot);
    const worktreePath = path.join(projectRoot, '.worktrees', 'task', 'x');
    const gitCmd = (args: string[]) =>
      execFileSync('git', args, { cwd: projectRoot, stdio: 'ignore' });
    gitCmd(['init', '--quiet', '--initial-branch=main']);
    gitCmd(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-m', 'init']);
    gitCmd(['worktree', 'add', '-b', 'task/x', worktreePath]);
    vi.spyOn(DelegationService.prototype, 'assertDirectMergeAllowed').mockResolvedValue();
    vi.spyOn(DelegationService.prototype, 'recordDirectMerge').mockResolvedValue();
    let suspendedAtMerge = false;
    vi.spyOn(git, 'mergeTask').mockImplementation(async () => {
      suspendedAtMerge = fs.existsSync(path.join(worktreePath, 'suspended'));
      return { main_branch: 'main', lines_added: 0, lines_removed: 0 };
    });

    const suspend = handlers.get(IPC.RunWorktreeLifecycleScript)?.(undefined, {
      kind: 'suspend',
      projectRoot,
      worktreePath,
      branchName: 'task/x',
      script: 'sleep 0.3\ntouch suspended',
    });
    await handlers.get(IPC.MergeTask)?.(undefined, {
      projectRoot,
      branchName: 'task/x',
      worktreePath,
      squash: false,
      cleanup: true,
    });

    expect(await suspend).toEqual({});
    expect(suspendedAtMerge).toBe(true);
  },
);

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
