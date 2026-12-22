import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import type { AgentChatState } from '../../electron/shared/agent-chat-types';
import { ChatDetail } from './ChatDetail';
import { fetchTaskImage } from './api';
import { sendChatAction, watchChat } from './ws';

const control = vi.hoisted(() => ({ canControl: true, viewOnly: false }));
vi.mock('./ws', () => ({
  agents: () => [
    {
      agentId: 'a1',
      taskId: 't1',
      taskName: 'Chat task',
      status: 'running',
      attention: 'active',
      agentName: 'Claude Code',
      kind: 'chat',
    },
    {
      agentId: 'a2',
      taskId: 't2',
      taskName: 'Other chat',
      status: 'running',
      attention: 'active',
      agentName: 'Claude Code',
      kind: 'chat',
    },
  ],
  status: () => 'connected',
  canControl: () => control.canControl,
  viewOnly: () => control.viewOnly,
  watchChat: vi.fn(() => vi.fn()),
  sendChatAction: vi.fn(async () => {}),
}));

vi.mock('./api', () => ({
  fetchTaskImage: vi.fn(async () => 'data:image/png;base64,AQID'),
}));

let container: HTMLDivElement;
let dispose: () => void;
const onNeedsPairing = vi.fn();
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const frame: AgentChatState = {
  status: 'ready',
  threadId: 'thread',
  items: [
    { id: 'u', kind: 'user', text: 'Fix the flaky test' },
    { id: 'a', kind: 'assistant', text: 'Fixed it. See [the test](src/app.test.ts).' },
  ],
  requests: [],
};

async function mount(agentId = 'a1', initial = frame) {
  dispose = render(
    () => (
      <ChatDetail
        agentId={agentId}
        taskName="Chat"
        onBack={() => {}}
        onNeedsPairing={onNeedsPairing}
      />
    ),
    container,
  );
  const push = vi.mocked(watchChat).mock.calls.at(-1)?.[1];
  if (!push) throw new Error('The chat was not watched');
  push(initial);
  await settle();
  return push;
}
const composer = () => {
  const input = container.querySelector('textarea');
  if (!input) throw new Error('Chat composer is missing');
  return input;
};

function typeDraft(text: string) {
  const input = composer();
  input.value = text;
  input.dispatchEvent(new InputEvent('input', { bubbles: true }));
}

function submitDraft() {
  composer().dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  control.canControl = true;
  control.viewOnly = false;
  container = document.createElement('div');
  document.body.append(container);
});
afterEach(() => {
  dispose();
  container.remove();
  vi.unstubAllGlobals();
});

it('shows the desktop conversation and follows its updates', async () => {
  const push = await mount();
  expect(watchChat).toHaveBeenCalledWith('a1', expect.any(Function));
  expect(container.textContent).toContain('Fix the flaky test');
  expect(container.textContent).toContain('Fixed it.');

  push({
    ...frame,
    items: [...frame.items, { id: 'b', kind: 'assistant', text: 'All green now.' }],
  });
  await settle();
  expect(container.textContent).toContain('All green now.');
});

it('sends a reply to the desktop chat and clears the draft', async () => {
  await mount();
  typeDraft('Now update the docs');
  submitDraft();
  await settle();
  expect(sendChatAction).toHaveBeenCalledWith('a1', 'send', { text: 'Now update the docs' });
  expect(composer().value).toBe('');
});

it('keeps a late rejection in the queue and preserves the draft typed after returning', async () => {
  let reject = (_error: Error) => {};
  vi.mocked(sendChatAction).mockImplementationOnce(
    () => new Promise<void>((_, fail) => (reject = fail)),
  );
  const session = { ...frame, threadId: 'reopened-thread' };
  await mount('a1', session);
  typeDraft('First message');
  submitDraft();
  dispose();
  await mount('a1', session);
  expect(container.querySelector('.chat-user-sending')?.textContent).toContain('First message');
  typeDraft('Next draft');
  reject(new Error('Connection interrupted'));
  await settle();
  expect(container.querySelector('.chat-queue')?.textContent).toContain('First message');
  expect(composer().value).toBe('Next draft');
  dispose();
  await mount('a1', session);
  expect(composer().value).toBe('Next draft');
});

const waiting: AgentChatState = {
  ...frame,
  status: 'working',
  requests: [
    {
      id: 1,
      since: 1,
      kind: 'approval',
      text: 'Edit: src/dates.ts',
      diffs: [{ path: 'src/dates.ts', diff: '-old line\n+new line', added: 1, removed: 1 }],
    },
  ],
};
/** The buttons in the request card, by name. */
const answers = () =>
  Array.from(container.querySelectorAll('.chat-request button'), (button) => button.textContent);

