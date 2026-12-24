import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import type { AgentChatState } from '../../electron/shared/agent-chat-types';
import type { RemoteAgent } from '../../electron/remote/protocol';
import { ChatDetail } from './ChatDetail';
import { ApiError, fetchTaskImage, sendProjectChatMessage } from './api';
import { projectChatDraftKey, readLocal, writeLocal } from './storage';
import { sendChatAction, watchChat } from './ws';

const control = vi.hoisted(() => ({
  canControl: true,
  viewOnly: false,
  /** What the desktop reports as waiting for Project chat. */
  wait: (_wait: Pick<RemoteAgent, 'waiting' | 'waitReason' | 'threads'>) => {},
}));
vi.mock('./ws', async () => {
  const { createSignal } = await import('solid-js');
  const [wait, setWait] = createSignal<Pick<RemoteAgent, 'waiting' | 'waitReason' | 'threads'>>({});
  control.wait = setWait;
  return {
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
      {
        agentId: 'planner',
        taskId: 'kanban-agent-p1',
        taskName: 'Project chat',
        projectName: 'Acme',
        status: 'running',
        attention: 'active',
        agentName: 'Claude Code',
        kind: 'chat',
        projectChat: 'p1',
        ...wait(),
      },
    ],
    status: () => 'connected',
    canControl: () => control.canControl,
    viewOnly: () => control.viewOnly,
    watchChat: vi.fn(() => vi.fn()),
    sendChatAction: vi.fn(async () => {}),
  };
});

vi.mock('./api', async (original) => ({
  ApiError: (await original<typeof import('./api')>()).ApiError,
  fetchTaskImage: vi.fn(async () => 'data:image/png;base64,AQID'),
  sendProjectChatMessage: vi.fn(async () => ({ status: 'sending' })),
}));

let container: HTMLDivElement;
let dispose: () => void;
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

