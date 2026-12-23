import { beforeEach, expect, it, vi } from 'vitest';
import { IPC } from './channels.js';
import { registerAttentionHandlers } from './register-attention.js';
import { getAgentPromptSnapshot, writeToAgent } from './pty.js';

type Handler = (event: unknown, args: Record<string, unknown>) => unknown;
const { handlers } = vi.hoisted(() => ({ handlers: new Map<string, Handler>() }));
vi.mock('electron', () => ({
  app: {},
  nativeImage: {},
  ipcMain: { handle: (channel: string, handler: Handler) => handlers.set(channel, handler) },
}));
vi.mock('./pty.js', () => ({
  getAgentInputBlocker: vi.fn(() => null),
  getAgentPromptSnapshot: vi.fn(),
  writeToAgent: vi.fn(),
}));

const SEEN = {
  taskId: 'task',
  agentId: 'agent',
  n: 1,
  body: ['Go on?'],
  labels: ['Yes, always in', 'No'],
  details: ['/home/me/shop', ''],
};
const showFolder = (folder: string) =>
  vi.mocked(getAgentPromptSnapshot).mockReturnValue({
    text: ` Go on?\n ❯ 1. Yes, always in\n      ${folder}\n   2. No`,
  } as ReturnType<typeof getAgentPromptSnapshot>);
const answer = (args: Record<string, unknown>) => handlers.get(IPC.AnswerAgentPrompt)?.({}, args);

beforeEach(() => {
  vi.clearAllMocks();
  registerAttentionHandlers({} as Parameters<typeof registerAttentionHandlers>[0], () => false);
});

it('answers the dialog the user saw, and not one that permits another folder', () => {
  showFolder('/home/me/shop');
  expect(answer(SEEN)).toBe(true);
  expect(writeToAgent).toHaveBeenCalledExactlyOnceWith('agent', '1');
  showFolder('/home/me');
  expect(answer(SEEN)).toBe(false);
  expect(writeToAgent).toHaveBeenCalledTimes(1);
});

it('rejects an answer that does not say which details were seen', () => {
  showFolder('/home/me/shop');
  expect(() => answer({ ...SEEN, details: undefined })).toThrow('details must be');
  expect(() => answer({ ...SEEN, details: ['/home/me/shop', 2] })).toThrow('details must be');
  expect(writeToAgent).not.toHaveBeenCalled();
});

it('answers a choice whose detail fills most of the screen', () => {
  const long = 'x'.repeat(5000);
  showFolder(long);
  expect(answer({ ...SEEN, details: [long, ''] })).toBe(true);
  expect(() => answer({ ...SEEN, details: ['x'.repeat(50_000), ''] })).toThrow('details must be');
});
