import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { reconcile } from 'solid-js/store';
import { render } from 'solid-js/web';
import { IPC } from '../../electron/ipc/channels';
import { parsePromptMenu } from '../../electron/shared/prompt-menu';
import { invoke } from '../lib/ipc';
import { setStore, store } from '../store/core';
import type { Task } from '../store/types';
import { openPromptPeek } from './PromptPeek';
import { TaskBoardCard } from './TaskBoardCard';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(), fireAndForget: vi.fn() }));
vi.mock('./PromptPeek', () => ({ openPromptPeek: vi.fn() }));
// The agent's question state comes from terminal output and hooks, too far
// removed from the card to drive; the card only needs "this agent asks".
vi.mock('../store/taskStatus', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../store/taskStatus')>()),
  getTaskOpenQuestion: () => ({ agentId: 'agent', since: Date.now() }),
  getTaskAttentionState: () => 'needs_input',
}));

const SCREEN = [
  '─'.repeat(40),
  ' Bash command',
  '',
  '   npm test',
  '',
  ' Do you want to proceed?',
  ' ❯ 1. Yes',
  "   2. Yes, and don't ask again for npm test commands",
  '   3. No, and tell Claude what to do differently (esc)',
].join('\n');
const menu = parsePromptMenu(SCREEN);

const task: Task = {
  id: 'one',
  name: 'one',
  projectId: 'project',
  branchName: 'feature/one',
  worktreePath: '/tmp/one',
  agentIds: ['agent'],
  shellAgentIds: [],
  notes: '',
  lastPrompt: '',
  gitIsolation: 'worktree',
  baseBranch: 'main',
};

let container: HTMLDivElement;
let dispose: () => void;

beforeEach(() => {
  vi.mocked(invoke).mockImplementation(async (channel) => {
    // A fresh copy per read, as IPC delivers it.
    if (channel === IPC.PeekAgentPrompt) return structuredClone({ menu, tail: [] });
    if (channel === IPC.AnswerAgentPrompt) return true;
    return undefined;
  });
  setStore('tasks', reconcile({ one: { ...task } }));
  setStore('taskOrder', ['one']);
  container = document.createElement('div');
  document.body.append(container);
  dispose = render(() => <TaskBoardCard task={store.tasks.one} lane="needs" />, container);
});

afterEach(() => {
  dispose();
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const answerButtons = () =>
  [...container.querySelectorAll<HTMLButtonElement>('[data-answer]')].map((b) =>
    b.textContent?.trim(),
  );
const answerCalls = () =>
  vi.mocked(invoke).mock.calls.filter(([channel]) => channel === IPC.AnswerAgentPrompt);

it("shows the agent's question and its choices instead of the branch and Answer", async () => {
  await vi.waitFor(() =>
    expect(answerButtons()).toEqual([
      '1Yes',
      "2Yes, and don't ask again for npm test commands",
      '3No…',
    ]),
  );
  // Line by line, not run together; blank dialog rows add nothing on a card.
  const line = container.querySelector('.task-board-activity');
  expect(line?.textContent).toBe('Bash command\nnpm test\nDo you want to proceed?');
  expect(line?.classList.contains('question')).toBe(true);
  expect(container.textContent).not.toContain('Answer');
});

it('shows its plain Answer when the start of the dialog is out of view', async () => {
  vi.mocked(invoke).mockImplementation(async (channel) =>
    channel === IPC.PeekAgentPrompt ? { menu: { ...menu, cut: true }, tail: [] } : undefined,
  );
  dispose();
  dispose = render(() => <TaskBoardCard task={store.tasks.one} lane="needs" />, container);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(answerButtons()).toEqual([]);
  expect(container.textContent).toContain('Answer');
});

it('answers with the choice clicked, naming the dialog it was read from', async () => {
  await vi.waitFor(() => expect(answerButtons()).toHaveLength(3));
  container.querySelector<HTMLButtonElement>('[data-answer="2"]')?.click();
  expect(answerCalls()).toEqual([
    [
      IPC.AnswerAgentPrompt,
      {
        taskId: 'one',
        agentId: 'agent',
        n: 2,
        body: ['Bash command', '', 'npm test', '', 'Do you want to proceed?'],
        labels: [
          'Yes',
          "Yes, and don't ask again for npm test commands",
          'No, and tell Claude what to do differently',
        ],
        details: ['', '', ''],
      },
    ],
  ]);
});

it('answers with a number key pressed on the focused card', async () => {
  await vi.waitFor(() => expect(answerButtons()).toHaveLength(3));
  const title = container.querySelector<HTMLButtonElement>('.task-board-title');
  title?.focus();
  title?.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true }));
  expect(answerCalls()[0]?.[1]).toMatchObject({ n: 1 });
});

