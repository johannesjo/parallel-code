import { render } from 'solid-js/web';
import { batch } from 'solid-js';
import { createStore, reconcile } from 'solid-js/store';
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ChatView, type ChatProps } from './ChatView';
import { appendComposerImages, composerMemoryFor } from './composer-memory';
import type { SavedQueue } from './composer-state';
import type { AgentChatState, ChatItem } from '../../../electron/shared/agent-chat-types';
import { mod } from '../../lib/platform';
import type { OwnMessage } from '../../lib/project-chat-outbox';
import { highlightLines } from '../../lib/shiki-highlighter';

let container: HTMLDivElement;
let dispose: (() => void) | undefined;
// `props` is the plain record each test reads and patches; `live` is the store the
// view renders from, updated the way the app updates it: frames reconciled by id.
let props: ChatProps;
let live: ChatProps;
let setLive: (key: keyof ChatProps, value: unknown) => void;
let setFrame: (state: AgentChatState) => void;
let scope: object;
const send = vi.fn(async () => {});
const respond = vi.fn(async () => {});
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
async function update(patch: Partial<ChatProps> = {}) {
  props = { ...props, ...patch };
  batch(() => {
    for (const [key, value] of Object.entries(props) as [keyof ChatProps, unknown][])
      if (key === 'state') setFrame(value as AgentChatState);
      else setLive(key, value);
  });
  await settle();
}
async function act(action: () => unknown) {
  await action();
  await settle();
}
function mount() {
  dispose = render(() => <ChatView {...live} />, container);
}
const composer = () => {
  const input = container.querySelector('textarea');
  if (!input) throw new Error('Chat composer is missing');
  return input;
};
const button = (label: string) => {
  const element = Array.from(container.querySelectorAll('button')).find(
    (button) => button.textContent === label || button.getAttribute('aria-label') === label,
  );
  if (!element) throw new Error(`Missing button: ${label}`);
  return element;
};
/** Types `text` at the end of the draft one character at a time, as a keyboard does. */
async function type(text: string) {
  for (const data of text) {
    const input = composer();
    input.value += data;
    input.setSelectionRange(input.value.length, input.value.length);
    await act(() => input.dispatchEvent(new InputEvent('input', { data, bubbles: true })));
  }
}
/** The file suggestions open above the message box, named by path. */
const fileOptions = () =>
  Array.from(container.querySelectorAll('[aria-label="Files"] [role="option"]'), (option) =>
    option.getAttribute('title'),
  );
const fileOption = (path: string) => {
  const option = container.querySelector<HTMLElement>(
    `[aria-label="Files"] [role="option"][title="${path}"]`,
  );
  if (!option) throw new Error(`Missing file option: ${path}`);
  return option;
};
async function pickFile(path: string) {
  await type(' @');
  await act(() => fileOption(path).click());
}
async function drop(files: File[]) {
  const event = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', { value: { files, types: ['Files'] } });
  await act(async () => {
    composer().dispatchEvent(event);
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}
const screenshot = () => new File(['image data'], 'screen.png', { type: 'image/png' });
const enter = (init: KeyboardEventInit = {}) =>
  composer().dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init }),
  );

// The first highlight loads shiki and its grammar, which on a busy machine takes
// longer than `vi.waitFor` waits; loaded here, it counts against no test's wait.
beforeAll(async () => {
  await highlightLines('const a = 1;', 'ts');
});

beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement('div');
  document.body.append(container);
  scope = {};
  props = {
    agentName: 'Claude',
    state: {
      status: 'ready',
      threadId: 'thread',
      items: [{ id: 'u', kind: 'user', text: 'Earlier prompt' }],
      requests: [],
    },
    draft: 'Keep my draft',
    disabled: false,
    active: true,
    memoryScope: scope,
    onDraft: (draft) => {
      props = { ...props, draft };
      setLive('draft', draft);
    },
    onSend: send,
    onStop: vi.fn(async () => {}),
    onRespond: respond,
    onActions: vi.fn(),
    onSelectModel: vi.fn(async () => {}),
    onReloadModels: vi.fn(async () => {}),
  };
  const [store, setStore] = createStore({} as ChatProps);
  // eslint-disable-next-line solid/reactivity -- spread into the view, which tracks it
  live = store;
  // A store setter calls a function value as an updater, so callbacks go in wrapped.
  setLive = (key, value) =>
    (setStore as (key: string, value: unknown) => void)(
      key,
      typeof value === 'function' ? () => value : value,
    );
  setFrame = (state) => setStore('state', reconcile(structuredClone(state)));
  for (const [key, value] of Object.entries(props)) setLive(key as keyof ChatProps, value);
  mount();
});
afterEach(() => {
  dispose?.();
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('replaces the default empty state with the one the host gives', async () => {
  const empty = () => container.querySelector('.chat-empty')?.textContent ?? '';
  await update({ state: { ...props.state, items: [] } });
  expect(empty()).toContain('What would you like to work on?');

  await update({ empty: { title: 'Plan the project', text: 'Describe a goal.' } });
  expect(empty()).toBe('Plan the projectDescribe a goal.');
});

it('offers the host’s first step in the empty state, and not while it already waits', async () => {
  const run = vi.fn();
  const invitation = { title: 'Plan the project', text: 'Describe a goal.' };
  const action = { label: 'Set up this project', hint: 'Nothing starts yet.', run };
  await update({
    state: { ...props.state, items: [] },
    empty: { ...invitation, action: { ...action, disabled: false } },
  });
  const offered = () =>
    container.querySelector<HTMLButtonElement>('.chat-empty-action button') ?? undefined;
  expect(offered()?.textContent).toBe('Set up this project');
  await act(() => offered()?.click());
  expect(run).toHaveBeenCalledOnce();

  await update({ empty: { ...invitation, action: { ...action, disabled: true } } });
  expect(offered()?.disabled).toBe(true);
});

it('keeps a rejected draft in the composer and exposes its focus to the app', async () => {
  send.mockRejectedValueOnce(new Error('Agent disconnected'));
  await update();
  composer().focus();
  expect(document.activeElement).toBe(composer());
  await act(() => enter());
  expect(send).toHaveBeenCalledWith('Keep my draft', []);
  expect(composer().value).toBe('Keep my draft');
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Agent disconnected');
});

it('empties the composer at once and shows the message as sending until the agent has it', async () => {
  let accept = () => {};
  send.mockImplementationOnce(() => new Promise<void>((resolve) => (accept = resolve)));
  await act(() => enter());
  expect(composer().value).toBe('');
  const sending = () => container.querySelector('.chat-user-sending');
  expect(sending()?.textContent).toContain('Keep my draft');
  // The agent starts its turn before it confirms the message: Stop appears, and
  // Send keeps its place but has nothing to queue.
  await update({ state: { ...props.state, status: 'working' } });
  expect(button('Stop response').style.visibility).toBe('visible');
  expect((button('Queue message') as HTMLButtonElement).disabled).toBe(true);
  await act(() => accept());
  expect(sending()).not.toBeNull();
  await update({
    state: {
      ...props.state,
      items: [...props.state.items, { id: 'u2', kind: 'user', text: 'Keep my draft' }],
    },
  });
  expect(sending()).toBeNull();
  expect(container.querySelectorAll('.chat-user-message')).toHaveLength(2);
});

it.each(['text', 'image'])(
  'keeps a rejected message separate from a new %s draft',
  async (kind) => {
    let reject = (_error: Error) => {};
    send.mockImplementationOnce(() => new Promise<void>((_, fail) => (reject = fail)));
    if (kind === 'text') await drop([screenshot()]);
    await act(() => enter());
    expect(composer().value).toBe('');
    if (kind === 'text') await update({ draft: 'Something newer' });
    else await drop([screenshot()]);
    await act(() => reject(new Error('Agent disconnected')));
    expect(container.querySelector('.chat-user-sending')).toBeNull();
    expect(composer().value).toBe(kind === 'text' ? 'Something newer' : '');
    expect(container.querySelectorAll('.chat-context-chips img')).toHaveLength(
      kind === 'text' ? 0 : 1,
    );
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Agent disconnected');
    expect(container.querySelector('.chat-queue')?.textContent).toContain('Keep my draft');
    await act(() => button('Retry queued message').click());
    expect(send).toHaveBeenLastCalledWith(
      'Keep my draft',
      kind === 'text' ? [expect.objectContaining({ name: 'screen.png' })] : [],
    );
  },
);

it('keeps the submitted message visible and its conversation open until a fresh frame arrives', async () => {
  await update({ onNewChat: vi.fn() });
  await act(() => enter());
  await act(() => button('More actions').click());
  const newChat = () => document.querySelector<HTMLButtonElement>('[role="menuitem"]');
  expect(newChat()?.textContent).toBe('New chat');
  expect(newChat()?.disabled).toBe(true);
  expect(container.querySelector('.chat-user-sending')?.textContent).toContain('Keep my draft');
  await update({ state: { ...props.state, startedAt: 1 } });
  expect(newChat()?.disabled).toBe(false);
  expect(container.querySelector('.chat-user-sending')).toBeNull();
});

it('keeps an in-progress draft focused when a request arrives', async () => {
  await update();
  composer().focus();
  await update({
    state: {
      ...props.state,
      status: 'working',
      requests: [{ id: 'approval', kind: 'approval', text: 'Run tests?', since: 1 }],
    },
  });
  expect(document.activeElement).toBe(composer());
  expect(composer().value).toBe('Keep my draft');
  expect(container.querySelector('.chat-request')?.textContent).toContain('Run tests?');
});

it('gives the host a place for its cards, with a pending request nearer the prompt box', async () => {
  dispose?.();
  let place: HTMLElement | undefined;
  await update({ onCardsPlace: (next) => (place = next) });
  mount();
  const card = document.createElement('section');
  card.className = 'host-card';
  place?.append(card);
  await update({
    state: {
      ...props.state,
      requests: [{ id: 'approval', kind: 'approval', text: 'Run tests?', since: 1 }],
    },
  });
  const order = Array.from(
    container.querySelectorAll(
      '.chat-transcript, .chat-progress, .host-card, .chat-request, .chat-composer',
    ),
    (element) => element.classList[0],
  );
  // The status row is empty between turns: below the card, it would be a gap.
  expect(order).toEqual([
    'chat-transcript',
    'chat-progress',
    'host-card',
    'chat-request',
    'chat-composer',
  ]);
});

it('tells the host where its cards go in each conversation, and when the place is gone', async () => {
  dispose?.();
  let place: HTMLElement | undefined;
  await update({ onCardsPlace: (next) => (place = next) });
  mount();
  const first = place;
  expect(container.contains(first ?? null)).toBe(true);
  await update({ state: { ...props.state, threadId: 'another-thread' } });
  expect(place).not.toBe(first);
  expect(container.contains(place ?? null)).toBe(true);
  dispose?.();
  dispose = undefined;
  expect(place).toBeUndefined();
});

it("keeps the keyboard out of the host's cards while a request leaves them no room", async () => {
  dispose?.();
  const resized = new Map<Element, () => void>();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(element: Element) {
        resized.set(element, () => this.callback([], this as unknown as ResizeObserver));
      }
      disconnect() {}
    },
  );
  let place: HTMLElement | undefined;
  await update({ onCardsPlace: (next) => (place = next) });
  mount();
  // happy-dom has no layout, so the height a request leaves the cards is faked.
  const leave = (height: number) => {
    if (!place) throw new Error('No place offered');
    Object.defineProperty(place, 'clientHeight', { value: height, configurable: true });
    resized.get(place)?.();
    return place.inert;
  };
  expect(leave(0)).toBe(true);
  expect(leave(120)).toBe(false);
});

it('returns focus to the surviving composer after a streamed request disappears', async () => {
  let release = () => {};
  respond.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  await update({ draft: '' });
  composer().focus();
  await update({
    state: {
      ...props.state,
      status: 'working',
      requests: [{ id: 'approval', kind: 'approval', text: 'Run tests?', since: 1 }],
    },
  });
  expect(document.activeElement?.textContent).toBe('Allow once');
  await act(() => (document.activeElement as HTMLButtonElement).click());
  await update({ state: { ...props.state, requests: [] } });
  await act(() => release());
  expect(document.activeElement).toBe(composer());
});

it('leaves the keyboard closed on a touch-only screen once a request is answered', async () => {
  const touchOnly = '(hover: none) and (pointer: coarse)';
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === touchOnly }));
  onTestFinished(() => void vi.unstubAllGlobals());
  await update({
    draft: '',
    state: {
      ...props.state,
      status: 'working',
      requests: [{ id: 'approval', kind: 'approval', text: 'Run tests?', since: 1 }],
    },
  });
  button('Allow once').focus();
  await act(() => button('Allow once').click());
  await update({ state: { ...props.state, requests: [] } });
  expect(respond).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(document.body);
});

it('lets the app hand the keyboard to a pending question', async () => {
  const sidebar = document.createElement('button');
  document.body.append(sidebar);
  const actions = () => vi.mocked(props.onActions).mock.calls[0]?.[0];
  try {
    expect(actions()?.focusRequest()).toBe(false);
    // The question arrives while the user is elsewhere, so it waits for them.
    sidebar.focus();
    await update({
      state: {
        ...props.state,
        status: 'working',
        requests: [
          {
            id: 'question',
            kind: 'question',
            text: 'Claude needs your input',
            since: 1,
            questions: [
              {
                id: 'scope',
                question: 'Which scope?',
                isSecret: false,
                options: [{ label: 'Narrow', description: '' }],
              },
            ],
          },
        ],
      },
    });
    expect(document.activeElement).toBe(sidebar);
    // Unsent text keeps the composer: Enter there means "send my message".
    expect(composer().value).toBe('Keep my draft');
    expect(actions()?.focusRequest()).toBe(false);
    expect(document.activeElement).toBe(sidebar);
    // A bare `!` leaves the field empty, but it is still the user's shell draft.
    await update({ draft: '!', onShell: vi.fn(async () => {}) });
    expect(composer().value).toBe('');
    expect(actions()?.focusRequest()).toBe(false);
    // Coming back to the chat otherwise answers it from the keyboard.
    await update({ draft: '' });
    expect(actions()?.focusRequest()).toBe(true);
    expect(document.activeElement?.firstChild?.textContent).toBe('Narrow');
    const shot = { name: 'shot.png', mediaType: 'image/png' as const, data: 'TUFSSw==' };
    await act(() =>
      appendComposerImages(composerMemoryFor(scope, props.agentName, 'thread'), [shot]),
    );
    expect(actions()?.focusRequest()).toBe(false);
  } finally {
    sidebar.remove();
  }
});

it('hands the keyboard to the request with a half-written answer, not the first one', async () => {
  const approval = { kind: 'approval' as const, text: 'Run this command', since: 1 };
  await update({
    draft: '',
    state: {
      ...props.state,
      status: 'working',
      requests: [
        { ...approval, id: 'first' },
        { ...approval, id: 'second' },
      ],
    },
  });
  const notes = container.querySelectorAll<HTMLInputElement>('.chat-request-instead');
  expect(notes).toHaveLength(2);
  const actions = vi.mocked(props.onActions).mock.calls[0]?.[0];
  expect(actions?.focusRequest()).toBe(true);
  expect(document.activeElement?.textContent).toContain('Allow once');

  // Enter on the first request's default would approve it.
  const cards = container.querySelectorAll('.chat-request');
  expect(actions?.focusRequest(cards[1])).toBe(true);
  expect(cards[1].contains(document.activeElement)).toBe(true);
  notes[1].value = 'Use pnpm';
  expect(actions?.focusRequest()).toBe(true);
  expect(document.activeElement).toBe(notes[1]);
  // A click on the other request is about that one.
  expect(actions?.focusRequest(cards[0])).toBe(true);
  expect(cards[0].contains(document.activeElement)).toBe(true);
});

