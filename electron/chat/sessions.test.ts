import { afterEach, expect, it, vi } from 'vitest';
import type { AgentChatState } from '../shared/agent-chat-types.js';
import {
  findAgentChat,
  getAgentChat,
  getChatProcessRoots,
  listTaskChats,
  onAgentChatsChanged,
  releaseChat,
  startAgentChat,
  startedAgentChat,
  stopAgentChat,
  stopAllAgentChats,
} from './sessions.js';

const mocks = vi.hoisted(() => ({
  spawn: vi.fn((): { pid?: number; once?: () => void } => ({ pid: undefined })),
  start: vi.fn<(...args: unknown[]) => Promise<void>>(async () => {}),
  deprecatesConfigFlag: vi.fn(async (_command: string, _cwd: string) => false),
}));
vi.mock('../ipc/codex-cli-flags.js', () => ({
  codexServerDeprecatesConfigFlag: mocks.deprecatesConfigFlag,
}));
vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  spawn: mocks.spawn,
}));
// The pids of the spawn mock are made up: lowering one would lower a process of the user's.
vi.mock('node:os', async (original) => ({
  ...(await original<typeof import('node:os')>()),
  setPriority: vi.fn(),
}));
vi.mock('../ipc/codex-chat.js', () => ({
  CodexChat: class {
    state: AgentChatState = { status: 'starting', items: [], requests: [] };
    observers = new Set<(state: AgentChatState) => void>();
    async start(...args: unknown[]) {
      await mocks.start(...args);
      this.state.status = 'ready';
    }
    subscribe() {}
    observe(listener: (state: AgentChatState) => void) {
      this.observers.add(listener);
      return () => this.observers.delete(listener);
    }
    stop() {
      this.state.status = 'closed';
      for (const listener of this.observers) listener(this.state);
    }
    async release() {
      this.stop();
      return {};
    }
  },
}));

const opts = {
  provider: 'codex' as const,
  agentId: 'agent',
  command: 'codex',
  cwd: '/worktree',
  env: {},
};
afterEach(() => {
  stopAllAgentChats();
  vi.clearAllMocks();
});

it('starts Codex with the task’s extra folders and choice of reviewer', async () => {
  const task = { threadId: 'saved', extraFolders: ['/code/api'], autoReview: true };
  await startAgentChat({ ...opts, ...task }, () => {});
  expect(mocks.start).toHaveBeenCalledExactlyOnceWith('/worktree', 'saved', undefined, {
    model: undefined,
    effort: undefined,
    extraFolders: ['/code/api'],
    autoReview: true,
  });
});

it.each([
  ['its own process group', 'linux', { detached: true }],
  ['its own process group', 'darwin', { detached: true }],
  ['no console window', 'win32', { detached: false, windowsHide: true }],
] as const)('gives Codex %s on %s', async (_, system, options) => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: system });
  try {
    await startAgentChat(opts, () => {});
  } finally {
    if (platform) Object.defineProperty(process, 'platform', platform);
  }
  expect(mocks.spawn).toHaveBeenCalledExactlyOnceWith(
    'codex',
    ['app-server'],
    expect.objectContaining(options),
  );
});

it('shares startup, passes canvas configuration, and releases it on handoff', async () => {
  const dispose = vi.fn();
  const prepare = vi.fn(async () => ({
    args: ['--config', 'mcp_servers.parallel-code={}'],
    dispose,
  }));
  const results = await Promise.all([
    startAgentChat(opts, () => {}, prepare),
    startAgentChat(opts, () => {}, prepare),
  ]);
  expect(results).toEqual([{ canvasTools: true }, { canvasTools: true }]);
  expect(prepare).toHaveBeenCalledOnce();
  expect(mocks.spawn).toHaveBeenCalledExactlyOnceWith(
    'codex',
    ['app-server', '--config', 'mcp_servers.parallel-code={}'],
    expect.objectContaining({ cwd: '/worktree' }),
  );
  await startAgentChat(opts, () => {}, prepare);
  expect(prepare).toHaveBeenCalledOnce();
  await releaseChat('agent');
  expect(dispose).toHaveBeenCalledOnce();
  stopAgentChat('agent');
  expect(dispose).toHaveBeenCalledOnce();
});

