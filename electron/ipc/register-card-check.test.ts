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
import type { CardCheckResult } from './shared-types.js';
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

const send = vi.fn();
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
  send.mockClear();
  loadSandboxedWorktrees(path.join(tempDir(), 'sandboxed-worktrees.json'), null);
  registerAllHandlers({
    on: vi.fn(),
    isDestroyed: () => false,
    webContents: { send },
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

it.skipIf(process.platform === 'win32')(
  'sends the start of a check only once a slot frees',
  async () => {
    const worktree = tempDir();
    const check = (cardId: string, command: string) =>
      runCardCheck(worktree, {
        cardId,
        command,
        onStart: { __CHANNEL_ID__: `${cardId}-start` },
      }) as Promise<CardCheckResult>;
    const startOf = (cardId: string) =>
      send.mock.calls.find(([channel]) => channel === `channel:${cardId}-start`)?.[1];
    // Each holds its slot until its file exists.
    const holdUntil = (file: string) => `until [ -e ${file} ]; do sleep 0.05; done`;
    const release = (file: string) => fs.writeFileSync(path.join(worktree, file), '');

    const running = [check('a', holdUntil('free-a')), check('b', holdUntil('free-b'))];
    try {
      await vi.waitFor(() => expect(startOf('a') && startOf('b')).toBeTruthy());
      const third = check('third', 'exit 0');
      // Long enough for the third check to reach the runner and wait there.
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(startOf('third')).toBeUndefined();

      release('free-a');
      const { run } = await third;
      expect(run.status).toBe('passed');
      expect(startOf('third')).toBe(run.startedAt);
    } finally {
      release('free-a');
      release('free-b');
      await Promise.all(running);
    }
  },
);

it('rejects an onStart channel id that is not a string', () => {
  expect(() => runCardCheck(tempDir(), { onStart: { __CHANNEL_ID__: 1 } })).toThrow(/onStart/);
});