// The composer must not move under the cursor: the controls a draft unlocks keep their
// place and only turn visible or enabled.
it('reveals Interrupt and Send in place when the user types while the agent works', async () => {
  await update({ draft: '', state: { ...props.state, status: 'working' } });
  const interrupt = button('Interrupt and send now');
  const queue = button('Queue message') as HTMLButtonElement;
  expect(interrupt.style.visibility).toBe('hidden');
  expect(queue.disabled).toBe(true);
  await type('Next');
  expect(button('Interrupt and send now')).toBe(interrupt);
  expect(interrupt.style.visibility).toBe('visible');
  expect(button('Queue message')).toBe(queue);
  expect(queue.disabled).toBe(false);
});

it('keeps the Stop slot while idle, so a turn starting does not move the controls', async () => {
  const stop = button('Stop response');
  expect(stop.style.visibility).toBe('hidden');
  await update({ state: { ...props.state, status: 'working' } });
  expect(button('Stop response')).toBe(stop);
  expect(stop.style.visibility).toBe('visible');
});

it('queues during execution, then sends once after the agent becomes ready', async () => {
  await update({ state: { ...props.state, status: 'working' } });
  await act(() => button('Queue message').click());
  expect(send).not.toHaveBeenCalled();
  expect(props.draft).toBe('');
  expect(container.querySelector('.chat-queue')?.textContent).toContain('Keep my draft');
  await update({ state: { ...props.state, status: 'ready' } });
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith('Keep my draft', []);
  expect(container.querySelector('.chat-queue')).toBeNull();
});

it('adds a viewer image to the existing draft while the agent is working', async () => {
  const shot = { name: 'shot.png', mediaType: 'image/png' as const, data: 'TUFSSw==' };
  await update({ state: { ...props.state, status: 'working' } });
  await act(() =>
    appendComposerImages(composerMemoryFor(scope, props.agentName, 'thread'), [shot]),
  );
  expect(send).not.toHaveBeenCalled();
  expect(container.querySelector('.chat-queue')).toBeNull();
  expect(container.querySelector('.chat-image-chip')?.textContent).toContain(shot.name);
  expect(composer().value).toBe('Keep my draft');

  await update({ state: { ...props.state, status: 'ready' } });
  expect(send).not.toHaveBeenCalled();
  await act(() => button('Send message').click());
  expect(send).toHaveBeenCalledWith('Keep my draft', [shot]);
});

it('reports a prompt as submitted when the user queues it, not when the queue delivers it', async () => {
  const onSubmit = vi.fn();
  await update({ onSubmit, state: { ...props.state, status: 'working' } });
  await act(() => button('Queue message').click());
  expect(onSubmit).toHaveBeenCalledOnce();
  await update({ state: { ...props.state, status: 'ready' } });
  expect(props.onSend).toHaveBeenCalledOnce();
  expect(onSubmit).toHaveBeenCalledOnce();
});

it('reports an interrupting prompt as submitted, but not a plain stop', async () => {
  const onSubmit = vi.fn();
  await update({ onSubmit, draft: '', state: { ...props.state, status: 'working' } });
  await act(() => button('Stop response').click());
  expect(props.onStop).toHaveBeenCalledOnce();
  expect(onSubmit).not.toHaveBeenCalled();
  await type('Next');
  await act(() => button('Interrupt and send now').click());
  expect(onSubmit).toHaveBeenCalledOnce();
});

it('queues follow-ups while the agent is still acknowledging the current message', async () => {
  let accept = () => {};
  send.mockImplementationOnce(() => new Promise<void>((resolve) => (accept = resolve)));
  await act(() => enter());
  await update({ draft: 'Follow-up', state: { ...props.state, status: 'working' } });
  await drop([screenshot()]);
  expect(container.querySelector('.chat-context-chips')?.textContent).toContain('screen.png');
  expect(button('Queue message').disabled).toBe(false);
  await act(() => enter());
  expect(composer().value).toBe('');
  expect(container.querySelector('.chat-queue')?.textContent).toContain('Follow-up');
  await act(() => accept());
  expect(send).toHaveBeenCalledTimes(1);
  await update({ state: { ...props.state, status: 'ready' } });
  expect(send.mock.calls).toEqual([
    ['Keep my draft', []],
    ['Follow-up', [expect.objectContaining({ name: 'screen.png' })]],
  ]);
});

it('waits for the next turn when a send receipt arrives before its chat frame', async () => {
  await update({ state: { ...props.state, status: 'working', startedAt: 1 } });
  await act(() => enter());
  await update({ draft: 'Second follow-up' });
  await act(() => enter());
  await update({ state: { ...props.state, status: 'ready', error: 'Previous turn failed' } });
  await act(() => button('Retry queued message').click());
  expect(button('Retry queued message').disabled).toBe(true);
  expect(send.mock.calls).toEqual([['Keep my draft', []]]);
  await update({ draft: 'Third follow-up' });
  await act(() => button('Queue message').click());
  expect(send).toHaveBeenCalledTimes(1);
  // A throttled phone frame can skip the entire working interval of a short turn.
  await update({ state: { ...props.state, startedAt: 2, error: undefined } });
  expect(send.mock.calls).toEqual([
    ['Keep my draft', []],
    ['Second follow-up', []],
  ]);
  await update({ state: { ...props.state, startedAt: 3 } });
  expect(send).toHaveBeenCalledTimes(3);
  expect(send).toHaveBeenLastCalledWith('Third follow-up', []);
});

/** A mid-turn reader scrolled 100px into a log where the bottom is 700px down. */
async function scrolledBackMidTurn() {
  // happy-dom has no layout: fake a 300px viewport over 1000px of log.
  const log = container.querySelector<HTMLElement>('.chat-scroll');
  if (!log) throw new Error('Chat log is missing');
  let top = 0;
  Object.defineProperty(log, 'scrollHeight', { get: () => 1000 });
  Object.defineProperty(log, 'clientHeight', { get: () => 300 });
  Object.defineProperty(log, 'scrollTop', {
    get: () => top,
    set: (value: number) => (top = Math.max(0, Math.min(value, 700))),
  });
  await update({ state: { ...props.state, status: 'working' } });
  top = 100;
  log.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true }));
  return () => top;
}

it('brings a scrolled reader back to the latest message when they queue one', async () => {
  const top = await scrolledBackMidTurn();
  await act(() => button('Queue message').click());
  expect(container.querySelector('.chat-queue')?.textContent).toContain('Keep my draft');
  expect(top()).toBe(700);
});

it('brings a scrolled reader back to the latest message when they interrupt and send', async () => {
  const top = await scrolledBackMidTurn();
  await act(() => button('Interrupt and send now').click());
  expect(props.onStop).toHaveBeenCalledTimes(1);
  expect(top()).toBe(700);
});

describe('messages the host queues for the agent', () => {
  const add = vi.fn(async (_text: string): Promise<'sending' | 'waiting'> => 'sending');
  const host = (waiting = '') => update({ hostQueue: { add, waiting } });
  const status = (next: AgentChatState['status'], more: Partial<AgentChatState> = {}) =>
    update({ state: { ...props.state, status: next, ...more } });
  const say = async (text: string) => {
    await update({ draft: text });
    await act(() => enter());
  };
  const handed = () => add.mock.calls.map((call) => call[0]);
  /** The message shown in the log until the agent's own copy arrives. */
  const copy = () => container.querySelector('.chat-user-sending')?.textContent ?? '';
  /** What the user is told above the prompt box. */
  const line = () => container.querySelector('.chat-queue')?.textContent ?? '';
  /** Leaves the next hand-over open until the returned function answers it. */
  function pendingHandOver() {
    let answer: (outcome: 'sending' | 'waiting') => void = () => {};
    add.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    return (outcome: 'sending' | 'waiting') => act(() => answer(outcome));
  }
  beforeEach(() => host());

  it('takes them at any time: mid-turn, after an error and while the chat is stopped', async () => {
    for (const [now, error] of [
      ['working', undefined],
      ['ready', 'Usage limit reached'],
      ['closed', undefined],
      ['starting', undefined],
    ] as const) {
      await status(now, { error });
      add.mockResolvedValueOnce('waiting');
      await say(`Idea while ${now}`);
      expect(handed().at(-1)).toBe(`Idea while ${now}`);
      expect(composer().value).toBe('');
    }
    expect(send).not.toHaveBeenCalled();
    // The host keeps the order, so nothing here can overtake what waits there.
    await status('working');
    await update({ draft: 'Next' });
    expect(container.querySelector('.chat-interrupt')).toBeNull();
    expect(button('Send message').disabled).toBe(false);
  });

  it('shows one as sending at once, until the agent has it', async () => {
    const answer = pendingHandOver();
    await say('Add a dark theme');
    expect(copy()).toContain('Add a dark theme');
    expect(line()).toBe('');
    await answer('sending');
    expect(copy()).toContain('Add a dark theme');
    await status('working', { startedAt: 2 });
    expect(copy()).toContain('Add a dark theme');
    await status('working', {
      items: [...props.state.items, { id: 'new', kind: 'user', text: 'Add a dark theme' }],
    });
    expect(copy()).toBe('');
  });

  it('leaves one that has to wait out of the log and says so above the prompt box', async () => {
    await status('working');
    const answer = pendingHandOver();
    await say('And a light one');
    expect(copy()).toBe('');
    expect(line()).toBe('Sending…');
    // The host says what waits before it answers.
    await host('1 message waits. Project chat is working.');
    expect(line()).toBe('1 message waits. Project chat is working.');
    await answer('waiting');
    expect(line()).toBe('1 message waits. Project chat is working.');
    await host('');
    expect(line()).toBe('');

    // Idle, yet something only the host knows of holds it.
    await status('ready');
    add.mockResolvedValueOnce('waiting');
    await say('Try blue');
    expect(copy()).toBe('');

    // Work the agent left running counts as busy as well.
    await status('ready', { backgroundTasks: 1 });
    const later = pendingHandOver();
    await say('And green');
    expect(copy()).toBe('');
    await later('waiting');
  });

  it('keeps the order of messages sent in quick succession, and shows the first until it lands', async () => {
    const first = pendingHandOver();
    const second = pendingHandOver();
    await say('One');
    await say('Two');
    expect(handed()).toEqual(['One']);
    await first('sending');
    expect(handed()).toEqual(['One', 'Two']);
    await second('waiting');
    expect(copy()).toContain('One');
    expect(container.querySelectorAll('.chat-user-sending')).toHaveLength(1);
    await status('working', {
      startedAt: 2,
      items: [...props.state.items, { id: 'one', kind: 'user', text: 'One' }],
    });
    expect(copy()).toBe('');
  });

  it('hands over the rest after the user has left the chat', async () => {
    const first = pendingHandOver();
    await say('One');
    await say('Two');
    dispose?.();
    await first('sending');
    expect(handed()).toEqual(['One', 'Two']);
    mount();
    await settle();
    expect(line()).toBe('');
    expect(add).toHaveBeenCalledTimes(2);
  });

  it('gives one the host refuses back, or keeps it to retry beside a newer draft', async () => {
    add.mockRejectedValueOnce(new Error('No connection'));
    await say('Add a dark theme');
    expect(composer().value).toBe('Add a dark theme');
    expect(copy()).toBe('');
    expect(container.querySelector('.chat-error')?.textContent).toContain('No connection');

    let refuse: (err: Error) => void = () => {};
    add.mockReturnValueOnce(new Promise((_, reject) => (refuse = reject)));
    await status('working');
    await act(() => enter());
    await update({ draft: 'Next idea' });
    await act(() => refuse(new Error('No connection')));
    expect(composer().value).toBe('Next idea');
    expect(line()).toContain('Queue paused');
    expect(line()).toContain('Add a dark theme');
    // The host takes it mid-turn as well.
    add.mockResolvedValueOnce('waiting');
    await act(() => button('Retry queued message').click());
    expect(handed()).toEqual(['Add a dark theme', 'Add a dark theme', 'Add a dark theme']);
    expect(line()).toBe('');
  });

  it('goes on once the connection is back', async () => {
    const first = pendingHandOver();
    await say('One');
    await say('Two');
    await update({ disabled: true });
    await first('sending');
    expect(handed()).toEqual(['One']);
    expect(line()).toBe('Sending…');
    await update({ disabled: false });
    expect(handed()).toEqual(['One', 'Two']);
  });

  it('brings a scrolled reader back to the latest message', async () => {
    const top = await scrolledBackMidTurn();
    add.mockResolvedValueOnce('waiting');
    await act(() => button('Send message').click());
    expect(top()).toBe(700);
  });

  it('stops the turn without holding what waits', async () => {
    await status('working');
    await act(() => button('Stop response').click());
    expect(props.onStop).toHaveBeenCalledOnce();
    await say('Do this instead');
    expect(handed()).toEqual(['Do this instead']);
  });
});