const needsPairing = vi.fn();
const openTask = vi.fn();
async function mount(agentId = 'a1', initial = frame, projectChat?: string) {
  dispose = render(
    () => (
      <ChatDetail
        agentId={agentId}
        taskName="Chat"
        projectChat={projectChat}
        onBack={() => {}}
        onNeedsPairing={needsPairing}
        onOpenTask={openTask}
      />
    ),
    container,
  );
  const push = vi.mocked(watchChat).mock.calls.at(-1)?.[1];
  if (!push) throw new Error('The chat was not watched');
  // Frames arrive as fresh JSON; the screen keeps the first one and updates it in place.
  push(structuredClone(initial));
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
  control.wait({ waiting: undefined, waitReason: undefined, threads: undefined });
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
  expect(needsPairing).toHaveBeenCalledOnce();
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

describe('Project chat', () => {
  const working: AgentChatState = { ...frame, status: 'working', startedAt: 1 };
  const open = (initial = frame) => mount('planner', initial, 'p1');
  const say = async (text: string) => {
    typeDraft(text);
    submitDraft();
    await settle();
  };
  const line = () => container.querySelector('.chat-queue')?.textContent ?? '';

  it('sends a message by the desktop’s rules, mid-turn too, and says what waits and why', async () => {
    await open(working);
    expect(composer().placeholder).toBe('Message Project chat…');
    vi.mocked(sendProjectChatMessage).mockImplementationOnce(async () => {
      control.wait({ waiting: 1, waitReason: 'Project chat is working.' });
      return { status: 'waiting', reason: 'Project chat is working.' };
    });
    await say('Add a dark theme');
    expect(sendProjectChatMessage).toHaveBeenCalledExactlyOnceWith('p1', 'Add a dark theme');
    expect(sendChatAction).not.toHaveBeenCalled();
    expect(composer().value).toBe('');
    expect(line()).toBe('1 message waits. Project chat is working.');

    // The reason follows the desktop, and goes with the last message.
    control.wait({ waiting: 2, waitReason: 'Project chat is waiting for an answer.' });
    expect(line()).toBe('2 messages wait. Project chat is waiting for an answer.');
    control.wait({ waiting: 1, waitReason: undefined });
    expect(line()).toBe('1 message waits for Project chat.');
    control.wait({ waiting: undefined });
    expect(line()).toBe('');
  });

  it('unfolds what the desktop lists as threads, and leads to a task the phone knows', async () => {
    control.wait({
      threads: {
        needYou: 1,
        others: '1 proposed',
        groups: [
          {
            name: 'Needs you',
            threads: [
              { taskId: 't2', name: 'Other chat', line: 'Run npm test?' },
              { taskId: 'gone', name: 'Gone', line: 'Closed meanwhile' },
            ],
          },
          { name: 'Proposed', threads: [{ name: 'Docs', line: 'Write the guide' }] },
        ],
      },
    });
    await open();
    const count = container.querySelector<HTMLButtonElement>('.mobile-thread-count');
    expect(count?.querySelector('span')?.textContent).toBe('1 needs you · 1 proposed');
    expect(container.querySelector('.mobile-thread-list')).toBeNull();
    count?.click();
    expect(count?.getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelector('.mobile-thread-list')?.textContent).toContain(
      'Write the guide',
    );
    const links = container.querySelectorAll<HTMLButtonElement>('button.mobile-thread');
    expect(links).toHaveLength(1);
    links[0]?.click();
    expect(openTask).toHaveBeenCalledExactlyOnceWith('t2');
  });

  it('shows a message on its way in the conversation', async () => {
    await open();
    await say('Add a dark theme');
    expect(container.querySelector('.chat-user-sending')?.textContent).toContain(
      'Add a dark theme',
    );
    expect(line()).toBe('');
  });

  it('keeps answers and Stop between the phone and the agent', async () => {
    await open(working);
    container.querySelector<HTMLButtonElement>('[aria-label="Stop response"]')?.click();
    await settle();
    expect(sendChatAction).toHaveBeenCalledExactlyOnceWith('planner', 'interrupt', undefined);
  });

  it('says that messages wait while the chat is stopped, and takes them', async () => {
    await open({ ...frame, status: 'closed' });
    expect(container.textContent).toContain(
      'This chat has stopped. Messages wait until it runs again on your computer.',
    );
    vi.mocked(sendProjectChatMessage).mockResolvedValueOnce({ status: 'waiting' });
    await say('For later');
    expect(sendProjectChatMessage).toHaveBeenCalledOnce();
    expect(composer().value).toBe('');
  });

  it('shares its unsent message with the screen of a Project chat that does not run', async () => {
    writeLocal(projectChatDraftKey('p1'), 'Half an idea');
    await open();
    expect(composer().value).toBe('Half an idea');
    typeDraft('Half an idea, and more');
    expect(readLocal(projectChatDraftKey('p1'))).toBe('Half an idea, and more');
  });

  it('gives a message back that is longer than Project chat takes from a phone', async () => {
    await open();
    await say('x'.repeat(4001));
    expect(sendProjectChatMessage).not.toHaveBeenCalled();
    expect(composer().value).toHaveLength(4001);
    expect(container.querySelector('.chat-error')?.textContent).toContain('4000 characters');
  });

  it('asks to pair again when the desktop no longer knows the phone, keeping the message', async () => {
    localStorage.setItem('parallel-code-paired-token', 'revoked');
    vi.mocked(sendProjectChatMessage).mockRejectedValueOnce(new ApiError('Not paired', 401));
    await open();
    await say('Add a dark theme');
    expect(needsPairing).toHaveBeenCalledOnce();
    expect(localStorage.getItem('parallel-code-paired-token')).toBeNull();
    expect(composer().value).toBe('Add a dark theme');

    // Any other failure is just shown.
    vi.mocked(sendProjectChatMessage).mockRejectedValueOnce(new ApiError('Server error', 500));
    submitDraft();
    await settle();
    expect(needsPairing).toHaveBeenCalledOnce();
    expect(container.querySelector('.chat-error')?.textContent).toContain('Server error');
  });

  it('invites to plan rather than to describe a change', async () => {
    const empty = () => container.querySelector('.chat-empty')?.textContent;
    await open({ ...frame, items: [] });
    expect(empty()).toContain('What’s next for Acme?');
    dispose();
    control.viewOnly = true;
    await open({ ...frame, items: [] });
    expect(empty()).toContain('No messages yet');
  });
});
