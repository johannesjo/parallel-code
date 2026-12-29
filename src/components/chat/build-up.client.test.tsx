import { render } from 'solid-js/web';
import { createSignal } from 'solid-js';
import { createStore, reconcile } from 'solid-js/store';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AgentChatState, ChatItem } from '../../../electron/shared/agent-chat-types';
import { ChatView, type ChatProps } from './ChatView';

let container: HTMLDivElement;
let dispose: (() => void) | undefined;
let setState: (items: ChatItem[]) => void;
let setQuiet: (quiet: boolean) => void;
/** Reports whether the chat can be seen, and whether that includes the top of its log,
 *  as the browser does when that changes. */
let onScreen: (visible: boolean, topShows?: boolean) => void;
/** Work waiting for the window to be idle. */
let waiting: Map<number, () => void>;

function idle() {
  const ready = [...waiting.values()];
  waiting.clear();
  for (const run of ready) run();
}
function idleUntilDone() {
  for (let i = 0; waiting.size && i < 1000; i++) idle();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['performance'] });
  type Report = { target: Element; isIntersecting: boolean };
  const reports = new Set<(isIntersecting: (target: Element) => boolean) => void>();
  onScreen = (visible, topShows = visible) =>
    [...reports].forEach((report) =>
      report((target) => (target.matches('.chat-transcript') ? visible : topShows)),
    );
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      private targets: Element[] = [];
      private report: (isIntersecting: (target: Element) => boolean) => void;
      constructor(callback: (changes: Report[]) => void) {
        this.report = (isIntersecting) =>
          callback(
            this.targets.map((target) => ({ target, isIntersecting: isIntersecting(target) })),
          );
      }
      observe(target: Element) {
        this.targets.push(target);
        reports.add(this.report);
      }
      disconnect() {
        reports.delete(this.report);
      }
    },
  );
  waiting = new Map();
  let id = 0;
  vi.stubGlobal('requestIdleCallback', (run: () => void) => {
    waiting.set(++id, run);
    return id;
  });
  vi.stubGlobal('cancelIdleCallback', (handle: number) => waiting.delete(handle));
  container = document.createElement('div');
  document.body.append(container);
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const answers = (count: number): ChatItem[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `a${i}`,
    kind: 'assistant',
    text: `Answer ${i}`,
  }));
const call = (i: number): ChatItem => ({
  id: `c${i}`,
  kind: 'tool',
  text: `output ${i}`,
  activity: { type: 'command', label: 'npm test', status: 'completed' },
});

function open(items: ChatItem[]) {
  const [state, set] = createStore<AgentChatState>({
    status: 'ready',
    threadId: 'thread',
    items,
    requests: [],
  });
  setState = (next) => set('items', reconcile(next, { key: 'id' }));
  const [quiet, updateQuiet] = createSignal(false);
  setQuiet = updateQuiet;
  const props: ChatProps = {
    agentName: 'Claude',
    state,
    draft: '',
    disabled: false,
    active: true,
    memoryScope: {},
    onDraft: () => {},
    onSend: async () => {},
    onStop: async () => {},
    onRespond: async () => {},
    onActions: () => {},
    onSelectModel: async () => {},
    onReloadModels: async () => {},
  };
  dispose = render(() => <ChatView {...props} quiet={quiet()} />, container);
}
/** The reader scrolls 500px up from the end of a log that is 2000px high. */
function scrollUp() {
  const log = container.querySelector<HTMLElement>('.chat-scroll');
  if (!log) throw new Error('Missing chat log');
  Object.defineProperty(log, 'scrollHeight', { value: 2000 });
  Object.defineProperty(log, 'clientHeight', { value: 300 });
  log.scrollTop = 1200;
  log.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }));
  log.dispatchEvent(new Event('scroll'));
  vi.advanceTimersByTime(1000);
}
/** The ids of the entries in the page, in order. */
const built = () =>
  Array.from(
    container.querySelectorAll<HTMLElement>('.chat-transcript > [data-chat-id]'),
    (entry) => entry.dataset.chatId,
  );
const ids = (items: ChatItem[]) => items.map((item) => item.id);