describe('messages the app saves until the agent takes them', () => {
  const add = vi.fn<SavedQueue['add']>();
  const actions = { add, remove: vi.fn(), hold: vi.fn(), sendOn: vi.fn() };
  const typed = (text: string, more: Partial<OwnMessage> = {}) =>
    ({ id: text, kind: 'typed', text, createdAt: '', ...more }) as OwnMessage;
  const saved = (messages: OwnMessage[] = [], more: Partial<SavedQueue> = {}) =>
    update({
      savedQueue: { messages, together: true, stuck: false, failure: '', ...actions, ...more },
    });
  const status = (next: AgentChatState['status'], more: Partial<AgentChatState> = {}) =>
    update({ state: { ...props.state, status: next, ...more } });
  const say = async (text: string) => {
    await update({ draft: text });
    await act(() => enter());
  };
  const copy = () => container.querySelector('.chat-user-sending')?.textContent ?? '';
  /** The lines above the prompt box: a heading for each group, and its messages. */
  const lines = () =>
    Array.from(container.querySelectorAll('.chat-queue > div'), (line) =>
      (line.querySelector('span') ?? line).textContent?.trim(),
    );
  beforeEach(() => saved());

  it('hands it every message, whatever the agent is doing, and never sends one itself', async () => {
    for (const next of ['ready', 'working', 'closed', 'starting'] as const) {
      await status(next);
      await say(`Idea while ${next}`);
      expect(add).toHaveBeenLastCalledWith(`Idea while ${next}`, []);
      expect(composer().value).toBe('');
    }
    await update({ onShell: vi.fn(async () => {}) });
    await say('!npm test');
    expect(add).toHaveBeenLastCalledWith('!npm test', []);
    expect(props.onShell).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('keeps the draft and its images, and says why, when it has no room', async () => {
    await drop([screenshot()]);
    add.mockImplementationOnce(() => {
      throw new Error('100 messages already wait for Project chat.');
    });
    await act(() => enter());
    expect(composer().value).toBe('Keep my draft');
    expect(container.querySelector('.chat-image-chip')?.textContent).toContain('screen.png');
    expect(container.querySelector('.chat-error')?.textContent).toBe(
      '100 messages already wait for Project chat.',
    );
    await act(() => enter());
    expect(add).toHaveBeenLastCalledWith('Keep my draft', [
      expect.objectContaining({ name: 'screen.png' }),
    ]);
    expect(composer().value).toBe('');
    expect(container.querySelector('.chat-image-chip')).toBeNull();
    expect(container.querySelector('.chat-error')).toBeNull();
  });

  it('says when they go: together or one by one, and what waits for the user', async () => {
    await status('working');
    await saved([typed('Dark mode'), typed('Fix the login', { kind: 'phone' })]);
    expect(lines()).toEqual([
      'Sends together when the agent finishes · 2',
      'Dark mode',
      'From your phone: Fix the login',
    ]);
    expect(container.querySelector('.chat-queue')?.textContent).not.toContain('Send queued');
    await saved([typed('Dark mode')]);
    expect(lines()[0]).toBe('Sends when the agent finishes · 1');
    await saved([typed('!npm test'), typed('Dark mode')], { together: false });
    expect(lines()[0]).toBe('Sends when the agent finishes · 2');
    await status('closed');
    expect(lines()[0]).toBe('Sends when the agent is ready · 2');

    await saved([typed('First', { held: true }), typed('Second')]);
    expect(lines()).toEqual([
      'Sends when the agent is ready · 1',
      'Second',
      'Queue paused · 1',
      'First',
    ]);
    await act(() => button('Send queued message').click());
    expect(actions.sendOn).toHaveBeenCalledOnce();

    // An error holds every one of them.
    await saved([typed('First', { held: true }), typed('Second')], { stuck: true });
    expect(lines()).toEqual(['Queue paused · 2', 'First', 'Second']);
    // Beside the heading, where a long list does not scroll it out of sight.
    const sendOn = button('Send queued messages');
    expect(sendOn.parentElement?.textContent).toContain('Queue paused · 2');
    await act(() => sendOn.click());
    expect(actions.sendOn).toHaveBeenCalledTimes(2);
  });

  it('gives one back to edit with its images, and removes one', async () => {
    const shot = { name: 'shot.png', mediaType: 'image/png' as const, data: 'TUFSSw==' };
    await update({ draft: '' });
    await saved([typed('Look', { images: [shot] })]);
    await act(() => button('Edit').click());
    expect(composer().value).toBe('Look');
    expect(container.querySelector('.chat-image-chip')?.textContent).toContain('shot.png');
    expect(actions.remove).toHaveBeenCalledExactlyOnceWith('Look');

    // The draft it would replace stays, and so does the message.
    vi.stubGlobal(
      'confirm',
      vi.fn(() => false),
    );
    await saved([typed('Other')]);
    await act(() => button('Edit').click());
    expect(composer().value).toBe('Look');
    expect(actions.remove).toHaveBeenCalledOnce();
    await act(() => button('Remove queued message').click());
    expect(actions.remove).toHaveBeenLastCalledWith('Other');
  });

  it('shows a turn on its way in the log until the agent has it', async () => {
    const sending = { text: 'Dark mode\n\nBigger icons', images: [], after: 1 };
    await saved([], { sending });
    expect(copy()).toContain('Bigger icons');
    await say('Another');
    expect(button('Queue message')).toBeTruthy();
    await status('working', {
      items: [...props.state.items, { id: 'new', kind: 'user', text: sending.text }],
    });
    expect(copy()).toBe('');
  });

  it('holds what waits before it stops the agent, and nothing to interrupt with a message', async () => {
    const order: string[] = [];
    const note = (name: string) => () => void order.push(name);
    actions.hold.mockImplementation(note('hold'));
    add.mockImplementation(note('add'));
    await status('working');
    await update({ onStop: vi.fn(async () => void order.push('stop')) });
    await act(() => button('Interrupt and send now').click());
    expect(order).toEqual(['add', 'stop']);
    expect(add).toHaveBeenCalledExactlyOnceWith('Keep my draft', []);
    expect(composer().value).toBe('');
    await act(() => button('Stop response').click());
    expect(order).toEqual(['add', 'stop', 'hold', 'stop']);
    expect(send).not.toHaveBeenCalled();
  });

  it('does not stop the agent for a message it could not keep', async () => {
    add.mockImplementationOnce(() => {
      throw new Error('Full');
    });
    await status('working');
    await act(() => button('Interrupt and send now').click());
    expect(props.onStop).not.toHaveBeenCalled();
    expect(composer().value).toBe('Keep my draft');
  });

  it('takes another while the agent stops', async () => {
    let stopped = () => {};
    await status('working');
    await update({ onStop: () => new Promise<void>((resolve) => (stopped = resolve)) });
    await act(() => button('Stop response').click());
    await say('Do this instead');
    expect(add).toHaveBeenLastCalledWith('Do this instead', []);
    await act(() => stopped());
  });

  it('says why a turn did not go while it is tried again', async () => {
    await saved([typed('First')], { failure: 'Connection lost' });
    expect(container.querySelector('.chat-error')?.textContent).toBe(
      'Not sent, trying again: Connection lost',
    );
    await saved([typed('First')]);
    expect(container.querySelector('.chat-error')).toBeNull();
  });

  it('counts only what is not handed over yet as unsent input', async () => {
    dispose?.();
    const busy = vi.fn();
    await update({ onComposerBusy: busy });
    mount();
    await saved([typed('First')], { sending: { text: 'Second', images: [], after: 1 } });
    expect(busy.mock.lastCall?.[0]).toBe(false);
    await drop([screenshot()]);
    expect(busy.mock.lastCall?.[0]).toBe(true);
  });

  it('brings the reader to the latest message for one they send, not for one that waited', async () => {
    const top = await scrolledBackMidTurn();
    await saved([typed('First')]);
    await saved([], { sending: { text: 'First', images: [], after: 1 } });
    expect(top()).toBe(100);
    await say('Second');
    expect(top()).toBe(700);
  });
});

it('retains a failed queued message and only retries on request', async () => {
  await update({ state: { ...props.state, status: 'working' } });
  await act(() => button('Queue message').click());
  send.mockRejectedValueOnce(new Error('Disconnected'));
  await update({ state: { ...props.state, status: 'ready' } });
  await update();
  expect(send).toHaveBeenCalledTimes(1);
  expect(container.querySelector('.chat-queue')?.textContent).toContain('Queue paused');
  await act(() => button('Retry queued message').click());
  expect(send).toHaveBeenCalledTimes(2);
  expect(container.querySelector('.chat-queue')).toBeNull();
});

it.each(['a stopped turn', 'a failed send'] as const)(
  'sends a message queued after %s once the agent is ready',
  async (earlier) => {
    if (earlier === 'a stopped turn') {
      await update({ draft: '', state: { ...props.state, status: 'working' } });
      await act(() => button('Stop response').click());
    } else {
      send.mockRejectedValueOnce(new Error('Disconnected'));
      await act(() => button('Send message').click());
      send.mockClear();
    }
    await update({ draft: 'Later follow-up', state: { ...props.state, status: 'working' } });
    await act(() => button('Queue message').click());
    expect(container.querySelector('.chat-queue')?.textContent).not.toContain('Queue paused');
    await update({ state: { ...props.state, status: 'ready' } });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith('Later follow-up', []);
  },
);

it('interrupts first and waits for confirmed idle before sending a follow-up', async () => {
  await update({ state: { ...props.state, status: 'working' } });
  await act(() => button('Interrupt and send now').click());
  expect(props.onStop).toHaveBeenCalledTimes(1);
  expect(send).not.toHaveBeenCalled();
  await update({ state: { ...props.state, status: 'ready' } });
  expect(send).toHaveBeenCalledTimes(1);
});

it('keeps only images attached after Interrupt and Send started in the draft', async () => {
  let release = () => {};
  await update({
    state: { ...props.state, status: 'working' },
    onStop: () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  });
  const memory = composerMemoryFor(scope, props.agentName, 'thread');
  const original = { name: 'original.png', mediaType: 'image/png' as const, data: 'TUFSSw==' };
  const added = { ...original, name: 'added-while-stopping.png' };
  await act(() => appendComposerImages(memory, [original]));
  await act(() => button('Interrupt and send now').click());
  await act(() => appendComposerImages(memory, [added]));
  await act(() => release());
  await update({ state: { ...props.state, status: 'ready' } });
  expect(send).toHaveBeenCalledExactlyOnceWith('Keep my draft', [original]);
  expect(memory.images()).toEqual([added]);
  expect(container.querySelector('.chat-image-chip')?.textContent).toContain(added.name);
});

it.each([{ key: 'Escape' }, { key: 'c', ctrlKey: true }])(
  'interrupts with $key while preserving the draft and pausing queued messages',
  async (shortcut) => {
    await update({ state: { ...props.state, status: 'working' } });
    await act(() => button('Queue message').click());
    await update({ draft: 'Unsent follow-up' });
    const event = new KeyboardEvent('keydown', {
      ...shortcut,
      bubbles: true,
      cancelable: true,
    });
    await act(() => composer().dispatchEvent(event));
    expect(event.defaultPrevented).toBe(true);
    expect(props.onStop).toHaveBeenCalledTimes(1);
    expect(props.draft).toBe('Unsent follow-up');
    await update({ state: { ...props.state, status: 'ready' } });
    expect(send).not.toHaveBeenCalled();
    expect(container.querySelector('.chat-queue')?.textContent).toContain('Queue paused');
  },
);

it('keeps Ctrl+C available for copying selected draft text', async () => {
  await update({ state: { ...props.state, status: 'working' } });
  composer().setSelectionRange(0, 4);
  const event = new KeyboardEvent('keydown', {
    key: 'c',
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  await act(() => composer().dispatchEvent(event));
  expect(event.defaultPrevented).toBe(false);
  expect(props.onStop).not.toHaveBeenCalled();
});

it.each([
  { key: 'Escape', isComposing: true },
  { key: 'Escape', repeat: true },
  { key: 'c', metaKey: true },
  { key: 'c', ctrlKey: true, shiftKey: true },
])('does not interrupt for composing, repeated, or other shortcuts: %j', async (shortcut) => {
  await update({ state: { ...props.state, status: 'working' } });
  await act(() =>
    composer().dispatchEvent(
      new KeyboardEvent('keydown', {
        ...shortcut,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(props.onStop).not.toHaveBeenCalled();
});

it('leaves Escape alone when idle and dismisses command completion before interrupting', async () => {
  await act(() =>
    composer().dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
      }),
    ),
  );
  expect(props.onStop).not.toHaveBeenCalled();
  await update({
    draft: '/',
    state: {
      ...props.state,
      status: 'working',
      commands: [{ name: 'help', description: 'Help', argumentHint: '' }],
    },
  });
  await act(() =>
    composer().dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
      }),
    ),
  );
  expect(props.onStop).not.toHaveBeenCalled();
  expect(composer().getAttribute('aria-expanded')).toBe('false');
  await act(() =>
    composer().dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
      }),
    ),
  );
  expect(props.onStop).toHaveBeenCalledTimes(1);
});

it('preserves the draft if interruption fails', async () => {
  await update({
    state: { ...props.state, status: 'working' },
    onStop: vi.fn(async () => {
      throw new Error('Could not stop');
    }),
  });
  await act(() => button('Interrupt and send now').click());
  expect(props.draft).toBe('Keep my draft');
  expect(send).not.toHaveBeenCalled();
  expect(container.querySelector('.chat-queue')).toBeNull();
});

it('blocks Enter during interruption and sends the original prompt while preserving a newer draft', async () => {
  let release = () => {};
  await update({
    state: { ...props.state, status: 'working' },
    onStop: () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    onListFiles: async () => ['src/app.ts'],
  });
  await pickFile('src/app.ts');
  await act(() => button('Interrupt and send now').click());
  await act(() => enter());
  expect(container.querySelector('.chat-queue')).toBeNull();
  expect(props.draft).toBe('Keep my draft ');
  await update({ draft: 'Still writing this' });
  await act(() => release());
  await update({ state: { ...props.state, status: 'ready' } });
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith('Keep my draft\n\nReferenced files:\n"src/app.ts"', []);
  expect(props.draft).toBe('Still writing this');
  expect(container.querySelector('.chat-queue')).toBeNull();
});

it('routes markdown file links with locations without intercepting external links', async () => {
  const onOpenFile = vi.fn();
  await update({
    onOpenFile,
    state: {
      ...props.state,
      items: [
        {
          id: 'links',
          kind: 'assistant',
          text: '[Source](/worktree/src/app.ts:12:3) [Readme](README.md:12) [Relative](src/app.ts:4) [Space](docs/design%20notes.md:9) [Lines](src/app.ts#L14-L17) [Section](docs/guide.md#setup) [Web](https://example.com:123) [Email](mailto:dev@example.com) [Unsafe](javascript:alert%281%29) `README.md:12`',
        },
      ],
    },
  });
  const links = Array.from(container.querySelectorAll('a'));
  for (const label of [
    'Source',
    'Readme',
    'Relative',
    'Space',
    'Lines',
    'Section',
    'Web',
    'Email',
  ]) {
    const link = links.find((link) => link.textContent === label);
    expect(link, label).toBeDefined();
    await act(() =>
      link?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })),
    );
  }
  expect(onOpenFile.mock.calls).toEqual([
    ['/worktree/src/app.ts:12:3'],
    ['README.md:12'],
    ['src/app.ts:4'],
    ['docs/design notes.md:9'],
    ['src/app.ts:14'],
    ['docs/guide.md'],
  ]);
  expect(links.some((link) => link.getAttribute('href')?.startsWith('javascript:'))).toBe(false);
  expect(container.querySelector('code')?.textContent).toBe('README.md:12');
});

it('keeps a cancelled queue edit and the existing draft intact', async () => {
  await update({ state: { ...props.state, status: 'working' } });
  await act(() => button('Queue message').click());
  await update({ draft: 'A different draft' });
  vi.stubGlobal(
    'confirm',
    vi.fn(() => false),
  );
  await act(() => button('Edit').click());
  expect(props.draft).toBe('A different draft');
  expect(container.querySelector('.chat-queue')?.textContent).toContain('Keep my draft');
});

it('groups activity and preserves open details when another operation arrives', async () => {
  const tool = (id: string) => ({
    id,
    kind: 'tool' as const,
    text: 'output',
    activity: {
      type: 'command' as const,
      label: 'npm test',
      status: 'completed' as const,
      exitCode: 0,
    },
  });
  await update({
    state: { ...props.state, items: [...props.state.items, tool('one'), tool('two')] },
  });
  const group = container.querySelector<HTMLDetailsElement>('.chat-activity-group > details');
  if (!group) throw new Error('Missing activity group');
  group.open = true;
  const row = container.querySelector<HTMLDetailsElement>('.chat-tool');
  if (!row) throw new Error('Missing activity row');
  row.open = true;
  await update({ state: { ...props.state, items: [...props.state.items, tool('three')] } });
  expect(container.querySelectorAll('.chat-activity-group')).toHaveLength(1);
  expect(container.querySelector('.chat-activity-group > details')).toBe(group);
  expect(group.open).toBe(true);
  expect(container.querySelector('.chat-tool')).toBe(row);
  expect(row.open).toBe(true);
  expect(group.querySelector('.chat-activity-label')?.textContent).toBe('3 commands');
});

it('opens failed activity and connects file actions to the existing review surface', async () => {
  const onReview = vi.fn();
  const onOpenFile = vi.fn();
  await update({
    onReview,
    onOpenFile,
    state: {
      ...props.state,
      items: [
        {
          id: 'failed',
          kind: 'tool',
          text: 'Patch failed',
          activity: { type: 'files', files: ['src/app.ts'], label: 'src/app.ts', status: 'failed' },
        },
      ],
    },
  });
  expect(container.querySelector<HTMLDetailsElement>('.chat-activity-group > details')?.open).toBe(
    true,
  );
  expect(container.querySelector<HTMLDetailsElement>('.chat-tool')?.open).toBe(true);
  await act(() => button('Review diff').click());
  expect(onReview).toHaveBeenCalledWith('src/app.ts');
  await act(() => button('src/app.ts').click());
  expect(onOpenFile).toHaveBeenCalledWith('src/app.ts');
});

it('opens the file an approval names, and only files the host can open', async () => {
  const onOpenFile = vi.fn();
  await update({
    onOpenFile,
    canOpenFile: (path) => path.endsWith('.svg'),
    state: {
      ...props.state,
      status: 'working',
      items: [
        {
          id: 'read',
          kind: 'tool',
          text: '',
          activity: {
            type: 'tool',
            label: 'Read',
            files: ['src/app.ts', 'art/logo.svg'],
            status: 'completed',
          },
        },
      ],
      requests: [
        {
          id: 1,
          since: 1,
          kind: 'approval',
          text: 'Edit two files',
          diffs: [
            { path: 'src/dates.ts', diff: '+a', added: 1, removed: 0 },
            { path: 'art/icon.svg', diff: '+b', added: 1, removed: 0 },
          ],
        },
      ],
    },
  });
  const names = Array.from(container.querySelectorAll('.chat-file-path, .chat-diff-path'));
  expect(names.map((name) => [name.textContent, name.tagName])).toEqual([
    ['src/app.ts', 'SPAN'],
    ['art/logo.svg', 'BUTTON'],
    ['src/dates.ts', 'SPAN'],
    ['art/icon.svg', 'BUTTON'],
  ]);
  await act(() => button('art/icon.svg').click());
  expect(onOpenFile.mock.calls).toEqual([['art/icon.svg']]);
});