const mcpServers = { 'parallel-code': { command: 'node', args: ['server.cjs'], env: {} } };

it.each([
  ['on the command line', false, ['--config', 'canvas'], undefined],
  ['with its conversation, once Codex deprecates the flag', true, [], mcpServers],
])('gives a Codex chat the app’s tools %s', async (_, deprecated, configArgs, withConversation) => {
  mocks.deprecatesConfigFlag.mockResolvedValueOnce(deprecated);
  const resources = { args: ['--config', 'canvas'], mcpServers, dispose: () => {} };
  const started = await startAgentChat(
    opts,
    () => {},
    async () => resources,
  );
  expect(started).toEqual({ canvasTools: true });
  expect(mocks.deprecatesConfigFlag).toHaveBeenCalledExactlyOnceWith('codex', '/worktree');
  expect(mocks.spawn).toHaveBeenCalledExactlyOnceWith(
    'codex',
    ['app-server', ...configArgs],
    expect.anything(),
  );
  expect(mocks.start.mock.calls[0][3]).toMatchObject({ mcpServers: withConversation });
});

it('starts nothing if the task closes while Codex is asked about the flag', async () => {
  let answer = (_deprecated: boolean) => {};
  mocks.deprecatesConfigFlag.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  const dispose = vi.fn();
  const starting = startAgentChat(
    opts,
    () => {},
    async () => ({ args: [], mcpServers, dispose }),
  );
  const rejected = expect(starting).rejects.toThrow('cancelled');
  await vi.waitFor(() => expect(mocks.deprecatesConfigFlag).toHaveBeenCalled());
  stopAgentChat('agent');
  answer(true);
  await rejected;
  expect(mocks.spawn).not.toHaveBeenCalled();
  expect(dispose).toHaveBeenCalledOnce();
});

it('finds a chat still being prepared once it has started, and none if that fails', async () => {
  let prepared = () => {};
  const prepare = () =>
    new Promise<undefined>((resolve) => {
      prepared = () => resolve(undefined);
    });
  const starting = startAgentChat(opts, () => {}, prepare);
  const started = startedAgentChat('agent');
  prepared();
  await starting;
  expect(await started).toBe(getAgentChat('agent'));
  stopAgentChat('agent');
  expect(await startedAgentChat('agent')).toBeUndefined();

  const failing = startAgentChat(opts, () => {}, prepare);
  const missing = startedAgentChat('agent');
  mocks.start.mockRejectedValueOnce(new Error('No Codex'));
  prepared();
  await expect(failing).rejects.toThrow('No Codex');
  expect(await missing).toBeUndefined();
});

it('cancels startup and revokes resources if the task closes during canvas setup', async () => {
  const dispose = vi.fn();
  let release = () => {};
  const prepare = () =>
    new Promise<{ args: string[]; dispose: () => void }>((resolve) => {
      release = () => resolve({ args: ['--config', 'canvas'], dispose });
    });
  const starting = startAgentChat(opts, () => {}, prepare);
  const reattaching = startAgentChat(opts, () => {}, prepare);
  const rejected = expect(starting).rejects.toThrow('cancelled');
  const reattachRejected = expect(reattaching).rejects.toThrow('cancelled');
  stopAgentChat('agent');
  release();
  await rejected;
  await reattachRejected;
  expect(mocks.spawn).not.toHaveBeenCalled();
  expect(dispose).toHaveBeenCalledOnce();
  expect(() => getAgentChat('agent')).toThrow('Open Chat');
});

it.each([false, true])(
  'rejects handoff during canvas setup, then permits it when ready (reconnect: %s)',
  async (reconnect) => {
    if (reconnect) {
      await startAgentChat(opts, () => {});
      getAgentChat('agent').stop();
      mocks.spawn.mockClear();
    }
    const dispose = vi.fn();
    let finishSetup = () => {};
    const starting = startAgentChat(
      opts,
      () => {},
      () =>
        new Promise((resolve) => {
          finishSetup = () => resolve({ args: [], dispose });
        }),
    );
    try {
      await expect(releaseChat('agent')).rejects.toThrow(
        'Wait for chat startup to finish before switching views.',
      );
      expect(mocks.spawn).not.toHaveBeenCalled();
      expect(dispose).not.toHaveBeenCalled();
    } finally {
      finishSetup();
      await starting;
    }
    expect(mocks.spawn).toHaveBeenCalledOnce();
    await expect(releaseChat('agent')).resolves.toEqual({});
    expect(dispose).toHaveBeenCalledOnce();
  },
);

