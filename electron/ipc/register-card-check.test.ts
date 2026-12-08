// The card check handler runs a project's check on this computer. In a folder
// a Docker agent writes, it runs one only when the user asked for it, whatever
// the renderer believes about the task.
import type { BrowserWindow } from 'electron';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerAllHandlers } from './register.js';
import { IPC } from './channels.js';
import { loadSandboxedWorktrees, markSandboxedWorktree } from './sandboxed-worktrees.js';

const { handlers } = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, args: Record<string, unknown>) => unknown>(),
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

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'card-check-')));
  tempDirs.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  const config = [`core.hooksPath=${os.devNull}`, 'user.email=t@e.test', 'user.name=T'];
  return execFileSync('git', [...config.flatMap((c) => ['-c', c]), ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/** A task worktree of a fresh repository. */
function linkedWorktree(): string {
  const main = path.join(tempDir(), 'main');
  fs.mkdirSync(main);
  git(main, 'init', '-q', '-b', 'main');
  git(main, 'commit', '-q', '--allow-empty', '-m', 'base');
  const worktree = path.join(main, '.worktrees', 'task');
  git(main, 'worktree', 'add', '-q', '-b', 'task', worktree);
  return worktree;
}

function runCardCheck(worktreePath: string, extra: Record<string, unknown> = {}): unknown {
  const handler = handlers.get(IPC.RunCardCheck);
  if (!handler) throw new Error('RunCardCheck is not registered');
  return handler(undefined, {
    taskId: 'task',
    cardId: 'verify',
    worktreePath,
    command: 'exit 0',
    mode: 'exit-code',
    diff: '',
    ...extra,
  });
}

beforeEach(() => {
  loadSandboxedWorktrees(path.join(tempDir(), 'sandboxed-worktrees.json'), null);
  registerAllHandlers({
    on: vi.fn(),
    isDestroyed: () => false,
    webContents: { send: vi.fn() },
  } as unknown as BrowserWindow);
});

afterEach(async () => {
  await handlers.get(IPC.StopRemoteServer)?.(undefined, {});
  handlers.clear();
  loadSandboxedWorktrees(path.join(tempDir(), 'sandboxed-worktrees.json'), null);
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

it.skipIf(process.platform === 'win32')(
  'runs a check in a Docker agent’s folder only when the user asked for it',
  async () => {
    const worktree = linkedWorktree();
    markSandboxedWorktree(worktree);
    expect(() => runCardCheck(worktree)).toThrow(/only when you ask/);
    expect(() => runCardCheck(worktree, { askedByUser: false })).toThrow(/only when you ask/);
    await expect(runCardCheck(worktree, { askedByUser: true })).resolves.toMatchObject({
      run: { status: 'passed' },
    });
  },
);

it.skipIf(process.platform === 'win32')(
  'runs a check nobody asked for in a folder no container writes',
  async () => {
    await expect(runCardCheck(linkedWorktree())).resolves.toMatchObject({
      run: { status: 'passed' },
    });
  },
);

it('rejects an askedByUser that is not a boolean', () => {
  expect(() => runCardCheck(tempDir(), { askedByUser: 'yes' })).toThrow(/askedByUser/);
});