it('lets a reader who may only watch read a request, not answer it', async () => {
  const onEnableReplies = vi.fn();
  await update({
    onEnableReplies,
    disabled: true,
    state: {
      ...props.state,
      status: 'working',
      modelsError: 'offline',
      requests: [
        {
          id: 1,
          since: 1,
          kind: 'question',
          text: 'Claude needs your input',
          questions: [
            {
              id: 'cache',
              question: 'Where should forecasts be cached?',
              isSecret: false,
              options: [
                { label: 'IndexedDB', description: 'Survives restarts' },
                { label: 'localStorage', description: '' },
              ],
            },
          ],
        },
      ],
    },
  });
  const card = container.querySelector('.chat-request');
  expect(card?.textContent).toContain('Where should forecasts be cached?');
  expect(Array.from(card?.querySelectorAll('li') ?? [], (option) => option.textContent)).toEqual([
    'IndexedDBSurvives restarts',
    'localStorage',
  ]);
  expect(card?.querySelectorAll('input')).toHaveLength(0);
  const buttons = card?.querySelectorAll('button') ?? [];
  expect(Array.from(buttons, (each) => each.textContent)).toEqual(['Enable replies']);
  // No key answers it, so there is no key to hint at and nothing to put the focus on.
  expect(card?.querySelector('.chat-request-hint')).toBeNull();
  expect(card?.contains(document.activeElement)).toBe(false);
  await act(() => button('Enable replies').click());
  expect(onEnableReplies).toHaveBeenCalledOnce();
  expect(button('Stop response').disabled).toBe(true);
  expect(button('Retry').disabled).toBe(true);
  expect(respond).not.toHaveBeenCalled();
});

it('names no placeholder model before the session reports its own', async () => {
  await update({ state: { ...props.state, model: undefined, models: [] } });
  const select = container.querySelector<HTMLSelectElement>('[aria-label="Model"]');
  expect(select?.textContent).toBe('');
});

it('names no placeholder level before the session reports its own', async () => {
  await update({
    state: {
      ...props.state,
      model: 'model-a',
      reasoningEffort: undefined,
      models: [
        {
          model: 'model-a',
          displayName: 'Model A',
          supportedReasoningEfforts: [{ reasoningEffort: 'high', description: 'Thorough' }],
        },
      ],
    },
  });
  const select = container.querySelector<HTMLSelectElement>('[aria-label="Reasoning effort"]');
  expect(select?.value).toBe('');
  expect(select?.textContent).toBe('High');
});