it('answers once when the key is held or the button double-clicked', async () => {
  vi.mocked(invoke).mockImplementation(async (channel) => {
    if (channel === IPC.PeekAgentPrompt) return { menu, tail: [] };
    // The agent takes a moment to redraw; until then the dialog still matches.
    return new Promise((resolve) => setTimeout(() => resolve(true), 50));
  });
  await vi.waitFor(() => expect(answerButtons()).toHaveLength(3));
  const title = container.querySelector<HTMLButtonElement>('.task-board-title');
  title?.focus();
  title?.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true }));
  title?.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true, repeat: true }));
  container.querySelector<HTMLButtonElement>('[data-answer="1"]')?.click();
  await new Promise((resolve) => setTimeout(resolve, 80));
  container.querySelector<HTMLButtonElement>('[data-answer="2"]')?.click();
  expect(answerCalls().map(([, args]) => args?.n)).toEqual([1]);
});

it('answers once while the same dialog stays on screen', async () => {
  await vi.waitFor(() => expect(answerButtons()).toHaveLength(3));
  container.querySelector<HTMLButtonElement>('[data-answer="1"]')?.click();
  // A slow agent: the next read still shows the dialog just answered.
  await new Promise((resolve) => setTimeout(resolve, 1200));
  container.querySelector<HTMLButtonElement>('[data-answer="1"]')?.click();
  expect(answerCalls()).toHaveLength(1);
});

it('opens the peek for a choice that needs a typed answer, typing nothing', async () => {
  await vi.waitFor(() => expect(answerButtons()).toHaveLength(3));
  const no = container.querySelector<HTMLButtonElement>('[data-answer="3"]');
  no?.click();
  expect(openPromptPeek).toHaveBeenCalledWith('one', no, true);
  expect(answerCalls()).toEqual([]);
});

it('keeps the plain Answer button while no dialog can be read', async () => {
  vi.mocked(invoke).mockResolvedValue(null);
  dispose();
  dispose = render(() => <TaskBoardCard task={store.tasks.one} lane="needs" />, container);
  await vi.waitFor(() =>
    expect(vi.mocked(invoke).mock.calls.some(([c]) => c === IPC.PeekAgentPrompt)).toBe(true),
  );
  expect(answerButtons()).toEqual([]);
  expect(container.querySelector('.task-board-act')?.textContent).toBe('Answer');
});

/** happy-dom lays nothing out: the card's text area is 96px tall, its text `height`. */
function layOut(size: { height: number; width: number }): void {
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(() => size.height);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => 96);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => size.width);
}

function renderAgain(): void {
  dispose();
  dispose = render(() => <TaskBoardCard task={store.tasks.one} lane="needs" />, container);
}

const questionShown = () =>
  vi.waitFor(() => expect(container.querySelector('.task-board-activity.question')).toBeTruthy());

it('offers no choice and takes no number key while the dialog is clipped', async () => {
  layOut({ height: 112, width: 200 });
  renderAgain();
  await questionShown();
  expect(answerButtons()).toEqual([]);
  const title = container.querySelector<HTMLButtonElement>('.task-board-title');
  title?.focus();
  title?.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true }));
  expect(answerCalls()).toEqual([]);
  // Answer opens the whole dialog, on its choices rather than the reply box.
  const answer = container.querySelector<HTMLButtonElement>('.task-board-act');
  expect(answer?.textContent).toBe('Answer');
  answer?.click();
  expect(openPromptPeek).toHaveBeenCalledWith('one', answer, false);
});

it('offers the choices of a dialog that just fits', async () => {
  layOut({ height: 96, width: 200 });
  renderAgain();
  await vi.waitFor(() => expect(answerButtons()).toHaveLength(3));
});

it('withdraws the choices when a longer dialog replaces a short one', async () => {
  const size = { height: 48, width: 200 };
  layOut(size);
  renderAgain();
  await vi.waitFor(() => expect(answerButtons()).toHaveLength(3));
  size.height = 112;
  const longer = parsePromptMenu(SCREEN.replace('npm test', 'npm test && ./deploy.sh'));
  vi.mocked(invoke).mockImplementation(async (channel) =>
    channel === IPC.PeekAgentPrompt ? structuredClone({ menu: longer, tail: [] }) : undefined,
  );
  await vi.waitFor(() => expect(container.textContent).toContain('deploy.sh'), 3000);
  expect(answerButtons()).toEqual([]);
});

