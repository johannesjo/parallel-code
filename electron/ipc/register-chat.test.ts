import type { BrowserWindow } from 'electron';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerAllHandlers } from './register.js';
import { IPC } from './channels.js';
import * as chats from '../chat/sessions.js';
import type { AgentChat } from '../chat/types.js';
import { agentChatOfSession, chatForSession } from '../chat/peer-sessions.js';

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
vi.mock('./pty.js', async (original) => ({
  ...(await original<typeof import('./pty.js')>()),
  // Chat startup resolves its command in PATH; CI has no agent CLI installed.
  validateCommand: vi.fn(),
}));
// The MCP bundle exists only in a build; the chat's config only has to name a readable file.
vi.mock('./mcp-paths.js', async (original) => ({
  ...(await original<typeof import('./mcp-paths.js')>()),
  hostMcpServerPath: () => `${process.cwd()}/package.json`,
}));

afterEach(() => {
  handlers.clear();
  vi.restoreAllMocks();
});

function registerWithChat() {
  registerAllHandlers({
    on: vi.fn(),
    isDestroyed: () => false,
    webContents: { send: vi.fn() },
  } as unknown as BrowserWindow);
  const send = vi.fn(async () => {});
  vi.spyOn(chats, 'getAgentChat').mockReturnValue({ send } as unknown as AgentChat);
  const sendMessage = (args: Record<string, unknown>) =>
    handlers.get(IPC.AgentChat)?.(undefined, { action: 'send', agentId: 'agent', ...args });
  return { send, sendMessage };
}

it('delivers attached images with the message', async () => {
  const { send, sendMessage } = registerWithChat();
  const image = { name: 'shot.png', mediaType: 'image/png', data: 'AAAA' };
  await sendMessage({ text: 'Look', images: [image] });
  expect(send).toHaveBeenCalledWith('Look', [image]);
});

it('sends text alone when nothing is attached', async () => {
  const { send, sendMessage } = registerWithChat();
  await sendMessage({ text: 'Hello' });
  expect(send).toHaveBeenCalledWith('Hello', []);
});

it('rejects an attachment that is not a supported image before it reaches the agent', async () => {
  const { send, sendMessage } = registerWithChat();
  await expect(
    Promise.resolve().then(() =>
      sendMessage({
        text: 'Look',
        images: [{ name: 'a.svg', mediaType: 'image/svg+xml', data: 'AAAA' }],
      }),
    ),
  ).rejects.toThrow('Attach a PNG, JPEG, WebP, or GIF image.');
  expect(send).not.toHaveBeenCalled();
});