it('renders separate model, reasoning and permission settings in the composer', async () => {
  const onPermissionMode = vi.fn(async () => {});
  await update({
    permissionMode: 'plan',
    onPermissionMode,
    state: {
      ...props.state,
      model: 'model-a',
      models: [
        {
          model: 'model-a',
          displayName: 'Model A',
          defaultReasoningEffort: 'high',
          supportedReasoningEfforts: [{ reasoningEffort: 'high', description: 'Thorough' }],
        },
      ],
    },
  });
  expect(container.querySelector<HTMLSelectElement>('[aria-label="Model"]')?.value).toBe('model-a');
  expect(container.querySelector<HTMLSelectElement>('[aria-label="Reasoning effort"]')?.value).toBe(
    'high',
  );
  const mode = container.querySelector<HTMLSelectElement>('[aria-label="Permission mode"]');
  if (!mode) throw new Error('Missing permission control');
  expect(mode.value).toBe('plan');
  await act(() => {
    mode.value = 'auto';
    mode.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(onPermissionMode).toHaveBeenCalledWith('auto');
});

it('hides unsupported reasoning and restores it when a capable model is selected', async () => {
  const models = [
    { model: 'basic', displayName: 'Basic', supportedReasoningEfforts: [] },
    {
      model: 'thinking',
      displayName: 'Thinking',
      defaultReasoningEffort: 'high',
      supportedReasoningEfforts: [
        { reasoningEffort: 'high', description: 'Thorough' },
        { reasoningEffort: 'low', description: 'Quick' },
      ],
    },
  ];
  await update({ state: { ...props.state, model: 'basic', models } });
  expect(container.querySelector('[aria-label="Reasoning effort"]')).toBeNull();
  await update({ state: { ...props.state, model: 'thinking' } });
  const effort = container.querySelector<HTMLSelectElement>('[aria-label="Reasoning effort"]');
  if (!effort) throw new Error('Missing reasoning control');
  expect(effort.value).toBe('high');
  await act(() => {
    effort.value = 'low';
    effort.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(props.onSelectModel).toHaveBeenCalledWith('thinking', 'low');
  await update({ state: { ...props.state, reasoningEffort: 'low' } });
  await update({ state: { ...props.state, model: 'basic' } });
  expect(container.querySelector('[aria-label="Reasoning effort"]')).toBeNull();
});

it('names the reported effort instead of offering Default when the catalog has none', async () => {
  const models = [
    {
      model: 'claude',
      displayName: 'Claude',
      supportedReasoningEfforts: [
        { reasoningEffort: 'medium', description: '' },
        { reasoningEffort: 'high', description: '' },
      ],
    },
  ];
  await update({ state: { ...props.state, model: 'claude', models, reasoningEffort: 'medium' } });
  const effort = container.querySelector<HTMLSelectElement>('[aria-label="Reasoning effort"]');
  expect(effort?.value).toBe('medium');
  expect([...(effort?.options ?? [])].map((option) => option.text)).toEqual(['Medium', 'High']);
});

it('retains queued follow-ups across reconnects and requires an explicit retry', async () => {
  await update({ state: { ...props.state, status: 'working' } });
  await act(() => button('Queue message').click());
  await update({ state: { ...props.state, status: 'closed' } });
  await update({ state: { ...props.state, status: 'starting' } });
  await update({ state: { ...props.state, status: 'ready' } });
  expect(send).not.toHaveBeenCalled();
  expect(container.querySelector('.chat-queue')?.textContent).toContain('Queue paused');
  await act(() => button('Retry queued message').click());
  expect(send).toHaveBeenCalledTimes(1);
});

it('does not submit while an IME composition is active', async () => {
  await update();
  await act(() => enter({ isComposing: true }));
  expect(send).not.toHaveBeenCalled();
});

it('does not submit for an Enter still held down from choosing something else', async () => {
  await update();
  await act(() => enter({ repeat: true }));
  expect(send).not.toHaveBeenCalled();
  expect(composer().value).toBe('Keep my draft');
});

it('allows file references to be removed and sends selected paths as visible context', async () => {
  await update({ onListFiles: async () => ['src/app.ts', 'README.md'] });
  await pickFile('src/app.ts');
  expect(container.querySelector('.chat-context-chips')?.textContent).toContain('src/app.ts');
  expect(props.draft).toBe('Keep my draft ');
  expect(document.activeElement).toBe(composer());
  expect(composer().selectionStart).toBe('Keep my draft '.length);
  await act(() => button('Send message').click());
  expect(send).toHaveBeenCalledWith('Keep my draft\n\nReferenced files:\n"src/app.ts"', []);
  expect(container.querySelector('.chat-context-chips')?.textContent).not.toContain('src/app.ts');
});

it('keeps a typed @ when the file suggestions close without a choice', async () => {
  await update({ onListFiles: async () => ['src/app.ts'] });
  await type('a@');
  expect(fileOptions()).toEqual([]);
  await type(' @');
  expect(fileOptions()).toEqual(['src/app.ts']);
  // Escape only closes the list: it must not also stop a working agent.
  await update({ state: { ...props.state, status: 'working' } });
  await act(() => press('Escape'));
  expect(fileOptions()).toEqual([]);
  expect(props.onStop).not.toHaveBeenCalled();
  expect(props.draft).toBe('Keep my drafta@ @');
  // Typing on stays plain text; only a new @ asks again.
  await type('x');
  expect(fileOptions()).toEqual([]);
});

it('narrows the file suggestions to what follows the @ and picks one with the keyboard', async () => {
  await update({
    onListFiles: async () => ['README.md', 'src/forecast.ts', 'src/components/FiveDay.tsx'],
  });
  await type(' @');
  expect(fileOptions()).toEqual(['README.md', 'src/forecast.ts', 'src/components/FiveDay.tsx']);
  await type('f');
  // A file whose name starts with the text comes before one that only contains it.
  expect(fileOptions()).toEqual(['src/forecast.ts', 'src/components/FiveDay.tsx']);
  await type('ive');
  expect(fileOptions()).toEqual(['src/components/FiveDay.tsx']);
  await act(() => press('Enter'));
  expect(send).not.toHaveBeenCalled();
  expect(props.draft).toBe('Keep my draft ');
  expect(container.querySelector('.chat-context-chips')?.textContent).toContain(
    'src/components/FiveDay.tsx',
  );
  expect(fileOptions()).toEqual([]);
  // An attached file is not offered again; arrows move the highlight, Tab picks.
  await type('@');
  expect(fileOptions()).toEqual(['README.md', 'src/forecast.ts']);
  await act(() => press('ArrowDown'));
  await act(() => press('Tab'));
  expect(props.draft).toBe('Keep my draft ');
  expect(container.querySelector('.chat-context-chips')?.textContent).toContain('src/forecast.ts');
});

it('finds files by scattered letters and marks the letters that matched', async () => {
  await update({
    onListFiles: async () => [
      'README.md',
      'src/components/chat/command-complete.tsx',
      'src/components/chat/Composer.tsx',
    ],
  });
  const marked = (path: string, part: string) =>
    Array.from(fileOption(path).querySelectorAll(`${part} mark`), (mark) => mark.textContent);
  await type(' @rdmemd');
  expect(fileOptions()).toEqual(['README.md']);
  // A file at the top of the worktree has no folder to show.
  expect(fileOption('README.md').querySelector('small')?.textContent).toBe('');
  expect(marked('README.md', 'span')).toEqual(['R', 'DME', 'md']);
  await act(() => press('Escape'));
  await type(' @cmdcompl');
  expect(fileOptions()).toEqual(['src/components/chat/command-complete.tsx']);
  expect(marked('src/components/chat/command-complete.tsx', 'span')).toEqual([
    'c',
    'm',
    'd',
    'compl',
  ]);
  await type(' @chat/comp');
  // A stretch of the path outranks letters picked out of it.
  expect(fileOptions()).toEqual([
    'src/components/chat/Composer.tsx',
    'src/components/chat/command-complete.tsx',
  ]);
  expect(marked('src/components/chat/Composer.tsx', 'small')).toEqual(['chat']);
  expect(marked('src/components/chat/Composer.tsx', 'span')).toEqual(['Comp']);
  await act(() => press('Enter'));
  expect(container.querySelector('.chat-context-chips')?.textContent).toContain(
    'src/components/chat/Composer.tsx',
  );
});

it('lists the files once per @, not on every letter typed after it', async () => {
  const listFiles = vi.fn(async () => ['src/forecast.ts']);
  await update({ onListFiles: listFiles });
  await type(' @fore');
  expect(fileOptions()).toEqual(['src/forecast.ts']);
  expect(listFiles).toHaveBeenCalledTimes(1);
  await type(' @');
  expect(listFiles).toHaveBeenCalledTimes(2);
});

it('picks no file hidden behind a failed listing, and Escape closes the error', async () => {
  const listFiles = vi
    .fn<() => Promise<string[]>>()
    .mockResolvedValueOnce(['src/app.ts'])
    .mockRejectedValueOnce(new Error('git failed'));
  await update({ onListFiles: listFiles });
  await type(' @');
  expect(fileOptions()).toEqual(['src/app.ts']);
  await type(' @');
  const status = () => container.querySelector('.chat-mention-status')?.textContent;
  expect(status()).toContain('git failed');
  expect(fileOptions()).toEqual([]);
  await act(() => press('Tab'));
  expect(container.querySelector('.chat-context-chips')?.textContent ?? '').not.toContain(
    'src/app.ts',
  );
  await act(() => press('Escape'));
  expect(status()).toBeUndefined();
});

it('leaves Shift+arrow text selection alone while file suggestions show', async () => {
  await update({ onListFiles: async () => ['README.md', 'src/app.ts'] });
  await type(' @');
  let unhandled = false;
  await act(() => (unhandled = press('ArrowDown', { shiftKey: true })));
  expect(unhandled).toBe(true);
  expect(fileOption('README.md').getAttribute('aria-selected')).toBe('true');
});

it('closes the file suggestions once the word after the @ ends', async () => {
  await update({ onListFiles: async () => ['src/app.ts'] });
  await type(' @app');
  expect(fileOptions()).toEqual(['src/app.ts']);
  // A path fragment is not prose; underlining it while the user types it is noise.
  expect(composer().getAttribute('spellcheck')).toBe('false');
  await type(' is broken');
  expect(fileOptions()).toEqual([]);
  expect(composer().getAttribute('spellcheck')).toBe('true');
  await act(() => enter());
  expect(send).toHaveBeenCalledWith('Keep my draft @app is broken', []);
});

const commands = [
  { name: 'review-pr', description: 'Review a pull request', argumentHint: '' },
  { name: 'review', description: 'Review the diff', argumentHint: '<pr>' },
  { name: 'compact', description: 'Summarize the conversation', argumentHint: '' },
  { name: 'pr-comments', description: 'Show PR comments', argumentHint: '' },
  { name: 'plugin:docx', description: 'Edit Word files', argumentHint: '' },
];
/** Presses a key in the composer; true when nothing handled it. */
const press = (key: string, init: KeyboardEventInit = {}) =>
  composer().dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
  );
const suggestions = () =>
  Array.from(container.querySelectorAll('[role="option"]'), (option) => ({
    text: option.textContent,
    selected: option.getAttribute('aria-selected') === 'true',
  }));

it('completes slash commands and skills like a terminal', async () => {
  await update({ draft: '', state: { ...props.state, commands } });
  expect(composer().placeholder).toContain('/ commands');
  expect(composer().getAttribute('aria-expanded')).toBe('false');
  await type('/r');
  expect(composer().getAttribute('aria-expanded')).toBe('true');
  // Names that only contain the query, such as pr-comments, are left out.
  expect(suggestions()).toEqual([
    { text: '/review-prReview a pull request', selected: true },
    { text: '/review <pr>Review the diff', selected: false },
  ]);
  await act(() => press('ArrowUp'));
  expect(suggestions().map((option) => option.selected)).toEqual([false, true]);
  await act(() => press('ArrowDown'));
  expect(suggestions().map((option) => option.selected)).toEqual([true, false]);
  await act(() => press('Tab'));
  expect(props.draft).toBe('/review-pr ');
  expect(suggestions()).toEqual([]);
  expect(send).not.toHaveBeenCalled();

  await update({ draft: '' });
  await type('/comp');
  await act(() => enter());
  expect(props.draft).toBe('/compact ');
  expect(send).not.toHaveBeenCalled();
  await act(() => enter());
  expect(send).toHaveBeenCalledWith('/compact', []);

  // A plugin skill matches by its own name as well as by the plugin's.
  await update({ draft: '' });
  await type('/docx');
  expect(suggestions()).toEqual([{ text: '/plugin:docxEdit Word files', selected: true }]);
  const option = container.querySelector<HTMLElement>('[role="option"]');
  await act(() => option?.click());
  expect(props.draft).toBe('/plugin:docx ');
});

it('completes Codex skills with dollar syntax from either trigger', async () => {
  await update({
    draft: '',
    state: {
      ...props.state,
      commands: [{ name: 'review', description: 'Review code', argumentHint: '', prefix: '$' }],
    },
  });
  expect(composer().placeholder).toContain('$ skills');
  await type('$re');
  expect(suggestions()).toEqual([{ text: '$reviewReview code', selected: true }]);
  await act(() => press('Tab'));
  expect(props.draft).toBe('$review ');
  await update({ draft: '' });
  await type('/review');
  await act(() => enter());
  expect(props.draft).toBe('$review ');
  expect(send).not.toHaveBeenCalled();
  await act(() => enter());
  expect(send).toHaveBeenLastCalledWith('$review', []);
  await update({ state: { ...props.state, startedAt: 1 } });
  await type('$review');
  await act(() => enter());
  expect(send).toHaveBeenCalledTimes(2);

  await update({
    draft: '',
    state: {
      ...props.state,
      commands: [
        { name: 'code-review', description: 'Review code', argumentHint: '', prefix: '$' },
      ],
    },
  });
  await type('$rev');
  expect(suggestions()).toEqual([{ text: '$code-reviewReview code', selected: true }]);
  await act(() => press('Tab'));
  expect(props.draft).toBe('$code-review ');
});

it('sends a fully typed command and leaves a dismissed or unmatched slash alone', async () => {
  await update({ draft: '', state: { ...props.state, commands } });
  await type('/review');
  // The exact name goes first, even though the agent lists review-pr before it.
  expect(suggestions()[0]).toEqual({ text: '/review <pr>Review the diff', selected: true });
  await act(() => enter());
  expect(send).toHaveBeenLastCalledWith('/review', []);
  await update({ state: { ...props.state, startedAt: 1 } });
  // A name typed in other case is corrected rather than sent as the agent might not know it.
  await type('/Compact');
  await act(() => enter());
  expect(props.draft).toBe('/compact ');
  expect(send).toHaveBeenLastCalledWith('/review', []);

  await update({ draft: '' });
  await type('/re');
  expect(press('Tab', { shiftKey: true })).toBe(true);
  expect(press('Tab', { ctrlKey: true })).toBe(true);
  expect(props.draft).toBe('/re');
  await act(() => press('Escape'));
  expect(suggestions()).toEqual([]);
  await type('v');
  expect(suggestions()).toHaveLength(2);
  await act(() => press('Escape'));
  await act(() => enter());
  expect(send).toHaveBeenLastCalledWith('/rev', []);

  await update({ draft: '' });
  await type('/src/app.ts');
  expect(suggestions()).toEqual([]);
  await update({ draft: '' });
  await type('/re and /re');
  expect(suggestions()).toEqual([]);
});

it('completes a command from a word inside its name, marking the typed letters', async () => {
  await update({
    draft: '',
    state: {
      ...props.state,
      commands: [
        { name: 'code-review', description: 'Review code', argumentHint: '' },
        { name: 'plugin:review-pr', description: 'Review a PR', argumentHint: '' },
        { name: 'preview', description: 'Preview the app', argumentHint: '' },
        { name: 'reviewers', description: 'List reviewers', argumentHint: '' },
        { name: 'review', description: 'Review the diff', argumentHint: '' },
      ],
    },
  });
  await type('/review');
  // Exact name, then name prefix, then a later word, each in the agent's order; never
  // the middle of a word such as preview.
  expect(suggestions().map((option) => option.text)).toEqual([
    '/reviewReview the diff',
    '/reviewersList reviewers',
    '/code-reviewReview code',
    '/plugin:review-prReview a PR',
  ]);
  const marked = Array.from(container.querySelectorAll('[role="option"] mark'), (mark) => [
    mark.textContent,
    mark.parentElement?.textContent,
  ]);
  expect(marked).toEqual([
    ['review', '/review'],
    ['review', '/reviewers'],
    ['review', '/code-review'],
    ['review', '/plugin:review-pr'],
  ]);
  await act(() => press('ArrowDown'));
  await act(() => press('ArrowDown'));
  await act(() => press('Tab'));
  expect(props.draft).toBe('/code-review ');
});

it('sends a path typed after a slash rather than completing a command inside it', async () => {
  await update({
    draft: '',
    state: {
      ...props.state,
      commands: [
        // Each holds the letters of "src", in order or in a row, but not at a word start.
        { name: 'resources', description: '', argumentHint: '' },
        { name: 'docsrc', description: '', argumentHint: '' },
      ],
    },
  });
  await type('/src');
  expect(suggestions()).toEqual([]);
  await type('/app.ts');
  await act(() => enter());
  expect(send).toHaveBeenLastCalledWith('/src/app.ts', []);
});

it('puts the caret where the @ was when a file is picked mid-draft', async () => {
  await update({ onListFiles: async () => ['src/app.ts'] });
  const input = composer();
  input.value = 'Keep @my draft';
  input.setSelectionRange(6, 6);
  await act(() => input.dispatchEvent(new InputEvent('input', { data: '@', bubbles: true })));
  await act(() => fileOption('src/app.ts').click());
  expect(props.draft).toBe('Keep my draft');
  expect(composer().selectionStart).toBe(5);
});

it('references dropped files by path and rejects files with none', async () => {
  const paths = new Map([
    ['app.ts', 'src/app.ts'],
    ['report.pdf', '/home/me/Downloads/report.pdf'],
  ]);
  await update({ dropPathFor: (file: File) => paths.get(file.name) });
  await drop([new File(['x'], 'app.ts'), new File(['x'], 'report.pdf')]);
  const chips = container.querySelector('.chat-context-chips')?.textContent;
  expect(chips).toContain('src/app.ts');
  expect(chips).toContain('/home/me/Downloads/report.pdf');
  await drop([new File(['x'], 'from-browser.txt')]);
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('from-browser.txt');
});

it('keeps the usable part of a drop that also holds a file without a path', async () => {
  const onDisk = new File(['x'], 'app.ts');
  await update({ dropPathFor: (file: File) => (file === onDisk ? 'src/app.ts' : undefined) });
  await drop([screenshot(), onDisk, new File(['x'], 'notes.txt')]);
  const chips = container.querySelector('.chat-context-chips')?.textContent;
  expect(chips).toContain('screen.png');
  expect(chips).toContain('src/app.ts');
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('notes.txt');
});

it('finds tool output inside collapsed activity and opens the matching entry', async () => {
  const scrollIntoView = vi.fn();
  vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(scrollIntoView);
  await update({
    state: {
      ...props.state,
      items: [
        {
          id: 'tool',
          kind: 'tool',
          text: 'needle in command output',
          activity: { type: 'command', label: 'npm test', status: 'completed' },
        },
        { id: 'thought', kind: 'thinking', text: 'Which needle failed?' },
      ],
    },
  });
  await act(() => button('Search conversation').click());
  const input = container.querySelector<HTMLInputElement>('[aria-label="Search conversation"]');
  if (!input) throw new Error('Missing search field');
  await act(() => {
    input.value = 'needle';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const result = container.querySelector<HTMLButtonElement>('.chat-search-results button');
  expect(result?.textContent).toContain('needle');
  await act(() => result?.click());
  expect(container.querySelector<HTMLDetailsElement>('.chat-tool')?.open).toBe(true);
  expect(container.querySelector<HTMLDetailsElement>('.chat-activity-group > details')?.open).toBe(
    true,
  );
  expect(scrollIntoView).toHaveBeenCalled();
  // Folded thinking is found and opened the same way.
  const thought = container.querySelectorAll<HTMLButtonElement>('.chat-search-results button')[1];
  expect(thought?.textContent).toContain('Thinking');
  await act(() => thought?.click());
  expect(container.querySelector<HTMLDetailsElement>('.chat-thinking')?.open).toBe(true);

  // The jump put focus on the message; a click on its text must not leave the keyboard there.
  const match = document.activeElement;
  expect(match?.matches('[data-chat-id="thought"]')).toBe(true);
  match?.firstElementChild?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  expect(match?.hasAttribute('tabindex')).toBe(false);
});

it('opens search from Ctrl+F without a toolbar and hands focus back on Escape', async () => {
  await update({ hideToolbar: true, onReview: vi.fn() });
  expect(container.querySelector('.chat-toolbar')).toBeNull();
  expect(container.textContent).not.toContain('Review changes');
  const shortcut = new KeyboardEvent('keydown', {
    key: 'f',
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  await act(() => composer().dispatchEvent(shortcut));
  expect(shortcut.defaultPrevented).toBe(true);
  const input = container.querySelector<HTMLInputElement>('[aria-label="Search conversation"]');
  if (!input) throw new Error('Missing search field');
  expect(document.activeElement).toBe(input);
  await act(() =>
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
  );
  expect(container.querySelector('[aria-label="Search conversation"]')).toBeNull();
  expect(document.activeElement).toBe(composer());
});

it('keeps New chat and search in the more menu, and New chat not mid-turn', async () => {
  const menuItem = (label: string) => {
    const item = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(
      (element) => element.textContent?.startsWith(label),
    );
    if (!item) throw new Error(`Missing menu item: ${label}`);
    return item;
  };
  // The phone keeps its toolbar and has no New chat, so it has nothing to put there.
  expect(container.querySelector('[aria-label="More actions"]')).toBeNull();
  const onNewChat = vi.fn();
  await update({ onNewChat, hideToolbar: true });
  await act(() => button('More actions').click());
  await act(() => menuItem('New chat').click());
  expect(onNewChat).toHaveBeenCalledTimes(1);
  expect(document.querySelector('[role="menu"]')).toBeNull();
  await act(() => button('More actions').click());
  await act(() => menuItem('Search conversation').click());
  await settle();
  expect(document.activeElement).toBe(
    container.querySelector('[aria-label="Search conversation"]'),
  );
  await update({ state: { ...props.state, status: 'working' } });
  await act(() => button('More actions').click());
  expect(menuItem('New chat').disabled).toBe(true);
  await act(() => button('More actions').click());
});

it('offers earlier conversations in the more menu and walks it by keyboard', async () => {
  const open = vi.fn();
  await update({ onNewChat: vi.fn(), hideToolbar: true, history: [{ title: 'Older', open }] });
  // A real click focuses the button, which is where Escape hands focus back.
  button('More actions').focus();
  await act(() => button('More actions').click());
  await settle();
  const items = () => Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
  expect(document.querySelector('[role="menu"]')?.textContent).toContain('Switch conversation');
  expect(items().map((item) => item.textContent)).toEqual([
    'New chat',
    `Search conversation${mod}+F`,
    'Older',
  ]);
  // The first entry takes focus on the next frame.
  await vi.waitFor(() => expect(document.activeElement).toBe(items()[0]));
  const key = (name: string) =>
    act(() =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key: name, bubbles: true }),
      ),
    );
  // Arrow keys wrap around both ends.
  await key('ArrowUp');
  expect(document.activeElement).toBe(items()[2]);
  await key('ArrowDown');
  expect(document.activeElement).toBe(items()[0]);
  await key('Escape');
  expect(document.querySelector('[role="menu"]')).toBeNull();
  expect(document.activeElement).toBe(button('More actions'));
  await act(() => button('More actions').click());
  await act(() => items()[2].click());
  expect(open).toHaveBeenCalledTimes(1);
  await update({ state: { ...props.state, status: 'working' } });
  await act(() => button('More actions').click());
  expect(items()[2].disabled).toBe(true);
  await act(() => button('More actions').click());
});

it('keeps queued work when the chat view is remounted and pauses delivery', async () => {
  await update({ state: { ...props.state, status: 'working' } });
  await act(() => button('Queue message').click());
  dispose?.();
  mount();
  await update({ state: { ...props.state, status: 'ready' } });
  expect(send).not.toHaveBeenCalled();
  expect(container.querySelector('.chat-queue')?.textContent).toContain('Keep my draft');
  expect(container.querySelector('.chat-queue')?.textContent).toContain('Queue paused');
});

it('removes a delivered queue entry even if the chat reopens before its receipt', async () => {
  let accept = () => {};
  send.mockImplementationOnce(() => new Promise<void>((resolve) => (accept = resolve)));
  await update({ state: { ...props.state, status: 'working' } });
  await act(() => enter());
  await update({ state: { ...props.state, status: 'ready' } });
  dispose?.();
  mount();
  expect(button('Retry queued message').disabled).toBe(true);
  await act(() => accept());
  expect(container.querySelector('.chat-queue')).toBeNull();
  expect(send).toHaveBeenCalledTimes(1);
});

it('retains image context when delivery fails', async () => {
  await update();
  await drop([screenshot()]);
  expect(container.querySelector('.chat-context-chips')?.textContent).toContain('screen.png');
  send.mockRejectedValueOnce(new Error('Disconnected'));
  await act(() => button('Send message').click());
  expect(container.querySelector('.chat-context-chips')?.textContent).toContain('screen.png');
  expect(props.draft).toBe('Keep my draft');
});

it('sends comments made on parts of an attached screenshot', async () => {
  // happy-dom loads and draws no images; stand-ins load at once and record the drawn markers.
  vi.stubGlobal(
    'Image',
    class {
      naturalWidth = 100;
      naturalHeight = 100;
      onload: (() => void) | null = null;
      set src(_url: string) {
        queueMicrotask(() => this.onload?.());
      }
      decode = async () => undefined;
    },
  );
  const drawn: string[] = [];
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    return new Proxy({} as CanvasRenderingContext2D, {
      get: (_target, key) =>
        key === 'canvas'
          ? this
          : (...args: unknown[]) => key === 'fillText' && drawn.push(String(args[0])),
      set: () => true,
    });
  } as unknown as HTMLCanvasElement['getContext']);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(
    'data:image/png;base64,TUFSSw==',
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 0, 100, 100),
  );
  const openComments = async () => {
    await act(() =>
      container
        .querySelector<HTMLButtonElement>('[title="Comment on parts of screen.png"]')
        ?.click(),
    );
    // The image loads a microtask later; only then does a click place a comment.
    await act(() => new Promise((resolve) => setTimeout(resolve)));
  };
  const fields = () => [
    ...document.querySelectorAll<HTMLTextAreaElement>('.markup-notes textarea'),
  ];
  const comment = async (text: string) => {
    await act(() => {
      for (const type of ['pointerdown', 'pointerup'])
        document
          .querySelector('.markup-stage')
          ?.dispatchEvent(
            new PointerEvent(type, { bubbles: true, button: 0, clientX: 20, clientY: 20 }),
          );
    });
    const field = fields().at(-1);
    if (!field) throw new Error('Comment field is missing');
    field.value = text;
    await act(() => field.dispatchEvent(new InputEvent('input', { bubbles: true })));
  };
  const clickDone = () =>
    act(() =>
      Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'))
        .find((element) => element.textContent === 'Apply to attachment')
        ?.click(),
    );
  await drop([screenshot()]);
  await openComments();
  await comment('Make this button bigger');
  drawn.length = 0;
  await clickDone();
  expect(document.querySelector('.markup-notes')).toBeNull();
  // The sent image carries the numbered marker.
  expect(drawn).toEqual(['1']);
  expect(container.querySelector('.chat-context-chips')?.textContent).toContain('1 comment');

  // Reopening edits the same comments; removing them all restores the plain image.
  await openComments();
  expect(fields()[0]?.value).toBe('Make this button bigger');
  await act(() =>
    document.querySelector<HTMLButtonElement>('[aria-label="Remove comment 1"]')?.click(),
  );
  await clickDone();
  expect(container.querySelector('.chat-context-chips')?.textContent).not.toContain('comment');
  await openComments();
  await comment('Make this button bigger');
  await clickDone();

  await act(() => button('Send message').click());
  expect(send).toHaveBeenLastCalledWith(
    'Keep my draft\n\nComments on image 1 (screen.png), numbered like the markers drawn on it:\n1. Make this button bigger',
    [{ name: 'screen.png', mediaType: 'image/png', data: 'TUFSSw==' }],
  );
});

it('keeps each conversation’s unsent attachments to itself', async () => {
  await update({ onListFiles: async () => ['src/app.ts'] });
  await pickFile('src/app.ts');
  await update({ state: { ...props.state, threadId: 'other-thread', items: [] } });
  expect(container.querySelector('.chat-context-chips')?.textContent).not.toContain('src/app.ts');
  await update({ state: { ...props.state, threadId: 'thread' } });
  expect(container.querySelector('.chat-context-chips')?.textContent).toContain('src/app.ts');
});

it('keeps edits compact with numbered diffs available on demand', async () => {
  const onReview = vi.fn();
  await update({
    onReview,
    state: {
      ...props.state,
      items: [
        {
          id: 'run',
          kind: 'tool',
          text: '1 passed',
          activity: {
            type: 'command',
            command: 'npm test',
            label: 'npm test',
            status: 'completed',
          },
        },
        {
          id: 'edit',
          kind: 'tool',
          text: '',
          activity: {
            type: 'files',
            files: ['src/app.ts'],
            label: 'src/app.ts',
            status: 'completed',
            diffs: [
              { path: 'src/app.ts', diff: '@@ -3,2 +3,2 @@\n x\n-a\n+b', added: 1, removed: 1 },
            ],
          },
        },
      ],
    },
  });
  const group = container.querySelector<HTMLDetailsElement>('.chat-activity-group > details');
  expect(group?.open).toBe(false);
  expect(button('Review changes ↗').closest('details')).toBeNull();
  await act(() => group?.querySelector('summary')?.click());
  expect(group?.open).toBe(true);
  const rows = container.querySelectorAll<HTMLDetailsElement>('.chat-tool');
  expect(rows[0].open).toBe(false);
  expect(rows[1].open).toBe(false);
  await act(() => rows[1].querySelector('summary')?.click());
  expect(rows[1].open).toBe(true);
  expect(rows[0].querySelector('.chat-command')?.textContent).toBe('$ npm test\n1 passed');
  const lines = Array.from(rows[1].querySelectorAll('.chat-diff-line'), (line) => ({
    kind: line.getAttribute('data-kind'),
    numbers: Array.from(line.querySelectorAll('.chat-diff-number'), (n) => n.textContent),
  }));
  expect(lines).toEqual([
    { kind: 'hunk', numbers: ['', ''] },
    { kind: 'context', numbers: ['3', '3'] },
    { kind: 'del', numbers: ['4', ''] },
    { kind: 'add', numbers: ['', '4'] },
  ]);
  expect(container.querySelector('.chat-activity-summary .chat-diff-stat')?.textContent).toBe(
    '+1 −1',
  );
  await act(() => button('Review diff').click());
  expect(onReview).toHaveBeenCalledWith('src/app.ts');
});

it('offers a published tour beside the tool run that published it', async () => {
  const onOpenTour = vi.fn();
  const publish = (id: string, label: string, status: 'running' | 'completed' | 'failed') => ({
    id,
    kind: 'tool' as const,
    text: '',
    activity: { type: 'tool' as const, label, status },
  });
  const withItems = (items: ChatItem[]) => ({ ...props.state, items });
  await update({
    onOpenTour,
    state: withItems([publish('t', 'mcp__parallel-code__tour_publish', 'running')]),
  });
  expect(container.textContent).not.toContain('Open tour');
  await update({
    onOpenTour,
    state: withItems([publish('t', 'mcp__parallel-code__tour_publish', 'failed')]),
  });
  expect(container.textContent).not.toContain('Open tour');
  // Codex labels MCP calls as `server / tool`.
  await update({
    onOpenTour,
    state: withItems([publish('t', 'parallel-code / tour_publish', 'completed')]),
  });
  expect(button('Open tour ↗').closest('details')).toBeNull();
  await act(() => button('Open tour ↗').click());
  expect(onOpenTour).toHaveBeenCalledOnce();
  // Only the newest publish is held, so an earlier run must not offer it.
  await update({
    onOpenTour,
    state: withItems([
      publish('t', 'mcp__parallel-code__tour_publish', 'completed'),
      { id: 'a', kind: 'assistant', text: 'Published.' },
      publish('u', 'mcp__parallel-code__tour_publish', 'completed'),
    ]),
  });
  const groups = container.querySelectorAll('.chat-activity-group');
  expect(groups[0].textContent).not.toContain('Open tour');
  expect(groups[1].textContent).toContain('Open tour');
  await update({
    onOpenTour: undefined,
    state: withItems([publish('t', 'mcp__parallel-code__tour_publish', 'completed')]),
  });
  expect(container.textContent).not.toContain('Open tour');
});

it('links the task a tool run started beside that run', async () => {
  const open = vi.fn();
  const call = {
    id: 'c',
    kind: 'tool' as const,
    text: '"id": "t1"',
    activity: {
      type: 'tool' as const,
      label: 'mcp__parallel-code__create_task',
      status: 'completed' as const,
    },
  };
  await update({
    state: { ...props.state, items: [call] },
    threadsIn: (items) =>
      // Frames reach the view cloned, so the run is found by id.
      items.some((item) => item.id === call.id)
        ? [{ taskId: 't1', name: 'Fix login', status: 'Waiting for input', urgent: true, open }]
        : [],
  });
  const link = button('↳ Fix login· Waiting for input');
  expect(link.closest('details')).toBeNull();
  expect(link.hasAttribute('data-urgent')).toBe(true);
  await act(() => link.click());
  expect(open).toHaveBeenCalledOnce();
});

it('shows a quiet chat only the tasks a tool run started, and its calls behind a count', async () => {
  const call = (id: string, status: 'completed' | 'failed') => ({
    id,
    kind: 'tool' as const,
    text: '"id": "t1"',
    activity: { type: 'tool' as const, label: 'mcp__parallel-code__create_task', status },
  });
  await update({
    quiet: true,
    state: { ...props.state, items: [call('c', 'completed')] },
    threadsIn: () => [
      { taskId: 't1', name: 'Fix login', status: 'Working', urgent: false, open: vi.fn() },
    ],
  });
  expect(container.querySelector('.chat-activity-summary')).toBeNull();
  expect(button('↳ Fix login· Working').closest('details')).toBeNull();
  const more = container.querySelector<HTMLElement>('.chat-activity-more');
  expect(more?.textContent).toBe('1 tool call');
  // Agents retry failed calls routinely: a failure is named beside the count, not opened.
  await update({ state: { ...props.state, items: [call('c', 'failed')] } });
  expect(container.querySelector('.chat-activity-summary')).toBeNull();
  const outcome = container.querySelector('.chat-activity-quiet > .chat-activity-outcome');
  expect(outcome?.textContent).toBe('1 failed');
  expect(container.querySelector<HTMLDetailsElement>('.chat-activity-quiet details')?.open).toBe(
    false,
  );
  const declined = {
    ...call('d', 'completed'),
    activity: { ...call('d', 'completed').activity, status: 'declined' as const },
  };
  const stopped = {
    ...call('s', 'completed'),
    activity: { ...call('s', 'completed').activity, status: 'interrupted' as const },
  };
  await update({ state: { ...props.state, items: [call('c', 'failed'), declined, stopped] } });
  const outcomes = container.querySelectorAll('.chat-activity-quiet > .chat-activity-outcome');
  expect(Array.from(outcomes, (o) => o.textContent)).toEqual([
    '1 failed',
    '1 declined',
    '1 stopped',
  ]);
});

it('shows task reports the app sent a quiet chat as one line', async () => {
  const reports = {
    id: 'r',
    kind: 'user' as const,
    text: 'Task reports from the app, the newest state of each task you follow.\n- “A” finished.\n- “B” failed.',
  };
  await update({ quiet: true, state: { ...props.state, items: [reports] } });
  const line = container.querySelector('.chat-app-message summary');
  expect(line?.textContent).toBe('2 task reports');
  expect(container.querySelector('.chat-user-turn')).toBeNull();
  // The app wrote it, not the user, so showing tool calls does not unfold it.
  await update({ quiet: false });
  expect(container.querySelector('.chat-app-message summary')?.textContent).toBe('2 task reports');
});

it("keeps the user's own message in a quiet chat, even when it starts like the app's", async () => {
  const typed = {
    id: 'u',
    kind: 'user' as const,
    text: 'Scheduled prompt Morning triage keeps failing',
  };
  await update({ quiet: true, state: { ...props.state, items: [typed] } });
  expect(container.querySelector('.chat-app-message')).toBeNull();
  expect(container.querySelector('.chat-user-message')?.textContent).toBe(typed.text);
});

// The status line above the composer says the run works, so the quiet transcript
// does not repeat it.
it('says once, above the composer, that a quiet run is still working', async () => {
  const running = {
    id: 'c',
    kind: 'tool' as const,
    text: '',
    activity: {
      type: 'tool' as const,
      label: 'mcp__parallel-code__list_created_tasks',
      status: 'running' as const,
    },
  };
  await update({ quiet: true, state: { ...props.state, status: 'working', items: [running] } });
  expect(container.querySelector('.chat-activity-quiet')?.textContent).not.toContain('Working');
  expect(container.querySelector('.chat-activity-quiet .inline-spinner')).toBeNull();
  expect(container.querySelector('.chat-progress [role="status"]')?.textContent).toBe(
    'Working… · mcp__parallel-code__list_created_tasks',
  );
});

it('says a run waits for the user, not that it works, while a request is open', async () => {
  const running = {
    id: 'c',
    kind: 'tool' as const,
    text: '',
    activity: { type: 'tool' as const, label: 'Edit src/dates.ts', status: 'running' as const },
  };
  const requests = [{ id: 'r', kind: 'approval' as const, text: 'Edit src/dates.ts', since: 1 }];
  await update({
    quiet: true,
    state: { ...props.state, status: 'working', items: [running], requests },
  });
  expect(container.querySelector('.chat-progress [role="status"]')?.textContent).toBe(
    'Waiting for your input',
  );
  expect(container.querySelector('.inline-spinner')).toBeNull();
  await update({ quiet: false });
  expect(container.querySelector('.chat-current-operation')?.textContent).toBe(
    'Waiting for you · Edit src/dates.ts',
  );
});

it('says only the run holding the asked-about call waits for the user', async () => {
  const call = (id: string, label: string) => ({
    id,
    kind: 'tool' as const,
    text: '',
    activity: { type: 'tool' as const, label, status: 'running' as const },
  });
  const items = [
    call('agent', 'Agent: Find the auth flow'),
    { id: 'say', kind: 'assistant' as const, text: 'Meanwhile, fixing the date.' },
    call('edit', 'Edit src/dates.ts'),
  ];
  const ask = (callId?: string) => [
    { id: 'r', kind: 'approval' as const, text: 'Edit src/dates.ts', since: 1, callId },
  ];
  const operations = () =>
    [...container.querySelectorAll('.chat-current-operation')].map((node) => node.textContent);
  await update({ state: { ...props.state, status: 'working', items, requests: ask('edit') } });
  expect(operations()).toEqual([
    'Running · Agent: Find the auth flow',
    'Waiting for you · Edit src/dates.ts',
  ]);
  // An ask the transcript shows no call for could hold up any of them.
  await update({ state: { ...props.state, status: 'working', items, requests: ask('hidden') } });
  expect(operations()).toEqual([
    'Waiting for you · Agent: Find the auth flow',
    'Waiting for you · Edit src/dates.ts',
  ]);
});

it('names the step a running sub-agent is on, until its call ends', async () => {
  const agent = {
    id: 'task',
    kind: 'tool' as const,
    text: '',
    activity: {
      type: 'tool' as const,
      label: 'Agent: Find the auth flow',
      status: 'running' as const,
      progress: 'Read: src/auth.ts',
    },
  };
  const step = 'Agent: Find the auth flow › Read: src/auth.ts';
  await update({ quiet: true, state: { ...props.state, status: 'working', items: [agent] } });
  expect(container.querySelector('.chat-progress [role="status"]')?.textContent).toBe(
    `Working… · ${step}`,
  );
  await update({ quiet: false });
  expect(container.querySelector('.chat-current-operation')?.textContent).toBe(`Running · ${step}`);
  expect(container.querySelector('.chat-tool-label')?.textContent).toBe(step);
  const done = { ...agent, activity: { ...agent.activity, status: 'completed' as const } };
  await update({ state: { ...props.state, status: 'ready', items: [done] } });
  expect(container.querySelector('.chat-tool-label')?.textContent).toBe(
    'Agent: Find the auth flow',
  );
});

it('offers to show tool calls from the More menu when the host lets the reader choose', async () => {
  const toggle = () => document.querySelector<HTMLButtonElement>('[role="menuitemcheckbox"]');
  // Without a choice to offer, the phone's menu has nothing in it.
  await update({ quiet: true });
  expect(container.querySelector('[aria-label="More actions"]')).toBeNull();
  const onQuiet = vi.fn();
  await update({ onQuiet });
  await act(() => button('More actions').click());
  expect(toggle()?.textContent).toContain('Show tool calls');
  expect(toggle()?.getAttribute('aria-checked')).toBe('false');
  // The keyboard reaches it like any other entry.
  expect(document.activeElement).toBe(toggle());
  await act(() => toggle()?.click());
  expect(onQuiet).toHaveBeenCalledWith(false);
  await update({ quiet: false });
  await act(() => button('More actions').click());
  expect(toggle()?.getAttribute('aria-checked')).toBe('true');
  await act(() => toggle()?.click());
  expect(onQuiet).toHaveBeenLastCalledWith(true);
});

it('keeps what a quiet run changed, and its tour, outside its call count', async () => {
  const onReview = vi.fn();
  const onOpenTour = vi.fn();
  const edit = {
    id: 'edit',
    kind: 'tool' as const,
    text: '',
    activity: {
      type: 'files' as const,
      files: ['src/app.ts', 'src/b.ts'],
      label: 'src/app.ts',
      status: 'completed' as const,
      diffs: [{ path: 'src/app.ts', diff: '@@ -1 +1,2 @@\n-a\n+b\n+c', added: 2, removed: 1 }],
    },
  };
  const tour = {
    id: 'tour',
    kind: 'tool' as const,
    text: '',
    activity: {
      type: 'tool' as const,
      label: 'mcp__parallel-code__tour_publish',
      status: 'completed' as const,
    },
  };
  await update({
    quiet: true,
    onReview,
    onOpenTour,
    state: { ...props.state, items: [edit, tour] },
  });
  const group = container.querySelector('.chat-activity-quiet');
  const outside = (selector: string) => group?.querySelector(`:scope > ${selector}`);
  expect(outside('.chat-activity-changed')?.textContent).toBe('2 files changed+2 −1');
  await act(() => button('Review changes ↗').click());
  expect(onReview).toHaveBeenCalledWith();
  expect(button('Review changes ↗').closest('details')).toBeNull();
  await act(() => button('Open tour ↗').click());
  expect(onOpenTour).toHaveBeenCalledOnce();
});

it('keeps a quiet chat answer visible when bookkeeping calls follow it', async () => {
  const items: ChatItem[] = [
    { id: 'n', kind: 'assistant', text: 'Let me check.' },
    {
      id: 'c',
      kind: 'tool',
      text: '',
      activity: { type: 'tool', label: 'Read', status: 'completed' },
    },
    { id: 'done', kind: 'assistant', text: 'Fixed the login bug.' },
    {
      id: 'card',
      kind: 'tool',
      text: '',
      activity: { type: 'tool', label: 'mcp__parallel-code__card_publish', status: 'completed' },
    },
    { id: 'u2', kind: 'user', text: 'Thanks' },
  ];
  await update({ quiet: true, state: { ...props.state, items } });
  const answers = Array.from(container.querySelectorAll('.chat-transcript > .chat-answer'));
  expect(answers.map((answer) => answer.textContent?.trim())).toEqual(['Fixed the login bug.']);
});

it('keeps a quiet chat answer visible when the agent checks something before its closing words', async () => {
  const answer =
    'Merge appears when the task has a worktree branch.\n\nFinish appears once the agent calls request_finish.';
  const items: ChatItem[] = [
    { id: 'a', kind: 'assistant', text: answer },
    {
      id: 'c',
      kind: 'tool',
      text: '',
      activity: { type: 'tool', label: 'Bash', status: 'completed' },
    },
    { id: 'done', kind: 'assistant', text: 'Nothing changed.' },
  ];
  await update({ quiet: true, state: { ...props.state, items } });
  const answers = Array.from(container.querySelectorAll('.chat-transcript > .chat-answer'));
  expect(answers).toHaveLength(2);
  expect(answers[0].textContent).toContain('Finish appears once the agent calls request_finish.');
  // A long answer in one paragraph is not narration either.
  const long = 'Merge appears for worktree tasks. '.repeat(8);
  await update({
    state: { ...props.state, items: [{ ...items[0], text: long }, ...items.slice(1)] },
  });
  expect(container.querySelectorAll('.chat-transcript > .chat-answer')).toHaveLength(2);
});

it("folds the agent's thinking away, inside the run of calls it led to", async () => {
  const call = (id: string): ChatItem => ({
    id,
    kind: 'tool',
    text: '',
    activity: { type: 'tool', label: 'Read', status: 'completed' },
  });
  const think = (id: string, text: string): ChatItem => ({ id, kind: 'thinking', text });
  const thoughts = () =>
    Array.from(container.querySelectorAll<HTMLDetailsElement>('.chat-thinking'));
  await update({
    state: {
      ...props.state,
      items: [
        { id: 'u', kind: 'user', text: 'Why are dates off?' },
        think('t1', '**Checking the offset**\n\nIt is applied twice.'),
        call('c1'),
        think('t2', 'The test confirms it.'),
        call('c2'),
        { id: 'a', kind: 'assistant', text: 'The offset is applied twice.' },
      ],
    },
  });
  // Thinking between calls does not split them into groups of one.
  expect(container.querySelectorAll('.chat-activity-group')).toHaveLength(1);
  expect(container.querySelector('.chat-activity-label')?.textContent).toBe('2 operations');
  for (const quiet of [false, true]) {
    await update({ quiet });
    await act(() => container.querySelector<HTMLElement>('.chat-activity-group summary')?.click());
    expect(
      thoughts().map((thought) => [thought.open, thought.querySelector('summary')?.textContent]),
    ).toEqual([
      [false, 'ThinkingChecking the offset'],
      [false, 'ThinkingThe test confirms it.'],
    ]);
  }
  await act(() => thoughts()[0].querySelector('summary')?.click());
  expect(thoughts()[0].open).toBe(true);
  expect(thoughts()[0].textContent).toContain('It is applied twice.');
  // Thinking with no call after it folds the same way, without a call count.
  await update({
    quiet: false,
    state: {
      ...props.state,
      items: [
        { id: 'u', kind: 'user', text: 'Why are dates off?' },
        think('t', 'Simple enough.'),
        { id: 'a', kind: 'assistant', text: 'The offset is applied twice.' },
      ],
    },
  });
  expect(container.querySelector('.chat-activity-group')).toBeNull();
  expect(thoughts().map((thought) => thought.open)).toEqual([false]);
});

it('shows when the user wrote and, quietly, how long the agent worked', async () => {
  const sent = Date.UTC(2026, 11, 11, 9, 5);
  const items: ChatItem[] = [
    { id: 'u', kind: 'user', text: 'Fix the login bug', at: sent },
    { id: 'a', kind: 'assistant', text: 'Fixed it.', at: sent + 60_000, tookMs: 125_000 },
  ];
  await update({ state: { ...props.state, items } });
  const time = container.querySelector('.chat-user-turn .chat-speaker time');
  expect(time?.getAttribute('datetime')).toBe('2026-12-11T09:05:00.000Z');
  expect(container.querySelector('.chat-answer .chat-took')?.textContent).toBe('Worked for 2m 05s');
  // History that does not say when shows neither.
  const untimed: ChatItem[] = [
    { id: 'u', kind: 'user', text: 'Fix the login bug' },
    { id: 'a', kind: 'assistant', text: 'Fixed it.' },
  ];
  await update({ state: { ...props.state, items: untimed } });
  expect(container.querySelector('.chat-speaker time')).toBeNull();
  expect(container.querySelector('.chat-took')).toBeNull();
});

it("keeps a quiet run's calls open while the agent goes on talking", async () => {
  const items: ChatItem[] = [
    { id: 'n1', kind: 'assistant', text: 'Let me check.' },
    {
      id: 'c1',
      kind: 'tool',
      text: '',
      activity: { type: 'tool', label: 'Read', status: 'completed' },
    },
  ];
  await update({ quiet: true, state: { ...props.state, status: 'working', items } });
  const more = () => container.querySelector<HTMLDetailsElement>('.chat-activity-quiet details');
  const opened = more();
  await act(() => opened?.querySelector('summary')?.click());
  expect(opened?.open).toBe(true);
  // The agent says more, so its first line becomes narration that joins the run.
  await update({
    state: {
      ...props.state,
      status: 'working',
      items: [...items, { id: 'n2', kind: 'assistant', text: 'Found it.' }],
    },
  });
  expect(more()).toBe(opened);
  expect(opened?.open).toBe(true);
  expect(opened?.querySelector('.chat-activity-narration')?.textContent?.trim()).toBe(
    'Let me check.',
  );
});

it('folds the narration between tool calls of a quiet chat behind its call count', async () => {
  const call = (id: string) => ({
    id,
    kind: 'tool' as const,
    text: '',
    activity: { type: 'tool' as const, label: 'Read', status: 'completed' as const },
  });
  const say = (id: string, text: string) => ({ id, kind: 'assistant' as const, text });
  const items: ChatItem[] = [
    say('n1', 'Let me look at the store.'),
    call('c1'),
    say('n2', 'Now the view.'),
    call('c2'),
    say('done', 'The bug is in the view.'),
  ];
  await update({ quiet: true, state: { ...props.state, items } });
  const answers = Array.from(container.querySelectorAll('.chat-transcript > .chat-answer'));
  expect(answers.map((answer) => answer.textContent?.trim())).toEqual(['The bug is in the view.']);
  const groups = container.querySelectorAll('.chat-activity-quiet');
  expect(groups).toHaveLength(1);
  const more = groups[0].querySelector<HTMLElement>('.chat-activity-more');
  expect(more?.textContent).toBe('2 tool calls');
  await act(() => more?.click());
  expect(groups[0].querySelector('.chat-activity-narration')?.textContent?.trim()).toBe(
    'Let me look at the store.',
  );
  // A chat that is not quiet keeps each message where the agent said it.
  await update({ quiet: false });
  expect(container.querySelectorAll('.chat-transcript > .chat-answer')).toHaveLength(3);
});

it('keeps a selection dragged out of the transcript inside it', () => {
  const scroller = container.querySelector('.chat-scroll');
  const extend = vi.fn();
  // happy-dom has no caret lookup or mouse selection, so both are faked.
  const caret = { offsetNode: scroller, offset: 0 };
  Object.defineProperty(document, 'caretPositionFromPoint', {
    value: () => caret,
    configurable: true,
  });
  const selection = vi.spyOn(document, 'getSelection').mockReturnValue({
    anchorNode: scroller,
    focusNode: document.body,
    focusOffset: 0,
    extend,
    toString: () => '',
  } as unknown as Selection);
  try {
    scroller?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, buttons: 1 }));
    scroller?.dispatchEvent(new Event('selectstart', { bubbles: true }));
    document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    expect(extend).toHaveBeenCalledWith(scroller, 0);
  } finally {
    selection.mockRestore();
    Reflect.deleteProperty(document, 'caretPositionFromPoint');
  }
});