it('releases credentials when startup fails and allows a clean retry', async () => {
  const dispose = vi.fn();
  mocks.start.mockRejectedValueOnce(new Error('Startup failed'));
  await expect(
    startAgentChat(
      opts,
      () => {},
      async () => ({ args: [], dispose }),
    ),
  ).rejects.toThrow('Startup failed');
  expect(dispose).toHaveBeenCalledOnce();
  expect(() => getAgentChat('agent')).toThrow('Open Chat');
  await expect(startAgentChat(opts, () => {})).resolves.toEqual({ canvasTools: false });
});

it('releases credentials on an unexpected process exit', async () => {
  const dispose = vi.fn();
  await startAgentChat(
    opts,
    () => {},
    async () => ({ args: [], dispose }),
  );
  getAgentChat('agent').stop();
  expect(dispose).toHaveBeenCalledOnce();
});

it('reports a running task chat’s process so the resource panel can attribute its tree', async () => {
  mocks.spawn.mockReturnValueOnce({ pid: 4242, once: () => {} });
  await startAgentChat({ ...opts, taskId: 'task' }, () => {});
  expect(getChatProcessRoots()).toEqual([
    { agentId: 'agent', taskId: 'task', isShell: false, pid: 4242 },
  ]);
  // An ended process's pid can be reused by an unrelated program.
  getAgentChat('agent').stop();
  expect(getChatProcessRoots()).toEqual([]);
});

it('leaves a chat without a task out of the process roots', async () => {
  mocks.spawn.mockReturnValueOnce({ pid: 4242, once: () => {} });
  await startAgentChat(opts, () => {});
  expect(getChatProcessRoots()).toEqual([]);
});

it('lists task chats, keeps one that crashed as exited, and reports each change', async () => {
  const changed = vi.fn();
  const stopListening = onAgentChatsChanged(changed);
  try {
    await startAgentChat({ ...opts, taskId: 'task' }, () => {});
    expect(changed).toHaveBeenCalledOnce();
    expect(listTaskChats()).toEqual([{ agentId: 'agent', taskId: 'task', status: 'running' }]);
    expect(findAgentChat('agent')).toBe(getAgentChat('agent'));

    // The process ended on its own; the desktop still shows the transcript.
    getAgentChat('agent').stop();
    expect(changed).toHaveBeenCalledTimes(2);
    expect(listTaskChats()).toEqual([{ agentId: 'agent', taskId: 'task', status: 'exited' }]);

    stopAgentChat('agent');
    expect(changed).toHaveBeenCalledTimes(3);
    expect(listTaskChats()).toEqual([]);
    expect(findAgentChat('agent')).toBeUndefined();
  } finally {
    stopListening();
  }
});

it('reports the list without a chat that failed to start or was released', async () => {
  // What a listener last saw, as a phone would show it.
  let reported: ReturnType<typeof listTaskChats> | undefined;
  const stopListening = onAgentChatsChanged(() => (reported = listTaskChats()));
  try {
    mocks.start.mockRejectedValueOnce(new Error('Startup failed'));
    await expect(startAgentChat({ ...opts, taskId: 'task' }, () => {})).rejects.toThrow();
    expect(reported).toEqual([]);

    await startAgentChat({ ...opts, taskId: 'task' }, () => {});
    expect(reported).toEqual([{ agentId: 'agent', taskId: 'task', status: 'running' }]);
    await releaseChat('agent');
    expect(reported).toEqual([]);
  } finally {
    stopListening();
  }
});

it('keeps chats without a task off the list', async () => {
  await startAgentChat(opts, () => {});
  expect(listTaskChats()).toEqual([]);
  expect(findAgentChat('agent')).toBeDefined();
});