describe('starting a chat', () => {
  // Starting a chat writes `.claude` into its folder.
  let workDir: string;
  beforeAll(() => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'register-chat-'));
  });
  afterAll(() => fs.rmSync(workDir, { recursive: true, force: true }));

  const start = (args: Record<string, unknown>) => {
    registerWithChat();
    const started = vi
      .spyOn(chats, 'startAgentChat')
      .mockResolvedValue({ state: {} } as unknown as Awaited<
        ReturnType<typeof chats.startAgentChat>
      >);
    const result = Promise.resolve().then(() =>
      handlers.get(IPC.AgentChat)?.(undefined, {
        action: 'start',
        provider: 'claude',
        agentId: 'agent',
        taskId: 'kanban-agent-p1',
        command: 'claude',
        cwd: workDir,
        channelId: '9b2f8c1e-4d3a-4f6b-8e7d-1a2b3c4d5e6f',
        ...args,
      }),
    );
    return { started, result };
  };

  it('passes the chosen model and effort to the agent', async () => {
    const { started, result } = start({ model: 'sonnet', effort: 'low' });
    await result;
    expect(started).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'sonnet', effort: 'low' }),
      expect.any(Function),
      expect.any(Function),
    );
  });

  it('passes on whether Codex’s automatic review answers its requests', async () => {
    const { started, result } = start({ provider: 'codex', command: 'codex', autoReview: true });
    await result;
    expect(started.mock.calls[0]?.[0]).toMatchObject({ provider: 'codex', autoReview: true });
    await expect(start({ autoReview: 'yes' }).result).rejects.toThrow('autoReview');
  });

  it('offers a Codex chat the app’s MCP server by flag and for its conversation', async () => {
    const { started, result } = start({ provider: 'codex', command: 'codex' });
    await result;
    const launch = await started.mock.calls[0]?.[2]?.();
    try {
      expect(launch).toMatchObject({
        args: ['--config', expect.stringContaining('mcp_servers.parallel-code=')],
        mcpServers: { 'parallel-code': { args: expect.arrayContaining(['--token-file']) } },
      });
    } finally {
      launch?.dispose();
    }
  });

  it('switches a running chat’s automatic review, and takes it without one', async () => {
    registerWithChat();
    const setAutoReview = vi.fn();
    const find = vi.spyOn(chats, 'startedAgentChat');
    find.mockResolvedValue({ setAutoReview } as unknown as AgentChat);
    const change = async (autoReview: unknown) =>
      handlers.get(IPC.AgentChat)?.(undefined, {
        action: 'setAutoReview',
        agentId: 'agent',
        autoReview,
      });
    await change(true);
    expect(setAutoReview.mock.calls).toEqual([[true]]);
    setAutoReview.mockRejectedValueOnce(new Error('Not allowed'));
    await expect(change(true)).rejects.toThrow('Not allowed');
    await expect(change('yes')).rejects.toThrow('autoReview');
    // The next chat starts with the choice.
    find.mockResolvedValue(undefined);
    await change(false);
  });

  // A chat continuing Project chat's terminal session once relaunched it without these.
  it("keeps Project chat's coordinator tools in Chat, and lets peers reach it", async () => {
    const { started, result } = start({ consultTools: true });
    const delegate = (request: Record<string, unknown>) =>
      handlers.get(IPC.DelegationRequest)?.(undefined, request);
    await delegate({ action: 'orchestrationSetting', enabled: true });
    await delegate({
      action: 'register',
      task: {
        taskId: 'kanban-agent-p1',
        name: 'Project',
        projectId: 'p1',
        projectRoot: workDir,
        worktreePath: workDir,
        branchName: '',
        gitIsolation: 'none',
        agentCommand: 'claude',
        agentArgs: [],
      },
    });
    await result;
    const prepare = started.mock.calls[0]?.[2];
    const launch = await prepare?.();
    try {
      expect(launch?.args[0]).toBe('--mcp-config');
      const config = JSON.parse(fs.readFileSync(launch?.args[1] ?? '', 'utf8')) as {
        mcpServers: { 'parallel-code': { args: string[] } };
      };
      const serverArgs = config.mcpServers['parallel-code'].args;
      expect(serverArgs).toEqual(
        expect.arrayContaining(['--session-profile', 'page', '--allow-create', '--peer-tools']),
      );
      expect(serverArgs).not.toContain('--canvas-only');
      expect(serverArgs).toContain('--consult-tools');
      // Peers address the chat by its tool session's agent ID, which names its config file.
      const sessionAgentId = /parallel-code-canvas-(.+)\.json$/.exec(launch?.args[1] ?? '')?.[1];
      const chat = { state: { status: 'ready', items: [], requests: [] } } as unknown as AgentChat;
      vi.spyOn(chats, 'findAgentChat').mockImplementation((id) =>
        id === 'agent' ? chat : undefined,
      );
      expect(chatForSession(sessionAgentId ?? '')).toBe(chat);
      launch?.dispose();
      expect(chatForSession(sessionAgentId ?? '')).toBeUndefined();
      // The agent's next chat has a session of its own, but is still the same agent.
      expect(agentChatOfSession(sessionAgentId ?? '')).toBe(chat);
    } finally {
      launch?.dispose();
    }
  });

  it.each([
    [{ model: '--dangerously-skip-permissions' }, 'Invalid chat model.'],
    [{ model: 'sonnet; rm' }, 'Invalid chat model.'],
    [{ effort: 'ultra' }, 'Invalid reasoning effort.'],
  ])('rejects %o before starting anything', async (args, message) => {
    const { started, result } = start(args);
    await expect(result).rejects.toThrow(message);
    expect(started).not.toHaveBeenCalled();
  });
});