it('leaves a settled, highlighted answer alone while the agent works on', async () => {
  // Loading the highlighter and its grammar can take seconds on a busy machine;
  // done up front, it does not count against the wait for the view below.
  await highlightLines('const a = 1;', 'ts');
  const answer = { id: 'a', kind: 'assistant' as const, text: 'Run:\n\n```ts\nconst a = 1;\n```' };
  await update({ state: { ...props.state, items: [...props.state.items, answer] } });
  await vi.waitFor(() => expect(container.querySelector('.chat-markdown [style]')).not.toBeNull());
  const markdown = container.querySelector('.chat-markdown');
  // A marker survives only if the view never rewrites this message's HTML.
  markdown?.append(document.createElement('mark'));
  for (const text of ['Now', 'Now more', 'Now more text'])
    await update({
      state: {
        ...props.state,
        status: 'working',
        items: [...props.state.items, answer, { id: 'b', kind: 'assistant', text }],
      },
    });
  await update({ state: { ...props.state, status: 'ready' } });
  expect(markdown?.isConnected).toBe(true);
  expect(markdown?.querySelector('mark')).not.toBeNull();
}, 15000);

it('keeps an edit group closed once the reader closes it, even after a declined edit', async () => {
  const edit = (id: string, status: 'running' | 'declined') => ({
    id,
    kind: 'tool' as const,
    text: '',
    activity: {
      type: 'files' as const,
      files: ['a.ts'],
      label: 'a.ts',
      status,
      diffs: [{ path: 'a.ts', diff: '-a\n+b', added: 1, removed: 1 }],
    },
  });
  const working = { ...props.state, status: 'working' as const };
  await update({ state: { ...working, items: [...working.items, edit('e1', 'running')] } });
  const group = container.querySelector<HTMLDetailsElement>('.chat-activity-group > details');
  expect(group?.open).toBe(false);
  await act(() => group?.querySelector('summary')?.click());
  expect(group?.open).toBe(true);
  await act(() => group?.querySelector('summary')?.click());
  await update({ state: { ...working, items: [...working.items, edit('e1', 'declined')] } });
  await update({
    state: { ...working, items: [...working.items, edit('e1', 'declined'), edit('e2', 'running')] },
  });
  expect(group?.open).toBe(false);
});