it('builds nothing for a chat that was never on screen, and keeps what it built', () => {
  open(answers(3));
  expect(built()).toEqual([]);
  // The prompt box and the rest of the chat are there; no invitation to a first message shows.
  expect(container.querySelector('textarea')).not.toBeNull();
  expect(container.querySelector('.chat-empty')).toBeNull();
  onScreen(false);
  setState(answers(4));
  expect(built()).toEqual([]);

  onScreen(true);
  expect(built()).toEqual(['a0', 'a1', 'a2', 'a3']);
  const first = container.querySelector('[data-chat-id="a0"]');
  onScreen(false);
  setState(answers(5));
  expect(built()).toEqual(['a0', 'a1', 'a2', 'a3', 'a4']);
  expect(container.querySelector('[data-chat-id="a0"]')).toBe(first);
});

it('does not inspect old tool calls in a ready chat before the reader reaches them', () => {
  const activity = vi.fn(() => call(0).activity);
  const kind = vi.fn(() => 'tool' as const);
  const first: ChatItem = {
    ...call(0),
    get kind() {
      return kind();
    },
    get activity() {
      return activity();
    },
  };
  open([first, ...answers(100)]);
  onScreen(true, false);
  expect(kind).not.toHaveBeenCalled();
  expect(activity).not.toHaveBeenCalled();
  onScreen(true);
  idleUntilDone();
  expect(activity).toHaveBeenCalled();
  expect(container.querySelector('[data-chat-id="c0"]')).not.toBeNull();
});

it('shows the newest entries of a long chat, and earlier ones until they fill the window', () => {
  const items = answers(200);
  open(items);
  onScreen(true);
  const atOnce = built();
  expect(atOnce.at(-1)).toBe('a199');
  expect(atOnce.length).toBeLessThan(100);
  expect(atOnce).toEqual(ids(items).slice(-atOnce.length));

  // There is still room above them.
  const newest = container.querySelector('[data-chat-id="a199"]');
  idle();
  const filled = built();
  expect(filled.length).toBeGreaterThan(atOnce.length);
  expect(filled).toEqual(ids(items).slice(-filled.length));
  expect(container.querySelector('[data-chat-id="a199"]')).toBe(newest);

  onScreen(true, false);
  idleUntilDone();
  expect(built()).toEqual(filled);
});

it('adds the earlier entries once the reader scrolls up', () => {
  open(answers(200));
  onScreen(true, false);
  expect(waiting.size).toBe(0);
  scrollUp();
  idle();
  const some = built();
  expect(some.length).toBeLessThan(200);
  // Another task covers the chat for a while.
  onScreen(false);
  idleUntilDone();
  expect(built()).toEqual(some);
  onScreen(true, false);
  // The agent goes on meanwhile.
  setState(answers(201));
  expect(built().at(-1)).toBe('a200');
  idleUntilDone();
  expect(built()).toEqual(ids(answers(201)));
});

it('adds the earlier entries in a browser without idle callbacks, such as Safari', () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  vi.stubGlobal('requestIdleCallback', undefined);
  open(answers(200));
  onScreen(true, false);
  scrollUp();
  vi.advanceTimersByTime(5000);
  expect(built()).toEqual(ids(answers(200)));
});

it('shows the newest entries first when a long history arrives in an open chat', () => {
  open([]);
  onScreen(true);
  expect(container.querySelector('.chat-empty')).not.toBeNull();
  setState(answers(200));
  expect(built().at(-1)).toBe('a199');
  expect(built().length).toBeLessThan(100);
});

it('shows a run of calls that began long before the newest entries', () => {
  open([...answers(100), ...Array.from({ length: 150 }, (_, i) => call(i))]);
  onScreen(true);
  expect(container.querySelectorAll('.chat-activity-group')).toHaveLength(1);
  expect(container.querySelector('[data-chat-id="c0"]')).not.toBeNull();
  idleUntilDone();
  expect(container.querySelectorAll('.chat-activity-group')).toHaveLength(1);
  expect(built().slice(0, 100)).toEqual(ids(answers(100)));
});

it('keeps what it built when a long run is split up, and adds what is before it next', () => {
  const narration: ChatItem = { id: 'n', kind: 'assistant', text: 'Let me check.' };
  const calls = Array.from({ length: 200 }, (_, i) => call(i));
  const end: ChatItem = { id: 'end', kind: 'assistant', text: 'Done.' };
  open([...answers(100), ...calls.slice(0, 100), narration, ...calls.slice(100), end]);
  setQuiet(true);
  onScreen(true);
  expect(built()).not.toContain('a99');
  expect(container.querySelector('[data-chat-id="c0"]')).not.toBeNull();

  // The reader turns the tool calls on, which shows the narration between them.
  setQuiet(false);
  expect(built()).toContain('n');
  expect(container.querySelector('[data-chat-id="c0"]')).not.toBeNull();
  idle();
  expect(built()).toContain('a99');
});

