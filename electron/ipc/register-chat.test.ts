import type { BrowserWindow } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';
import os from 'node:os';
import { registerAllHandlers } from './register.js';
import { IPC } from './channels.js';
import * as chats from '../chat/sessions.js';
import type { AgentChat } from '../chat/types.js';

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
        cwd: os.tmpdir(),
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
