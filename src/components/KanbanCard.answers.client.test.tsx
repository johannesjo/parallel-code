import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { reconcile } from 'solid-js/store';
import { render } from 'solid-js/web';
import { IPC } from '../../electron/ipc/channels';
import { parsePromptMenu } from '../../electron/shared/prompt-menu';
import { invoke } from '../lib/ipc';
import { setStore } from '../store/core';
import type { KanbanCard } from '../lib/kanban';
import type { Task } from '../store/types';
import { KanbanCardView } from './KanbanCard';
import { openPromptPeek } from './PromptPeek';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(), fireAndForget: vi.fn() }));
vi.mock('./PromptPeek', () => ({ openPromptPeek: vi.fn() }));
// As in the task board's answer test: the card only needs "this agent asks".
// The question stays recorded either way; only the task's state says whether it asks now.
let asking = true;
vi.mock('../store/taskStatus', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../store/taskStatus')>()),
  getTaskOpenQuestion: () => ({ agentId: 'agent', since: Date.now() }),
  getTaskAttentionState: () => (asking ? 'needs_input' : 'active'),
}));

const menu = parsePromptMenu(
  [
    '─'.repeat(60),
    ' Bash command',
    '',
    '   npm test',
    '',
    ' Do you want to proceed?',
    ' ❯ 1. Yes',
    '   2. No, and tell Claude what to do differently (esc)',
  ].join('\n'),
);

const task: Task = {
  id: 'one',
  name: 'one',
  projectId: 'project',
  branchName: 'task/one',
  worktreePath: '/tmp/one',
  agentIds: ['agent'],
  shellAgentIds: [],
  notes: '',
  lastPrompt: '',
  gitIsolation: 'worktree',
  baseBranch: 'main',
};

const card: KanbanCard = {
  title: 'Card',
  done: false,
  body: '',
  branches: ['task/one'],
  depends: [],
  issue: '',
  before: '',
};

let container: HTMLDivElement;
let dispose: () => void;

function renderCard(): void {
  const noop = () => undefined;
  dispose = render(
    () => (
      <ul>
        <KanbanCardView
          card={card}
          projectId="project"
          blockedBy={[]}
          draggable={false}
          dropBefore={false}
          dragging={false}
          flash={false}
          dataRef="0:0"
          onSelect={noop}
          onDragStart={noop}
          onDragEnd={noop}
          onDragOver={noop}
          onDrop={noop}
          onEdit={noop}
          onStart={noop}
          onToggleDone={noop}
          onToggleChecklist={noop}
        />
      </ul>
    ),
    container,
  );
}

beforeEach(() => {
  asking = true;
  vi.mocked(invoke).mockImplementation(async (channel) => {
    if (channel === IPC.PeekAgentPrompt) return structuredClone({ menu, tail: [] });
    if (channel === IPC.AnswerAgentPrompt) return true;
    return undefined;
  });
  setStore('tasks', reconcile({ one: { ...task } }));
  setStore('taskOrder', ['one']);
  container = document.createElement('div');
  document.body.append(container);
  renderCard();
});

afterEach(() => {
  dispose();
  container.remove();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const answerButtons = () =>
  [...container.querySelectorAll<HTMLButtonElement>('[data-answer]')].map((b) =>
    b.textContent?.trim(),
  );

it("shows the linked task's question and its choices instead of Answer", async () => {
  await vi.waitFor(() => expect(answerButtons()).toEqual(['1Yes', '2No…']));
  expect(container.querySelector('.task-board-activity.question')?.textContent).toBe(
    'Bash command\nnpm test\nDo you want to proceed?',
  );
  expect(container.textContent).not.toContain('Answer');
});

it('answers with the choice clicked', async () => {
  await vi.waitFor(() => expect(answerButtons()).toHaveLength(2));
  container.querySelector<HTMLButtonElement>('[data-answer="1"]')?.click();
  expect(
    vi.mocked(invoke).mock.calls.find(([channel]) => channel === IPC.AnswerAgentPrompt)?.[1],
  ).toMatchObject({ taskId: 'one', agentId: 'agent', n: 1 });
});

it('opens the peek for a choice that needs a typed answer', async () => {
  await vi.waitFor(() => expect(answerButtons()).toHaveLength(2));
  const no = container.querySelector<HTMLButtonElement>('[data-answer="2"]');
  no?.click();
  expect(openPromptPeek).toHaveBeenCalledWith('one', no, true);
});

it('keeps the plain Answer button while no dialog can be read', async () => {
  vi.mocked(invoke).mockResolvedValue(null);
  dispose();
  renderCard();
  await vi.waitFor(() =>
    expect(vi.mocked(invoke).mock.calls.some(([c]) => c === IPC.PeekAgentPrompt)).toBe(true),
  );
  expect(answerButtons()).toEqual([]);
  expect(container.textContent).toContain('Answer');
});

it('reads nothing while the task is not waiting on you', () => {
  asking = false;
  vi.mocked(invoke).mockClear();
  dispose();
  renderCard();
  expect(vi.mocked(invoke).mock.calls.some(([c]) => c === IPC.PeekAgentPrompt)).toBe(false);
});

it('offers no choice while the dialog is clipped, only Answer for the whole of it', async () => {
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(112);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(96);
  dispose();
  renderCard();
  await vi.waitFor(() =>
    expect(container.querySelector('.task-board-activity.question')).toBeTruthy(),
  );
  expect(answerButtons()).toEqual([]);
  const answer = container.querySelector<HTMLButtonElement>('.task-board-act');
  expect(answer?.textContent).toBe('Answer');
  answer?.click();
  expect(openPromptPeek).toHaveBeenCalledWith('one', answer, false);
});