it('shows a phone that may only watch what is asked, and leads it to pairing', async () => {
  control.canControl = false;
  control.viewOnly = true;
  await mount('a1', waiting);
  expect(container.querySelector('.chat-request')?.textContent).toContain('new line');
  expect(answers()).toEqual(['Enable replies']);
  container.querySelector<HTMLButtonElement>('.chat-request button')?.click();
  expect(onNeedsPairing).toHaveBeenCalledOnce();
  expect(composer().disabled).toBe(true);
  expect(composer().placeholder).toBe('Enable replies to message Claude Code');
  const stop = container.querySelector<HTMLButtonElement>('[aria-label="Stop response"]');
  expect(stop?.disabled).toBe(true);
  expect(sendChatAction).not.toHaveBeenCalled();
});

it('invites only to what a phone can do in an empty chat', async () => {
  const empty = () => container.querySelector('.chat-empty')?.textContent;
  await mount('a1', { ...frame, items: [] });
  expect(empty()).toContain('What would you like to work on?');
  expect(empty()).not.toMatch(/@|drop|paste/);
  dispose();
  control.viewOnly = true;
  await mount('a1', { ...frame, items: [] });
  expect(empty()).toContain('No messages yet');
});

it('keeps the answers on a paired phone while it reconnects', async () => {
  control.canControl = false;
  await mount('a1', waiting);
  expect(answers()).toEqual(['Allow once', 'Decline']);
  expect(composer().disabled).toBe(true);
});

it('keeps file links from replacing the phone route', async () => {
  await mount();
  const link = container.querySelector<HTMLAnchorElement>('a[href^="#parallel-code-file="]');
  expect(link).not.toBeNull();
  const click = new MouseEvent('click', { bubbles: true, cancelable: true });
  link?.dispatchEvent(click);
  expect(click.defaultPrevented).toBe(true);
});

it('opens an image the agent links to full screen, from its task folder', async () => {
  await mount('a1', {
    ...frame,
    items: [{ id: 'a', kind: 'assistant', text: 'Here is [the screenshot](shots/home.png).' }],
  });
  container.querySelector<HTMLAnchorElement>('a')?.click();
  await settle();
  expect(fetchTaskImage).toHaveBeenCalledWith('t1', 'shots/home.png');
  const viewer = document.querySelector('[role="dialog"][aria-label="shots/home.png"]');
  expect(viewer?.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,AQID');
  viewer?.querySelector('button')?.click();
  await settle();
  expect(document.querySelector('[aria-label="shots/home.png"]')).toBeNull();
});

it('leaves links to other files closed on the phone', async () => {
  await mount();
  container.querySelector<HTMLAnchorElement>('a[href^="#parallel-code-file="]')?.click();
  await settle();
  expect(fetchTaskImage).not.toHaveBeenCalled();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it('keeps in-page links in agent output from changing the phone route', async () => {
  await mount('a1', {
    ...frame,
    items: [{ id: 'a', kind: 'assistant', text: 'See [the other task](#/task/t2).' }],
  });
  const link = container.querySelector<HTMLAnchorElement>('a[href="#/task/t2"]');
  expect(link).not.toBeNull();
  const click = new MouseEvent('click', { bubbles: true, cancelable: true });
  link?.dispatchEvent(click);
  expect(click.defaultPrevented).toBe(true);
});

it('keeps a follow-up queued in one chat out of every other chat', async () => {
  // Ordinary phone pairing links use HTTP, where crypto.randomUUID is unavailable.
  vi.stubGlobal('crypto', {});
  // Both conversations are new, so neither has a thread id to tell them apart yet.
  const busy: AgentChatState = { status: 'working', items: [], requests: [] };
  await mount('a1', busy);
  typeDraft('Meant for the first task');
  submitDraft();
  await settle();
  expect(container.querySelector('[aria-label="Queued messages"]')).not.toBeNull();
  dispose();

  await mount('a2', busy);
  expect(container.querySelector('[aria-label="Queued messages"]')).toBeNull();
  expect(container.textContent).not.toContain('Meant for the first task');
});

it("shows the agent's error and says when the chat has stopped", async () => {
  const push = await mount();
  expect(container.querySelector('[role="alert"]')).toBeNull();
  push({ ...frame, status: 'closed', error: 'Claude exited unexpectedly.' });
  await settle();
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    'Claude exited unexpectedly.',
  );
  expect(container.textContent).toContain('This chat has stopped');
  expect(container.textContent).toContain('Fixed it.');
});