it('puts a message that failed after the view closed back for the next view', async () => {
  let fail: (error: Error) => void = () => {};
  send.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
  await drop([screenshot()]);
  await act(() => button('Send message').click());
  expect(props.draft).toBe('');
  expect(container.querySelector('.chat-context-chips')?.textContent ?? '').not.toContain(
    'screen.png',
  );
  dispose?.();
  await act(() => fail(new Error('Disconnected')));
  mount();
  await settle();
  expect(composer().value).toBe('');
  expect(container.querySelector('.chat-queue')?.textContent).toContain('Keep my draft');
  await act(() => button('Retry queued message').click());
  expect(send).toHaveBeenLastCalledWith('Keep my draft', [
    expect.objectContaining({ name: 'screen.png' }),
  ]);
});

it('keeps the chosen model selected when the model list grows in place', async () => {
  const model = (id: string) => ({
    model: id,
    displayName: id,
    supportedReasoningEfforts: [],
  });
  await update({ state: { ...props.state, model: 'model-b', models: [model('model-a')] } });
  await update({
    state: { ...props.state, model: 'model-b', models: [model('model-a'), model('model-b')] },
  });
  expect(container.querySelector<HTMLSelectElement>('[aria-label="Model"]')?.value).toBe('model-b');
});

it('finds a command and the lines an edit changed, even with the rows closed', async () => {
  await update({
    state: {
      ...props.state,
      items: [
        {
          id: 'run',
          kind: 'tool',
          text: '1 passed',
          activity: {
            type: 'command',
            command: 'npm run lint',
            label: 'lint',
            status: 'completed',
          },
        },
        {
          id: 'edit',
          kind: 'tool',
          text: '',
          activity: {
            type: 'files',
            files: ['src/app.ts'],
            label: 'src/app.ts',
            status: 'completed',
            diffs: [{ path: 'src/app.ts', diff: '-old\n+return needle;', added: 1, removed: 1 }],
          },
        },
      ],
    },
  });
  await act(() => button('Search conversation').click());
  const input = container.querySelector<HTMLInputElement>('[aria-label="Search conversation"]');
  if (!input) throw new Error('Missing search field');
  const search = (text: string) =>
    act(() => {
      input.value = text;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  const results = () =>
    Array.from(container.querySelectorAll('.chat-search-results button'), (b) => b.textContent);
  await search('run lint');
  expect(results()).toEqual([expect.stringContaining('npm run lint')]);
  await search('needle');
  expect(results()).toEqual([expect.stringContaining('return needle;')]);
});

it('copies a message from its icon button and confirms it', async () => {
  const writeText = vi.fn(async () => undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  await act(() => button('Copy message').click());
  expect(writeText).toHaveBeenCalledWith('Earlier prompt');
  expect(button('Copied').querySelector('svg')).not.toBeNull();
  expect(container.textContent).not.toContain('Use as new prompt');
});

it('copies a code block from its own button', async () => {
  const writeText = vi.fn(async () => undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  await update({
    state: {
      ...props.state,
      items: [
        ...props.state.items,
        { id: 'a', kind: 'assistant', text: 'Run:\n\n```sh\nnpm run lint\nnpm test\n```\n' },
      ],
    },
  });
  await act(() => button('Copy code').click());
  expect(writeText).toHaveBeenCalledWith('npm run lint\nnpm test');
  // The answer counts as streaming again once the agent works on, before new text.
  await update({ state: { ...props.state, status: 'working' } });
  expect(container.querySelectorAll('.chat-code')).toHaveLength(0);
  await update({ state: { ...props.state, status: 'ready' } });
  expect(container.querySelectorAll('.chat-code')).toHaveLength(1);
  expect(container.querySelectorAll('.chat-code [aria-label="Copy code"]')).toHaveLength(1);
});

it('keeps declined and interrupted outcomes visible in a collapsed activity summary', async () => {
  await update({
    state: {
      ...props.state,
      items: [
        {
          id: 'declined',
          kind: 'tool',
          text: '',
          activity: {
            type: 'tool',
            label: 'Read private.ts',
            files: ['private.ts'],
            status: 'declined',
          },
        },
        {
          id: 'stopped',
          kind: 'tool',
          text: '',
          activity: { type: 'command', label: 'npm test', status: 'interrupted' },
        },
      ],
    },
  });
  const group = container.querySelector<HTMLDetailsElement>('.chat-activity-group > details');
  expect(group?.open).toBe(false);
  const summary = group?.querySelector('.chat-activity-summary');
  expect(summary?.textContent).toContain('1 declined');
  expect(summary?.textContent).toContain('1 stopped');
  expect(summary?.textContent).not.toContain('inspected');
});

it('keeps a dismissed failure group closed until another operation fails', async () => {
  const failed = {
    id: 'failed',
    kind: 'tool' as const,
    text: 'Command failed',
    activity: { type: 'command' as const, label: 'npm test', status: 'failed' as const },
  };
  const command = {
    id: 'next',
    kind: 'tool' as const,
    text: '',
    activity: { type: 'command' as const, label: 'npm run check', status: 'running' as const },
  };
  await update({ state: { ...props.state, items: [failed] } });
  const group = container.querySelector<HTMLDetailsElement>('.chat-activity-group > details');
  expect(group?.open).toBe(true);
  await act(() => group?.querySelector('summary')?.click());
  await update({ state: { ...props.state, items: [failed, command] } });
  expect(group?.open).toBe(false);
  expect(group?.querySelector('.chat-current-operation')?.textContent).toContain(
    'Running · npm run check',
  );
  await update({
    state: {
      ...props.state,
      items: [failed, { ...command, activity: { ...command.activity, status: 'failed' } }],
    },
  });
  expect(group?.open).toBe(true);
});

it('includes uncategorized tool work alongside file and command summaries', async () => {
  await update({
    state: {
      ...props.state,
      items: [
        {
          id: 'read',
          kind: 'tool',
          text: '',
          activity: { type: 'tool', label: 'Read app.ts', files: ['app.ts'], status: 'completed' },
        },
        {
          id: 'lookup',
          kind: 'tool',
          text: '',
          activity: { type: 'tool', label: 'Search documentation', status: 'completed' },
        },
      ],
    },
  });
  expect(container.querySelector('.chat-activity-label')?.textContent).toBe(
    '1 file inspected · 1 other operation',
  );
});

it('runs a ! draft as a shell command and keeps attachments for the next message', async () => {
  const shell = vi.fn(async () => {});
  await update({ draft: '', onShell: shell });
  expect(composer().placeholder).toContain('! shell');
  await drop([screenshot()]);
  await type('!git status');
  expect(composer().closest('.chat-composer')?.classList.contains('chat-composer-shell')).toBe(
    true,
  );
  // Entering shell mode must not add a row: the composer never jumps.
  expect(container.querySelector('.chat-composer-status')).toBeNull();
  expect(button('Run command').title).toContain('Claude answers its output');
  await act(() => button('Run command').click());
  expect(shell).toHaveBeenCalledWith('git status');
  expect(send).not.toHaveBeenCalled();
  expect(composer().value).toBe('');
  // A command appears in the log once it starts; no sending copy stands in for it.
  expect(container.querySelector('.chat-user-sending')).toBeNull();
  expect(container.querySelector('img')).not.toBeNull();
});

it('shows the ! as a prompt beside the command, and Backspace before it leaves shell mode', async () => {
  await update({ draft: '', onShell: vi.fn(async () => {}) });
  expect(composer().getAttribute('spellcheck')).toBe('true');
  await type('!');
  const prompt = () => container.querySelector('.chat-shell-prompt');
  expect(prompt()?.textContent).toBe('!');
  expect(composer().value).toBe('');
  // Commands are not prose; red underlines on flags and paths are noise.
  expect(composer().getAttribute('spellcheck')).toBe('false');
  await type('ls');
  expect(composer().value).toBe('ls');
  expect(props.draft).toBe('!ls');
  composer().setSelectionRange(0, 0);
  expect(press('Backspace')).toBe(false);
  await settle();
  expect(props.draft).toBe('ls');
  expect(prompt()).toBeNull();
  expect(composer().value).toBe('ls');
  expect(composer().getAttribute('spellcheck')).toBe('true');
});

it('keeps the caret on the command when a ! is typed before it', async () => {
  await update({ draft: 'ls -la', onShell: vi.fn(async () => {}) });
  const input = composer();
  input.value = '!ls -la';
  input.setSelectionRange(1, 1);
  await act(() => input.dispatchEvent(new InputEvent('input', { data: '!', bubbles: true })));
  expect(props.draft).toBe('!ls -la');
  expect(input.value).toBe('ls -la');
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, 0]);
});

it('shows only the command for a ! draft with leading space or a second bang', async () => {
  await update({ draft: '  !ls', onShell: vi.fn(async () => {}) });
  expect(composer().value).toBe('ls');
  await update({ draft: '!!x' });
  expect(composer().value).toBe('!x');
  composer().setSelectionRange(0, 0);
  press('Backspace');
  await settle();
  // One bang per Backspace, as in the terminal; `!x` is still a command.
  expect(props.draft).toBe('!x');
  expect(composer().value).toBe('x');
});

it('leaves shell mode on Backspace only with the caret at the start and no composition', async () => {
  await update({ draft: '!ls', onShell: vi.fn(async () => {}) });
  composer().setSelectionRange(0, 2);
  expect(press('Backspace')).toBe(true);
  composer().setSelectionRange(0, 0);
  expect(press('Backspace', { isComposing: true })).toBe(true);
  await settle();
  expect(props.draft).toBe('!ls');
});

it('queues a ! command while the agent works and runs it once it is ready', async () => {
  const shell = vi.fn(async () => {});
  await update({
    draft: '!npm test',
    onShell: shell,
    state: { ...props.state, status: 'working' },
  });
  await act(() => button('Queue command').click());
  expect(container.querySelector('[aria-label="Queued messages"]')?.textContent).toContain(
    '!npm test',
  );
  expect(shell).not.toHaveBeenCalled();
  await update({ state: { ...props.state, status: 'ready' } });
  expect(shell).toHaveBeenCalledWith('npm test');
});

it('sends a ! message to the agent when the chat cannot run commands', async () => {
  await update({ draft: '!important' });
  expect(composer().closest('.chat-composer')?.classList.contains('chat-composer-shell')).toBe(
    false,
  );
  await act(() => enter());
  expect(send).toHaveBeenCalledWith('!important', []);
});

it('shows a command the user ran with its output, apart from agent activity', async () => {
  await update({
    state: {
      ...props.state,
      items: [
        ...props.state.items,
        {
          id: 's',
          kind: 'shell',
          text: 'boom',
          activity: {
            type: 'command',
            label: 'make',
            command: 'make',
            status: 'failed',
            exitCode: 2,
          },
        },
      ],
    },
  });
  const turn = container.querySelector('.chat-shell-turn');
  expect(turn?.querySelector('.chat-speaker')?.textContent).toBe('You · Shell · Failed · exit 2');
  expect(turn?.querySelector('pre')?.textContent).toBe('$ make\nboom');
  expect(container.querySelector('.chat-tool')).toBeNull();
});

it('names Stop for the command while one runs', async () => {
  await update({
    state: {
      ...props.state,
      status: 'working',
      items: [
        {
          id: 's',
          kind: 'shell',
          text: '',
          activity: { type: 'command', label: 'sleep 9', command: 'sleep 9', status: 'running' },
        },
      ],
    },
  });
  expect(button('Stop command')).toBeDefined();
});

it('offers no Run for a ! with no command after it', async () => {
  await update({ draft: '!', onShell: vi.fn(async () => {}) });
  expect(button('Run command').disabled).toBe(true);
  await update({ draft: '!ls' });
  expect(button('Run command').disabled).toBe(false);
});

it('brings a command the user starts into view', async () => {
  await update({ draft: '', onShell: vi.fn(async () => {}) });
  const log = container.querySelector<HTMLElement>('.chat-scroll');
  if (!log) throw new Error('Missing log');
  Object.defineProperty(log, 'scrollHeight', { configurable: true, value: 900 });
  log.scrollTop = 0;
  await update({
    state: {
      ...props.state,
      status: 'working',
      items: [
        ...props.state.items,
        {
          id: 's',
          kind: 'shell',
          text: '',
          activity: { type: 'command', label: 'ls', command: 'ls', status: 'running' },
        },
      ],
    },
  });
  expect(log.scrollTop).toBe(900);
});

const sidePanel = () => container.querySelector<HTMLElement>('aside[aria-label="Side question"]');

it('answers a /btw question in a side panel without touching the conversation', async () => {
  const ask = vi.fn(async () => 'It is **42**.');
  await update({
    draft: '/btw what is x?',
    onSideQuestion: ask,
    state: { ...props.state, status: 'working' },
  });
  expect(button('Ask side question')).toBeTruthy();
  await act(() => enter());
  expect(ask).toHaveBeenCalledWith('what is x?', []);
  expect(send).not.toHaveBeenCalled();
  expect(container.querySelector('[aria-label="Queued messages"]')).toBeNull();
  expect(composer().value).toBe('');
  expect(sidePanel()?.textContent).toContain('what is x?');
  expect(sidePanel()?.querySelector('strong')?.textContent).toBe('42');
});

it('sends earlier answers with a follow-up, and closing the panel forgets them', async () => {
  const ask = vi.fn(async (question: string) => `answer to ${question}`);
  await update({ draft: '/btw first', onSideQuestion: ask });
  await act(() => enter());
  const followUp = sidePanel()?.querySelector('textarea');
  if (!followUp) throw new Error('Missing follow-up field');
  followUp.value = 'second';
  await act(() =>
    followUp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
  );
  expect(ask).toHaveBeenLastCalledWith('second', [
    { question: 'first', response: 'answer to first' },
  ]);
  expect(sidePanel()?.textContent).toContain('answer to second');
  await act(() => button('Close side question').click());
  expect(sidePanel()).toBeNull();
  await update({ draft: '/btw third' });
  await act(() => enter());
  expect(ask).toHaveBeenLastCalledWith('third', []);
});

it('shows a side question that failed in the panel', async () => {
  await update({
    draft: '/btw why?',
    onSideQuestion: vi.fn(async () => {
      throw new Error('Claude had no answer. Try again.');
    }),
  });
  await act(() => enter());
  expect(sidePanel()?.querySelector('[role="alert"]')?.textContent).toContain('no answer');
});

it('sends /btw to the agent when the chat cannot answer side questions', async () => {
  await update({ draft: '/btw what is x?' });
  await act(() => enter());
  expect(send).toHaveBeenCalledWith('/btw what is x?', []);
  expect(sidePanel()).toBeNull();
});

it('closes the side panel on Esc without stopping the agent', async () => {
  const stop = vi.fn(async () => {});
  await update({
    draft: '/btw what is x?',
    onSideQuestion: vi.fn(async () => 'x'),
    onStop: stop,
    state: { ...props.state, status: 'working' },
  });
  await act(() => enter());
  const focused = document.activeElement;
  expect(focused?.closest('aside[aria-label="Side question"]')).not.toBeNull();
  await act(() =>
    focused?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    ),
  );
  expect(sidePanel()).toBeNull();
  expect(stop).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(composer());
});

it('opens a sent image and an image in an answer at full size, and Escape closes it', async () => {
  const data = 'iVBORw0KGgo=';
  const items: ChatItem[] = [
    {
      id: 'u',
      kind: 'user',
      text: 'Look',
      images: [{ name: 'shot.png', mediaType: 'image/png', data }],
    },
    { id: 'a', kind: 'assistant', text: `![chart](data:image/png;base64,${data})` },
  ];
  await update({ state: { ...props.state, items } });

  for (const label of ['Enlarge shot.png', 'Enlarge chart']) {
    const opener = button(label);
    await act(() => opener.click());
    const lightbox = document.getElementById('lightbox');
    expect(lightbox?.getAttribute('aria-label')).toBe(label.replace('Enlarge ', ''));
    expect(lightbox?.querySelector('img')?.getAttribute('src')).toBe(
      `data:image/png;base64,${data}`,
    );
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    expect(document.getElementById('lightbox')).toBeNull();
    expect(document.activeElement).toBe(opener);
  }
});

/** happy-dom never reports an intersection; this one does when the test scrolls. */
function stubIntersections() {
  const observed = new Set<(isIntersecting: boolean) => void>();
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      private callback: (entries: { isIntersecting: boolean }[]) => void;
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        this.callback = callback;
      }
      observe() {
        observed.add((isIntersecting) => this.callback([{ isIntersecting }]));
      }
      disconnect() {}
    },
  );
  const report = (near: boolean) => act(() => observed.forEach((run) => run(near)));
  return { reveal: () => report(true), scrollAway: () => report(false) };
}