it('follows the card width, without flipping back for a scrollbar', async () => {
  let resized = () => {};
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resized = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  const size = { height: 96, width: 200 };
  layOut(size);
  renderAgain();
  await vi.waitFor(() => expect(answerButtons()).toHaveLength(3));
  Object.assign(size, { height: 112, width: 190 });
  resized();
  expect(answerButtons()).toEqual([]);
  // Fewer buttons can drop the board's scrollbar, which widens the card a little.
  Object.assign(size, { height: 96, width: 200 });
  resized();
  expect(answerButtons()).toEqual([]);
  size.width = 260;
  resized();
  expect(answerButtons()).toHaveLength(3);
});

it('shows all of a long choice on the card, wrapped rather than cut', async () => {
  const sheet = document.createElement('style');
  // Only the rules for answers: happy-dom cannot resolve the variables of the whole sheet.
  sheet.textContent = ['task-board.css', 'prompt-peek.css']
    .flatMap((file) => {
      const css = readFileSync(resolve(__dirname, file), 'utf8').replace(/\/\*[^]*?\*\//g, '');
      return css.match(/[^{}]*answer[^{}]*\{[^{}]*\}/g) ?? [];
    })
    .join('\n');
  document.head.append(sheet);
  try {
    // The agent's terminal wrapped it, which leaves its end on a row of its own.
    const wrapped = parsePromptMenu(
      SCREEN.replace('npm test commands', 'npm test commands in\n      /home/me/projects/shop'),
    );
    vi.mocked(invoke).mockImplementation(async (channel) =>
      channel === IPC.PeekAgentPrompt ? structuredClone({ menu: wrapped, tail: [] }) : undefined,
    );
    renderAgain();
    await vi.waitFor(() => expect(answerButtons()).toHaveLength(3));
    expect(answerButtons()[1]).toBe(
      "2Yes, and don't ask again for npm test commands in /home/me/projects/shop",
    );
    const button = container.querySelector<HTMLElement>('[data-answer="2"]');
    const label = button?.querySelector<HTMLElement>('.answer-text');
    if (!button || !label) throw new Error('no label');
    expect(getComputedStyle(button).height).toBe('auto');
    expect(getComputedStyle(label).overflowWrap).toBe('anywhere');
    expect(getComputedStyle(label).whiteSpace).not.toBe('nowrap');
    expect(getComputedStyle(label).textOverflow).not.toBe('ellipsis');
  } finally {
    sheet.remove();
  }
});

it('shows the description of an ordinary option, not only its label', async () => {
  const question = parsePromptMenu(
    [
      '─'.repeat(40),
      ' Which cache?',
      ' ❯ 1. Redis',
      '      Shared between servers',
      '   2. Memory',
      '      Lost on restart',
      '   3. Type something',
      '      Describe another cache',
      '   4. None',
    ].join('\n'),
  );
  vi.mocked(invoke).mockImplementation(async (channel) =>
    channel === IPC.PeekAgentPrompt ? structuredClone({ menu: question, tail: [] }) : undefined,
  );
  renderAgain();
  await vi.waitFor(() =>
    expect(answerButtons()).toEqual([
      '1Redis Shared between servers',
      '2Memory Lost on restart',
      '3Reply…',
      '4None',
    ]),
  );
  const details = [...container.querySelectorAll('[data-answer] .answer-detail')];
  expect(details.map((el) => el.textContent?.trim())).toEqual([
    'Shared between servers',
    'Lost on restart',
  ]);
});

it('shows the wrapped rest of a permission, however it is worded', async () => {
  const wrapped = parsePromptMenu(
    [
      '─'.repeat(40),
      ' Go on?',
      ' ❯ 1. Run it and remember this for',
      '      /home/me/projects',
      '   2. Exit',
    ].join('\n'),
  );
  vi.mocked(invoke).mockImplementation(async (channel) =>
    channel === IPC.PeekAgentPrompt ? structuredClone({ menu: wrapped, tail: [] }) : undefined,
  );
  renderAgain();
  await vi.waitFor(() =>
    expect(answerButtons()).toEqual(['1Run it and remember this for /home/me/projects', '2Exit']),
  );
});
