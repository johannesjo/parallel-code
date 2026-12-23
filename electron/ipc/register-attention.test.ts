import { beforeEach, expect, it, vi } from 'vitest';
import { seenPromptMenu, type AgentPromptPeek } from '../shared/prompt-menu.js';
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

/** Shows a dialog and returns what the renderer reads of it. */
function show(body: string[], choices: string[]) {
  const options = choices.map((text, i) => ` ${i === 0 ? '❯' : ' '} ${i + 1}. ${text}`);
  vi.mocked(getAgentPromptSnapshot).mockReturnValue({
    text: ['─'.repeat(40), ...body.map((row) => ` ${row}`), ...options].join('\n'),
  } as ReturnType<typeof getAgentPromptSnapshot>);
  const peek = handlers.get(IPC.PeekAgentPrompt)?.({}, { agentId: 'agent' }) as AgentPromptPeek;
  if (!peek.menu) throw new Error('no dialog on screen');
  return peek.menu;
}

const rows = (count: number, text = 'line') =>
  Array.from({ length: count }, (_, i) => `${text} ${i + 1}`);

it.each([14, 200])('answers a dialog whose body has %i lines', (count) => {
  const menu = show(rows(count), ['Yes', 'No']);
  expect(menu.body).toHaveLength(count);
  expect(menu.cut).toBeUndefined();

  expect(answer({ ...SEEN, ...seenPromptMenu(menu) })).toBe(true);
  expect(writeToAgent).toHaveBeenCalledExactlyOnceWith('agent', '1');
});

it('answers a dialog with more than 12 choices', () => {
  const menu = show(['Which model?'], rows(14, 'Model'));

  expect(answer({ ...SEEN, ...seenPromptMenu(menu), n: 3 })).toBe(true);
  expect(writeToAgent).toHaveBeenCalledExactlyOnceWith('agent', '3');
});

it.each([
  ['a body with too many lines', { body: rows(501) }, 'body'],
  ['too many labels', { labels: rows(501) }, 'labels'],
  ['too many details', { details: rows(501) }, 'details'],
  ['a body line that is too long', { body: ['x'.repeat(2001)] }, 'body'],
  ['a label that is too long', { labels: ['x'.repeat(2001)] }, 'labels'],
  ['a line that is no string', { body: [1] }, 'body'],
])('rejects %s', (_case, seen, name) => {
  expect(() => answer({ ...SEEN, ...seen })).toThrow(`${name} must be`);
  expect(writeToAgent).not.toHaveBeenCalled();
});
