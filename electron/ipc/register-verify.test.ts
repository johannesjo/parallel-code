// The verify handler tells the renderer when a queued run gets its slot, and like the card
// check and model card handlers starts nothing on a sub-task its coordinator is closing.
import type { BrowserWindow } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerAllHandlers } from './register.js';
import { askAboutCode } from './ask-code.js';
import { captureTaskScreens } from './task-screens.js';
import { IPC } from './channels.js';
import type { CardCheckResult, VerificationRun } from './shared-types.js';
import { Coordinator } from '../mcp/coordinator.js';

const { handlers, loaded } = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, args: Record<string, unknown>) => unknown>(),
  loaded: { coordinator: null as unknown },
}));
vi.mock('./mcp-runtime.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('./mcp-runtime.js')>();
  return {
    ...original,
    createMcpRuntime: (opts: Parameters<typeof original.createMcpRuntime>[0]) => ({
      ...original.createMcpRuntime(opts),
      coordinator: () => loaded.coordinator,
    }),
  };
});
vi.mock('./ask-code.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./ask-code.js')>()),
  askAboutCode: vi.fn(),
}));
vi.mock('./task-screens.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./task-screens.js')>()),
  captureTaskScreens: vi.fn(),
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
let dir: string;

function call(channel: IPC, args: Record<string, unknown>): unknown {
  const handler = handlers.get(channel);
  if (!handler) throw new Error(`${channel} is not registered`);
  return handler(undefined, args);
}

function verify(taskId: string, command: string): Promise<VerificationRun> {
  return call(IPC.RunTaskVerification, {
    taskId,
    worktreePath: dir,
    command,
    onOutput: { __CHANNEL_ID__: `${taskId}-output` },
    onStart: { __CHANNEL_ID__: `${taskId}-start` },
  }) as Promise<VerificationRun>;
}

const cancel = (taskId: string) => call(IPC.CancelTaskVerification, { taskId });
const startOf = (taskId: string) =>
  send.mock.calls.find(([channel]) => channel === `channel:${taskId}-start`)?.[1];

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'register-verify-')));
  send.mockClear();
  vi.mocked(askAboutCode).mockClear();
  registerAllHandlers({
    on: vi.fn(),
    isDestroyed: () => false,
    webContents: { send },
  } as unknown as BrowserWindow);
});

afterEach(async () => {
  loaded.coordinator = null;
  await handlers.get(IPC.StopRemoteServer)?.(undefined, {});
  handlers.clear();
  fs.rmSync(dir, { recursive: true, force: true });
});

it.skipIf(process.platform === 'win32')(
  'sends the start of a third run only once a slot frees, and none if cancelled before',
  async () => {
    const a = verify('a', 'sleep 30');
    const b = verify('b', 'sleep 30');
    const dropped = verify('dropped', 'exit 0');
    const third = verify('third', 'exit 0');
    try {
      await vi.waitFor(() => expect(startOf('b')).toBeDefined());
      expect(startOf('a')).toBeDefined();
      expect(startOf('third')).toBeUndefined();

      expect(cancel('dropped')).toBe(true);
      expect((await dropped).status).toBe('cancelled');

      cancel('a');
      const run = await third;
      expect(run.status).toBe('passed');
      expect(startOf('third')).toBe(run.startedAt);
      expect(startOf('dropped')).toBeUndefined();
    } finally {
      cancel('a');
      cancel('b');
      await Promise.all([a, b]);
    }
  },
);

describe.skipIf(process.platform === 'win32')('while a coordinator closes a sub-task', () => {
  const ran = () => fs.existsSync(path.join(dir, 'ran'));
  const checks = {
    verify: () => verify('sub', 'touch ran'),
    suite: () =>
      call(IPC.RunTaskVerification, {
        taskId: 'sub',
        worktreePath: dir,
        command: 'touch ran',
        checkSuite: true,
        checkId: 'unit',
        onOutput: { __CHANNEL_ID__: 'suite-output' },
      }) as Promise<VerificationRun>,
    card: async () => {
      const result = (await call(IPC.RunCardCheck, {
        taskId: 'sub',
        cardId: 'lint',
        worktreePath: dir,
        command: 'touch ran',
        mode: 'exit-code',
        diff: '',
      })) as CardCheckResult;
      return result.run;
    },
  };

  it.each(Object.entries(checks))('starts no %s run until the close ends', async (_kind, run) => {
    const coordinator = new Coordinator();
    loaded.coordinator = coordinator;
    coordinator.closingTaskIds.add('sub');

    expect(await run()).toMatchObject({
      command: 'touch ran',
      status: 'cancelled',
      message: 'Not started: the task is being closed.',
    });
    expect(ran()).toBe(false);

    // The task was kept, or its removal failed.
    coordinator.closingTaskIds.delete('sub');
    expect((await run()).status).toBe('passed');
    expect(ran()).toBe(true);
  });

  it('still runs the checks of other tasks', async () => {
    const coordinator = new Coordinator();
    loaded.coordinator = coordinator;
    coordinator.closingTaskIds.add('sub');

    expect((await verify('other', 'touch ran')).status).toBe('passed');
  });
});

describe('a screenshot capture while a coordinator closes a sub-task', () => {
  it('is refused until the close ends', async () => {
    const coordinator = new Coordinator();
    loaded.coordinator = coordinator;
    const capture = async () =>
      call(IPC.CaptureTaskScreens, { taskId: 'sub', worktreePath: '/repo/wt' });
    coordinator.closingTaskIds.add('sub');

    await expect(capture()).rejects.toThrow('Not started: the task is being closed.');
    expect(captureTaskScreens).not.toHaveBeenCalled();

    coordinator.closingTaskIds.delete('sub');
    await capture();
    expect(captureTaskScreens).toHaveBeenCalledOnce();
  });
});

describe('a model request while a coordinator closes a sub-task', () => {
  const ask = (taskId: string, purpose: string) =>
    call(IPC.AskAboutCode, {
      requestId: `${taskId}-${purpose}`,
      purpose,
      prompt: 'List the risks.',
      cwd: dir,
      provider: 'claude',
      taskId,
      onOutput: { __CHANNEL_ID__: 'ask-output' },
    });

  it.each(['card', 'review', 'tour-code'])(
    'is refused for a %s until the close ends',
    (purpose) => {
      const coordinator = new Coordinator();
      loaded.coordinator = coordinator;
      coordinator.closingTaskIds.add('sub');

      expect(() => ask('sub', purpose)).toThrow('Not started: the task is being closed.');
      expect(askAboutCode).not.toHaveBeenCalled();

      // The task was kept, or its removal failed.
      coordinator.closingTaskIds.delete('sub');
      ask('sub', purpose);
      expect(askAboutCode).toHaveBeenCalledOnce();
    },
  );

  it('starts for another task', () => {
    const coordinator = new Coordinator();
    loaded.coordinator = coordinator;
    coordinator.closingTaskIds.add('sub');

    ask('other', 'card');
    ask('other', 'review');

    expect(askAboutCode).toHaveBeenCalledTimes(2);
  });
});