describe('images an answer links to', () => {
  const src = 'data:image/png;base64,AQID';
  const thumbnails = () =>
    Array.from(container.querySelectorAll<HTMLAnchorElement>('.chat-linked-image'));
  const answer = (text: string): ChatItem[] => [{ id: 'a', kind: 'assistant', text }];
  afterEach(() => vi.unstubAllGlobals());

  it('shows each once as a thumbnail that opens the file, read only when scrolled near', async () => {
    const { reveal } = stubIntersections();
    const read = vi.fn(async () => src);
    const onOpenFile = vi.fn();
    const text =
      'See `/tmp/before.png`, [after](docs/after.png), ![chart](/tmp/chart.webp), /tmp/before.png and /tmp/notes.md';
    await update({
      state: { ...props.state, items: answer(text) },
      linkedImages: { locate: async (link) => link, read },
      onOpenFile,
    });
    expect(thumbnails().map((link) => link.title)).toEqual([
      '/tmp/before.png',
      'docs/after.png',
      '/tmp/chart.webp',
    ]);
    expect(read).not.toHaveBeenCalled();

    await reveal();
    expect(read.mock.calls).toEqual([['/tmp/before.png'], ['docs/after.png'], ['/tmp/chart.webp']]);
    expect(thumbnails()[1].querySelector('img')?.getAttribute('src')).toBe(src);
    await act(() => thumbnails()[1].click());
    expect(onOpenFile.mock.calls).toEqual([['docs/after.png']]);
  });

  it('opens a file whose name holds characters a link escapes', async () => {
    stubIntersections();
    const onOpenFile = vi.fn();
    await update({
      state: { ...props.state, items: answer('[shot](</tmp/100%25 %231.png>)') },
      linkedImages: { locate: async (link) => link, read: async () => src },
      onOpenFile,
    });
    expect(thumbnails()[0].title).toBe('/tmp/100% #1.png');
    await act(() => thumbnails()[0].click());
    expect(onOpenFile).toHaveBeenCalledWith('/tmp/100% #1.png');
  });

  it('waits for the answer to finish, and leaves out files that are not there', async () => {
    stubIntersections();
    const locate = vi.fn(async (link: string) => (link === '/tmp/gone.png' ? undefined : link));
    const linkedImages = { locate, read: async () => src };
    const items = answer('/tmp/gone.png and /tmp/shot.png');
    await update({ state: { ...props.state, status: 'working', items }, linkedImages });
    expect(locate).not.toHaveBeenCalled();
    await update({ state: { ...props.state, status: 'ready', items } });
    await vi.waitFor(() =>
      expect(thumbnails().map((link) => link.title)).toEqual(['/tmp/shot.png']),
    );
  });

  it('keeps the thumbnails of a finished answer while the next turn starts', async () => {
    stubIntersections();
    const items = answer('/tmp/shot.png');
    await update({
      state: { ...props.state, items },
      linkedImages: { locate: async (link) => link, read: async () => src },
    });
    const shown = thumbnails()[0];
    expect(shown.title).toBe('/tmp/shot.png');
    // The agent reports work before the new message is in the log.
    await update({ state: { ...props.state, status: 'working', items } });
    expect(thumbnails()).toEqual([shown]);
  });

  it('lets go of an image scrolled far away, and reads it again on return', async () => {
    const { reveal, scrollAway } = stubIntersections();
    const read = vi.fn(async () => src);
    await update({
      state: { ...props.state, items: answer('/tmp/shot.png') },
      linkedImages: { locate: async (link) => link, read },
    });
    await reveal();
    expect(thumbnails()[0].querySelector('img')).not.toBeNull();
    await scrollAway();
    expect(thumbnails()).toHaveLength(1);
    expect(thumbnails()[0].querySelector('img')).toBeNull();
    await reveal();
    expect(thumbnails()[0].querySelector('img')?.getAttribute('src')).toBe(src);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('shows a file once, however the answer writes its path', async () => {
    stubIntersections();
    const locate = async (link: string) => link.replace(/^\/worktree\//, '');
    await update({
      state: { ...props.state, items: answer('`/worktree/docs/a.png` and [a](docs/a.png)') },
      linkedImages: { locate, read: async () => src },
    });
    expect(thumbnails().map((link) => link.title)).toEqual(['docs/a.png']);
  });

  it('shows the first twelve of a long list; the rest stay links in the text', async () => {
    stubIntersections();
    const paths = Array.from({ length: 13 }, (_, index) => `/tmp/${index}.png`);
    await update({
      state: { ...props.state, items: answer(paths.join(' ')) },
      linkedImages: { locate: async (link) => link, read: async () => src },
    });
    expect(thumbnails().map((link) => link.title)).toEqual(paths.slice(0, 12));
    expect(container.querySelectorAll('.chat-markdown a')).toHaveLength(13);
  });

  it('says so when a file is no image the app can show', async () => {
    const { reveal } = stubIntersections();
    await update({
      state: { ...props.state, items: answer('/tmp/broken.png') },
      linkedImages: { locate: async (link) => link, read: async () => src },
    });
    await reveal();
    await act(() => thumbnails()[0].querySelector('img')?.dispatchEvent(new Event('error')));
    expect(thumbnails()[0].textContent).toBe('No preview');
  });

  it('keeps the place of an image that cannot be read, so the log does not jump', async () => {
    const { reveal } = stubIntersections();
    const read = () => Promise.reject(new Error('Image too large to view'));
    await update({
      state: { ...props.state, items: answer('/tmp/huge.png') },
      linkedImages: { locate: async (link) => link, read },
    });
    await reveal();
    expect(thumbnails()[0].textContent).toBe('No preview');
  });

  it('shows none where the host cannot read files, as on the phone', async () => {
    await update({ state: { ...props.state, items: answer('/tmp/shot.png') } });
    expect(container.querySelector('.chat-answer a')?.textContent).toBe('/tmp/shot.png');
    expect(thumbnails()).toEqual([]);
  });
});