/** Finds the first entry with `text` in the search and goes to it. */
function searchFor(text: string) {
  const field = () =>
    container.querySelector<HTMLInputElement>('input[aria-label="Search conversation"]');
  const buttons = Array.from(container.querySelectorAll('button'));
  if (!field()) buttons.find((button) => button.textContent === 'Search conversation')?.click();
  const input = field();
  if (!input) throw new Error('Missing search field');
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  container.querySelector<HTMLButtonElement>('.chat-search-results button')?.click();
}

it('jumps to a search match that is not built yet', () => {
  const scrolledTo: Element[] = [];
  vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(function (
    this: HTMLElement,
  ) {
    scrolledTo.push(this);
  });
  open([call(0), ...answers(200)]);
  onScreen(true, false);
  expect(container.querySelector('[data-chat-id="c0"]')).toBeNull();

  searchFor('output 0');
  const match = container.querySelector('[data-chat-id="c0"]');
  expect(match).not.toBeNull();
  expect(scrolledTo).toEqual([match]);
  expect(container.querySelector<HTMLDetailsElement>('.chat-tool')?.open).toBe(true);
});

/** What the log shows from top to bottom, with 'gap' where entries are still missing. */
const shown = () =>
  Array.from(container.querySelectorAll<HTMLElement>('.chat-transcript > *'), (entry) =>
    entry.matches('.chat-gap') ? 'gap' : entry.dataset.chatId,
  );

it('has the start of a long chat there for the Home key, then what is between', () => {
  open(answers(600));
  onScreen(true, false);
  const log = container.querySelector('.chat-scroll');
  log?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
  expect(built()).not.toContain('a0');
  log?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
  expect(built().slice(0, 3)).toEqual(['a0', 'a1', 'a2']);
  expect(built().at(-1)).toBe('a599');
  // All of them at once would hold up the key for a second or more.
  expect(built().length).toBeLessThan(100);
  expect(shown().filter((entry) => entry === 'gap')).toHaveLength(1);

  scrollUp();
  onScreen(true);
  idleUntilDone();
  expect(shown()).toEqual(ids(answers(600)));
});

it('has the start there for the keys that go to it on a Mac', () => {
  open(answers(600));
  onScreen(true, false);
  const log = container.querySelector('.chat-scroll');
  const up = { key: 'ArrowUp', metaKey: true, bubbles: true };
  log?.dispatchEvent(new KeyboardEvent('keydown', up));
  expect(built()).toContain('a0');
});

it('has what is around a search match there, and closes the gap from both sides', () => {
  open(answers(600));
  onScreen(true, false);
  searchFor('Answer 300');
  expect(built()).toEqual(expect.arrayContaining(['a299', 'a300', 'a301', 'a599']));
  expect(built().length).toBeLessThan(100);
  const before = shown();
  const gap = before.indexOf('gap');

  scrollUp();
  idle();
  const after = shown();
  expect(after.slice(0, gap)).toEqual(before.slice(0, gap));
  expect(after.indexOf('gap')).toBeGreaterThan(gap);
  expect(after.length - after.indexOf('gap')).toBeGreaterThan(before.length - gap);
  idleUntilDone();
  expect(shown()).toEqual(ids(answers(600)));
});

it('closes the gap after a jump even if the newest message is in view again', () => {
  open(answers(600));
  onScreen(true, false);
  searchFor('Answer 300');
  expect(container.querySelector('.chat-jump')).toBeNull();
  expect(shown()).toContain('gap');
  idleUntilDone();
  expect(shown()).not.toContain('gap');
  // Nobody went back further than that.
  expect(built()).not.toContain('a200');
});

it('keeps what an earlier jump built', () => {
  open(answers(600));
  onScreen(true, false);
  searchFor('Answer 100');
  const first = container.querySelector('[data-chat-id="a100"]');
  searchFor('Answer 400');
  expect(built()).toEqual(expect.arrayContaining(['a100', 'a400', 'a599']));
  expect(container.querySelector('[data-chat-id="a100"]')).toBe(first);
  expect(shown().filter((entry) => entry === 'gap')).toHaveLength(2);
});

it('stops adding entries once the chat is closed', () => {
  open(answers(200));
  onScreen(true);
  scrollUp();
  expect(waiting.size).toBe(1);
  dispose?.();
  dispose = undefined;
  expect(waiting.size).toBe(0);
});
