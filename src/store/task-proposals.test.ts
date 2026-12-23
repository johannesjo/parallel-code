import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockCreateTask, mockReport, mockNotify, mockHasCard, mockLinkCard, chat } = vi.hoisted(
  () => ({
    mockCreateTask: vi.fn(),
    mockReport: vi.fn(),
    mockNotify: vi.fn(),
    mockHasCard: vi.fn(),
    mockLinkCard: vi.fn(),
    chat: { onScreen: true, open: vi.fn(), confirmTasks: undefined as boolean | undefined },
  }),
);
vi.mock('./tasks', () => ({ createTask: mockCreateTask }));
vi.mock('./navigation', () => ({ toggleNewTaskPanel: vi.fn() }));
vi.mock('./task-git-defaults', () => ({
  newTaskGitDefaults: vi.fn(async () => ({
    gitIsolation: 'worktree',
    baseBranch: 'main',
    symlinkDirs: [],
  })),
}));
vi.mock('./github-issue-link', () => ({ linkTaskToIssueReference: vi.fn() }));
vi.mock('./kanban', () => ({ hasKanbanCard: mockHasCard, linkNewTaskToKanbanCard: mockLinkCard }));
vi.mock('./project-chat-reports', () => ({ reportToProjectChat: mockReport }));
vi.mock('./notification', () => ({ showNotification: mockNotify }));
vi.mock('./project-chat', () => ({
  projectChatOnScreen: () => chat.onScreen,
  projectChatSettings: () => ({ confirmTasks: chat.confirmTasks }),
  openProjectChatAction: (projectId: string) => ({
    label: 'Open Project chat',
    run: () => chat.open(projectId),
  }),
}));

import { store, setStore } from './core';
import type { CreateTaskOptions } from './tasks';
import type { Agent, Project, Task } from './types';
import {
  answerTaskProposalRequest,
  createForProjectChat,
  createTaskForAgent,
  dismissTaskProposal,
  markSuggestionStarted,
  proposalCreatorFor,
  startAllTaskProposals,
  startTaskProposal,
  taskProposals,
} from './task-proposals';
import {
  editTaskSuggestion,
  holdTaskSuggestion,
  isTaskSuggestionInHand,
  pickSuggestionModel,
} from './task-suggestions';
import { nextQueuedTask, queuedTasks, setQueueFailure } from './task-queue';
import {
  parseWaitingTaskProposals,
  restoreTaskSuggestions,
  TASK_SUGGESTION_LIMITS,
} from '../../electron/shared/task-suggestion';
import type { TaskProposalResult } from '../../electron/shared/delegation-types';
import { projectSetupText } from '../lib/project-setup';
import { taskReportsText } from '../lib/project-chat-outbox';

const CHAT = 'kanban-agent-p1';
/** What Project chat reads when a task it follows finished a turn: not the user's message. */
const REPORT = taskReportsText([
  { key: 'task:a', taskId: 'a', name: 'A', lane: 'In progress', event: 'turn-done', at: 'x' },
]);

/** `createTask` where all goes well: it adds the task and says so. */
const creates =
  (id: string) =>
  async ({ onAdded }: Partial<CreateTaskOptions>) => {
    onAdded?.(id);
    return id;
  };

/** Takes a task out of the store, as closing it does. */
function closed(taskId: string): void {
  setStore('tasks', taskId, undefined as unknown as Task);
}

async function propose(
  requestId: string,
  name = 'Fix auth',
  prompt = 'Fix the login flow.',
  card?: string,
): Promise<TaskProposalResult> {
  return (await answerTaskProposalRequest({
    action: 'propose',
    creatorTaskId: CHAT,
    requestId,
    name,
    prompt,
    ...(card !== undefined && { card }),
  })) as TaskProposalResult;
}

beforeEach(() => {
  vi.clearAllMocks();
  chat.onScreen = true;
  chat.confirmTasks = undefined;
  mockCreateTask.mockImplementation(creates('t2'));
  mockHasCard.mockResolvedValue(true);
  mockLinkCard.mockResolvedValue(undefined);
  setStore('showNewTaskPanel', false);
  setStore('newTaskPrefillPrompt', null);
  setStore('maxIndependentTasksPerCreator', 12);
  setStore('projects', [{ id: 'p1', path: '/repo' } as Project]);
  setStore('agents', {
    'agent-chat': {
      def: { id: 'claude', name: 'Claude Code', command: 'claude', args: [], resume_args: [] },
    } as unknown as Agent,
  });
  // Tasks a test before this one created: the store would merge the new list into them.
  for (const id of Object.keys(store.tasks)) closed(id);
  setStore('tasks', {
    [CHAT]: {
      id: CHAT,
      projectId: 'p1',
      agentIds: ['agent-chat'],
      dockerMode: false,
      lastPrompt: '',
    } as unknown as Task,
  });
});

describe('proposing', () => {
  it('leaves a card on Project chat’s task, and a repeat finds the same card', async () => {
    const first = await propose('r1');
    expect(first).toEqual({ status: 'awaiting_approval', proposalId: expect.any(String) });
    expect(taskProposals(CHAT)).toMatchObject([
      {
        id: first.proposalId,
        title: 'Fix auth',
        tldr: 'Fix the login flow.',
        prompt: 'Fix the login flow.',
        requestId: 'r1',
      },
    ]);
    await expect(propose('r1')).resolves.toEqual(first);
    // A retry under a new request id, of the same task.
    await expect(propose('r2')).resolves.toEqual(first);
    expect(taskProposals(CHAT)).toHaveLength(1);
    await expect(
      answerTaskProposalRequest({ action: 'list', creatorTaskId: CHAT }),
    ).resolves.toEqual([
      { proposalId: first.proposalId, name: 'Fix auth', state: 'awaiting_approval' },
    ]);
    // The same name with another prompt is another task.
    const other = await propose('r3', 'Fix auth', 'Fix the logout flow.');
    expect(taskProposals(CHAT).map((p) => p.id)).toEqual([first.proposalId, other.proposalId]);
  });

  it('answers a repeat after the user answered with their answer', async () => {
    const { proposalId } = await propose('r1');
    await startTaskProposal(CHAT, proposalId);
    await expect(propose('r1')).resolves.toEqual({ status: 'started', proposalId, taskId: 't2' });
    const other = await propose('r3', 'Other task');
    dismissTaskProposal(CHAT, other.proposalId);
    await expect(propose('r3', 'Other task')).resolves.toEqual({
      status: 'dismissed',
      proposalId: other.proposalId,
    });
    await expect(
      answerTaskProposalRequest({ action: 'list', creatorTaskId: CHAT }),
    ).resolves.toEqual([]);
  });

  it('does not propose a task again when the user answered while its retry was looked up', async () => {
    let finishRetry: (found: boolean) => void = () => undefined;
    const slowLookup = new Promise<boolean>((resolve) => (finishRetry = resolve));
    mockHasCard.mockResolvedValueOnce(true).mockReturnValueOnce(slowLookup);
    const first = propose('r1', 'Fix auth', 'Fix the login flow.', 'Auth');
    const retry = propose('r1', 'Fix auth', 'Fix the login flow.', 'Auth');
    const { proposalId } = await first;
    dismissTaskProposal(CHAT, proposalId);
    finishRetry(true);
    await expect(retry).resolves.toEqual({ status: 'dismissed', proposalId });
    expect(taskProposals(CHAT)).toEqual([]);
  });

  it('says so when Project chat is off screen, where the card would wait unseen', async () => {
    await propose('r1');
    expect(mockNotify).not.toHaveBeenCalled();
    chat.onScreen = false;
    await propose('r2', 'Docs');
    expect(mockNotify).toHaveBeenLastCalledWith('Project chat proposes 2 tasks', {
      action: { label: 'Open Project chat', run: expect.any(Function) },
    });
    mockNotify.mock.lastCall?.[1].action.run();
    expect(chat.open).toHaveBeenCalledWith('p1');
    // A repeat is not news.
    await propose('r2', 'Docs');
    expect(mockNotify).toHaveBeenCalledTimes(1);
  });

  it('limits the cards waiting, and refuses for anything but Project chat', async () => {
    for (let i = 0; i < TASK_SUGGESTION_LIMITS.pending; i++) await propose(`r${i}`, `Task ${i}`);
    await expect(propose('one-more', 'One more')).rejects.toThrow('proposals already wait');
    setStore('tasks', 'plain', { id: 'plain', projectId: 'p1', agentIds: [] } as unknown as Task);
    await expect(
      answerTaskProposalRequest({
        action: 'propose',
        creatorTaskId: 'plain',
        requestId: 'r1',
        name: 'Fix',
        prompt: 'Do it',
      }),
    ).rejects.toThrow('Project chat not found');
  });

  it('proposes a task from a plan card only when the board has that card', async () => {
    mockHasCard.mockResolvedValueOnce(false);
    await expect(propose('r1', 'Fix auth', 'Fix it.', 'Login flow')).rejects.toThrow(
      'No card titled “Login flow” on KANBAN.md',
    );
    expect(mockHasCard).toHaveBeenCalledWith('p1', 'Login flow');
    expect(taskProposals(CHAT)).toEqual([]);
    // Named again once the card exists, under the same request id.
    const { proposalId } = await propose('r1', 'Fix auth', 'Fix it.', 'Login flow');
    expect(taskProposals(CHAT)).toMatchObject([{ id: proposalId, card: 'Login flow' }]);
    // The same task for another card is another proposal.
    const other = await propose('r2', 'Fix auth', 'Fix it.', 'Signup flow');
    expect(other.proposalId).not.toBe(proposalId);
  });
});

describe('proposing a task in another project', () => {
  const across = (requestId: string, projectId = 'p2') =>
    answerTaskProposalRequest({
      action: 'propose',
      creatorTaskId: CHAT,
      requestId,
      name: 'Fix auth',
      prompt: 'Fix the login flow.',
      projectId,
    }) as Promise<TaskProposalResult>;

  beforeEach(() => {
    setStore('projects', [
      { id: 'p1', path: '/repo' } as Project,
      { id: 'p2', name: 'Other App', path: '/other' } as Project,
      { id: 'p3', name: 'Notes', path: '/notes', isGitRepo: false } as Project,
    ]);
  });

  it('keeps the project on its card, apart from the same task for Project chat’s own', async () => {
    const own = await propose('r1');
    const other = await across('r2');
    expect(other.proposalId).not.toBe(own.proposalId);
    expect(taskProposals(CHAT)).toMatchObject([
      { id: own.proposalId },
      { id: other.proposalId, projectId: 'p2' },
    ]);
    expect(taskProposals(CHAT)[0]).not.toHaveProperty('projectId');
    await expect(across('r3')).resolves.toEqual(other);
    // So Project chat can tell which project each waiting card starts in.
    await expect(
      answerTaskProposalRequest({ action: 'list', creatorTaskId: CHAT }),
    ).resolves.toEqual([
      { proposalId: own.proposalId, name: 'Fix auth', state: 'awaiting_approval' },
      {
        proposalId: other.proposalId,
        name: 'Fix auth',
        state: 'awaiting_approval',
        project: 'Other App',
      },
    ]);
  });

  it('names the project when it says so off screen', async () => {
    chat.onScreen = false;
    await across('r1');
    expect(mockNotify).toHaveBeenCalledWith(
      'Project chat proposes “Fix auth” in project “Other App”',
      expect.anything(),
    );
  });

  it('keeps the card and starts nothing when its project was removed meanwhile', async () => {
    const { proposalId } = await across('r1');
    setStore('projects', (list) => list.filter((p) => p.id !== 'p2'));
    await expect(startTaskProposal(CHAT, proposalId)).rejects.toThrow('Project not found');
    expect(mockCreateTask).not.toHaveBeenCalled();
    expect(taskProposals(CHAT)).toMatchObject([{ id: proposalId, projectId: 'p2' }]);
  });

  it('refuses a project that cannot take a task with its own worktree', async () => {
    await expect(across('r1', 'p3')).rejects.toThrow('own Git worktree');
    await expect(across('r2', 'gone')).rejects.toThrow('Project not found');
    expect(taskProposals(CHAT)).toEqual([]);
  });

  it('starts the task in that project, and an edit there keeps Project chat as creator', async () => {
    const { proposalId } = await across('r1');
    const source = { taskId: CHAT, suggestionId: proposalId };
    expect(proposalCreatorFor(source, 'p2')).toBe(CHAT);
    expect(proposalCreatorFor(source, 'p1')).toBeUndefined();
    expect(editTaskSuggestion(CHAT, proposalId)).toBe(true);
    expect(store.newTaskPrefillPrompt).toMatchObject({ projectId: 'p2' });
    setStore('showNewTaskPanel', false);
    await expect(startTaskProposal(CHAT, proposalId)).resolves.toBe('t2');
    expect(mockCreateTask).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'p2', createdByTaskId: CHAT }),
    );
  });
  it('starts a card in another project with permission prompts on', async () => {
    setStore('tasks', CHAT, 'propagateSkipPermissions', true);
    await propose('r1');
    await across('r2');
    await startAllTaskProposals(CHAT);
    expect(mockCreateTask.mock.calls.map(([options]) => options.skipPermissions)).toEqual([
      true,
      false,
    ]);
  });

  it('starts each card in its own project when the user starts them all', async () => {
    await propose('r1');
    await across('r2');
    await startAllTaskProposals(CHAT);
    expect(mockCreateTask.mock.calls.map(([options]) => options.projectId)).toEqual(['p1', 'p2']);
  });
});

describe('creating a task', () => {
  const USERS = 'Fix the login flow, please.';
  const guard = vi.fn(async () => undefined);

  /** Project chat's create_task, right after `message` reached it. */
  function create(message: string, requestId: string, extra: Record<string, unknown> = {}) {
    setStore('tasks', CHAT, 'lastPrompt', message);
    const task = { name: 'Fix auth', prompt: 'Fix the login flow.', ...extra };
    return createForProjectChat({ creatorTaskId: CHAT, requestId, ...task }, guard);
  }

  it('waits for the user unless their own message was the last one', async () => {
    await expect(create(USERS, 'r1')).resolves.toEqual({ taskId: 't2' });
    expect(mockCreateTask).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        name: 'Fix auth',
        initialPrompt: 'Fix the login flow.',
        createdByTaskId: CHAT,
        launchGuard: guard,
      }),
    );
    expect(taskProposals(CHAT)).toEqual([]);

    await expect(create(REPORT, 'r2')).resolves.toEqual({
      proposal: { status: 'awaiting_approval', proposalId: expect.any(String) },
    });
    // Without a message to go by, it is not known to be the user's wish.
    await expect(create('', 'r3', { name: 'Docs' })).resolves.toHaveProperty('proposal');
    expect(taskProposals(CHAT).map((p) => p.title)).toEqual(['Fix auth', 'Docs']);
    expect(mockCreateTask).toHaveBeenCalledOnce();
  });

  it('starts everything at once where confirming is off, except during a setup', async () => {
    chat.confirmTasks = false;
    await expect(create(REPORT, 'r1')).resolves.toEqual({ taskId: 't2' });
    await expect(create(projectSetupText([]), 'r2')).resolves.toHaveProperty('proposal');
    // A card already waiting is not started beside: the user has yet to answer it.
    await expect(create(REPORT, 'r3', { model: 'haiku' })).resolves.toEqual({
      proposal: expect.objectContaining({ status: 'awaiting_approval', model: 'haiku' }),
    });
    expect(taskProposals(CHAT)).toHaveLength(1);
  });

  it('starts the waiting card the user’s message asks for by its name alone', async () => {
    const { proposalId } = await propose('r1', 'Fix auth', 'Fix the login flow.', 'Auth');
    pickSuggestionModel(CHAT, proposalId, { model: 'opus', effort: 'high' });
    await expect(
      create('yes, start it', 'r2', { name: 'fix  AUTH', prompt: undefined }),
    ).resolves.toEqual({ taskId: 't2' });
    expect(mockCreateTask).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Fix auth',
        initialPrompt: 'Fix the login flow.',
        createdByTaskId: CHAT,
        agentDef: expect.objectContaining({ args: ['--model', 'opus', '--effort', 'high'] }),
        launchGuard: guard,
      }),
    );
    expect(mockLinkCard).toHaveBeenCalledWith('t2', { projectId: 'p1', title: 'Auth' }, 'p1');
    expect(taskProposals(CHAT)).toEqual([]);
    // Project chat has its answer already; a report would only cost it a turn.
    expect(mockReport).not.toHaveBeenCalled();
    // Its own request id again, as from a retry, finds the task rather than a new one.
    await expect(create('and the docs', 'r1', { card: 'Auth' })).resolves.toEqual({
      proposal: { status: 'started', proposalId, taskId: 't2' },
    });
  });

  it('starts it with what the user changed in chat', async () => {
    await propose('r1');
    await expect(
      create('do it, with the small model, and cover logout', 'r2', {
        prompt: 'Fix the login and logout flows.',
        model: 'haiku',
      }),
    ).resolves.toEqual({ taskId: 't2' });
    expect(mockCreateTask).toHaveBeenCalledWith(
      expect.objectContaining({
        initialPrompt: 'Fix the login and logout flows.',
        agentDef: expect.objectContaining({ args: ['--model', 'haiku'] }),
      }),
    );
    expect(taskProposals(CHAT)).toEqual([]);
  });

  it('leaves the card waiting for a retry, a report turn, a taken card or a failed start', async () => {
    const { proposalId } = await propose('r1');
    const byName = { prompt: undefined };
    await expect(create(USERS, 'r1')).resolves.toMatchObject({
      proposal: { status: 'awaiting_approval', proposalId },
    });
    await expect(create(REPORT, 'r2', byName)).resolves.toMatchObject({
      proposal: { status: 'awaiting_approval', proposalId },
    });
    const release = holdTaskSuggestion(proposalId);
    await expect(create(USERS, 'r3', byName)).rejects.toThrow('already being started or edited');
    release();
    await expect(create(USERS, 'r4', { ...byName, model: 'gpt-5' })).rejects.toThrow('no model');
    mockHasCard.mockResolvedValue(false);
    await expect(create(USERS, 'r5', { card: 'Gone' })).rejects.toThrow('No card titled “Gone”');
    expect(mockCreateTask).not.toHaveBeenCalled();
    mockCreateTask.mockRejectedValueOnce(new Error('no space left'));
    await expect(create(USERS, 'r6', byName)).rejects.toThrow('no space left');
    expect(taskProposals(CHAT).map((p) => p.id)).toEqual([proposalId]);
    expect(isTaskSuggestionInHand(proposalId)).toBe(false);
  });

  it('starts neither of two cards that share a name, unless its prompt says which', async () => {
    const first = await propose('r1');
    const second = await propose('r2', 'Fix auth', 'Fix the logout flow.');
    for (const [message, requestId] of [
      [USERS, 'r3'],
      [REPORT, 'r4'],
    ])
      await expect(create(message, requestId, { prompt: undefined })).rejects.toThrow(
        'No single proposal named “Fix auth” waits',
      );
    await expect(create(USERS, 'r5', { prompt: 'Fix the logout flow.' })).resolves.toEqual({
      taskId: 't2',
    });
    expect(taskProposals(CHAT).map((p) => p.id)).toEqual([first.proposalId]);
    expect(first.proposalId).not.toBe(second.proposalId);
  });

  it('does not start another project’s card for the same task here', async () => {
    setStore('projects', [
      { id: 'p1', path: '/repo' },
      { id: 'p2', name: 'Other', path: '/other' },
    ] as Project[]);
    await answerTaskProposalRequest({
      action: 'propose',
      creatorTaskId: CHAT,
      requestId: 'r1',
      name: 'Fix auth',
      prompt: 'Fix the login flow.',
      projectId: 'p2',
    });
    await expect(create(USERS, 'r2')).resolves.toEqual({ taskId: 't2' });
    expect(mockCreateTask).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'p1' }));
    expect(taskProposals(CHAT)).toHaveLength(1);
  });
});

describe('lining up', () => {
  const USERS = 'Do all of these, please.';
  const guard = vi.fn(async () => undefined);
  const titles = (tasks: { title: string }[]) => tasks.map((t) => t.title);

  /** Project chat's create_task for the user, as one of the ideas in their message. */
  function create(name: string, extra: Record<string, unknown> = {}) {
    const request = { requestId: `r-${name}`, name, prompt: `Do ${name}.`, ...extra };
    return createForProjectChat({ creatorTaskId: CHAT, ...request }, guard);
  }

  /** Fills the places with tasks Project chat started before. */
  function fill(count: number) {
    for (let i = 0; i < count; i++)
      setStore('tasks', `open-${i}`, {
        id: `open-${i}`,
        projectId: 'p1',
        createdByTaskId: CHAT,
        agentIds: [],
      } as unknown as Task);
  }

  beforeEach(() => {
    setStore('maxIndependentTasksPerCreator', 2);
    setStore('tasks', CHAT, 'lastPrompt', USERS);
    let made = 0;
    mockCreateTask.mockImplementation((options: CreateTaskOptions) => {
      const id = `new-${made++}`;
      const { createdByTaskId } = options;
      setStore('tasks', id, { id, projectId: 'p1', createdByTaskId, agentIds: [] } as never);
      return creates(id)(options);
    });
  });

  it('starts what fits, also when asked for all at once, and lines up the rest', async () => {
    const answers = await Promise.all(['a', 'b', 'c', 'd'].map((name) => create(name)));
    const waits = { proposal: { status: 'queued', proposalId: expect.any(String) } };
    expect(answers).toEqual([{ taskId: 'new-0' }, { taskId: 'new-1' }, waits, waits]);
    expect(titles(queuedTasks(CHAT))).toEqual(['c', 'd']);
    // Nothing for the user to answer, so nothing asks them to.
    expect(taskProposals(CHAT)).toEqual([]);
    chat.onScreen = false;
    await create('e');
    expect(mockNotify).not.toHaveBeenCalled();
  });

  it('keeps the order they were asked for in, also where one takes longer to check', async () => {
    fill(2);
    const { proposalId } = await propose('r1', 'card');
    const lookups: (() => void)[] = [];
    mockHasCard.mockImplementation(
      () => new Promise((resolve) => lookups.push(() => resolve(true))),
    );
    const asked = [
      create('a', { card: 'A card' }),
      create('b'),
      create('card', { requestId: 'r2', prompt: undefined, card: 'Its card' }),
      create('c'),
    ];
    await Promise.all([asked[1], asked[3]]);
    expect(titles(queuedTasks(CHAT))).toEqual(['b', 'c']);
    for (const found of lookups.reverse()) found();
    await Promise.all(asked);
    expect(titles(queuedTasks(CHAT))).toEqual(['a', 'b', 'card', 'c']);
    expect(queuedTasks(CHAT)[2].id).toBe(proposalId);
  });

  it('puts a new task behind those in line, also once a place is free', async () => {
    fill(2);
    await create('a');
    closed('open-0');
    await expect(create('b')).resolves.toMatchObject({ proposal: { status: 'queued' } });
    expect(nextQueuedTask(CHAT)?.title).toBe('a');
    // One the user is starting, or that could not start, holds up nobody.
    setQueueFailure(queuedTasks(CHAT)[0].id, 'No space left');
    const release = holdTaskSuggestion(queuedTasks(CHAT)[1].id);
    await expect(create('c')).resolves.toEqual({ taskId: 'new-0' });
    release();
  });

  it('counts the tasks the user starts, too, while they are being built', async () => {
    const { proposalId } = await propose('r1');
    let built: (() => void) | undefined;
    mockCreateTask.mockImplementationOnce(
      () => new Promise((resolve) => (built = () => resolve('mine'))),
    );
    const mine = startTaskProposal(CHAT, proposalId);
    await vi.waitFor(() => expect(built).toBeDefined());
    await expect(create('a')).resolves.toEqual({ taskId: 'new-0' });
    await expect(create('b')).resolves.toMatchObject({ proposal: { status: 'queued' } });
    built?.();
    await mine;
    // The mock never put it in the store: its place is free again.
    expect(nextQueuedTask(CHAT)?.title).toBe('b');
  });

  it('lines up the card the user says to start, with what they changed', async () => {
    fill(2);
    const { proposalId } = await propose('r1', 'Fix auth', 'Fix the login flow.', 'Auth');
    const asked = create('fix  AUTH', { prompt: 'Fix logout too.', model: 'haiku' });
    await expect(asked).resolves.toEqual({
      proposal: { status: 'queued', proposalId, model: 'haiku' },
    });
    expect(taskProposals(CHAT)).toEqual([]);
    expect(queuedTasks(CHAT)).toEqual([
      expect.objectContaining({
        id: proposalId,
        title: 'Fix auth',
        tldr: 'Fix logout too.',
        prompt: 'Fix logout too.',
        card: 'Auth',
        modelChoice: { provider: 'claude', model: 'haiku', effort: '' },
      }),
    ]);
    // Both requests again, as from retries, find it.
    for (const requestId of ['r1', 'r-fix  AUTH'])
      await expect(propose(requestId, 'Fix auth', 'Fix logout too.', 'Auth')).resolves.toEqual({
        status: 'queued',
        proposalId,
        model: 'haiku',
      });
    expect(mockCreateTask).not.toHaveBeenCalled();
    expect(mockReport).not.toHaveBeenCalled();
  });

  it('keeps a task’s turn when it is asked for again, however it is asked', async () => {
    fill(2);
    await create('a');
    await create('b');
    const [a] = queuedTasks(CHAT);
    setQueueFailure(a.id, 'No space left');
    // The user's word goes no further than the line; a click there does.
    closed('open-0');
    await expect(
      create('a', { requestId: 'again', prompt: undefined, effort: 'high' }),
    ).resolves.toEqual({ proposal: { status: 'queued', proposalId: a.id, effort: 'high' } });
    expect(titles(queuedTasks(CHAT))).toEqual(['a', 'b']);
    // Asked for again, it is tried again.
    expect(nextQueuedTask(CHAT)?.id).toBe(a.id);

    setQueueFailure(a.id, 'No such model');
    await expect(
      answerTaskProposalRequest({
        action: 'propose',
        creatorTaskId: CHAT,
        requestId: 'smaller',
        name: 'a',
        model: 'haiku',
      }),
    ).resolves.toEqual({ status: 'queued', proposalId: a.id, model: 'haiku', effort: 'high' });
    expect(titles(queuedTasks(CHAT))).toEqual(['a', 'b']);
    expect(nextQueuedTask(CHAT)?.id).toBe(a.id);
  });

  it('starts one that could not start as soon as it is asked for again, if a place is free', async () => {
    fill(2);
    await create('a');
    const [a] = queuedTasks(CHAT);
    setQueueFailure(a.id, 'No space left');
    closed('open-0');
    mockCreateTask.mockRejectedValueOnce(new Error('still no space left'));
    const again = (requestId: string) => create('a', { requestId, prompt: undefined });
    await expect(again('r2')).rejects.toThrow('still no space left');
    expect(titles(queuedTasks(CHAT))).toEqual(['a']);
    await expect(again('r3')).resolves.toEqual({ taskId: 'new-0' });
    expect(queuedTasks(CHAT)).toEqual([]);
  });

  it('takes a name for the task that waited before the message, not for one it just asked for', async () => {
    fill(2);
    const sent = (sentAt: number) =>
      setStore('tasks', CHAT, 'promptHistory', [{ text: USERS, sentAt }]);
    const prompts = () => queuedTasks(CHAT).map((task) => task.prompt);
    sent(Date.now() - 1000);
    await create('Fix tests', { requestId: 'r1', prompt: 'The login tests.' });
    await create('Fix tests', { requestId: 'r2', prompt: 'The billing tests.' });
    expect(prompts()).toEqual(['The login tests.', 'The billing tests.']);
    dismissTaskProposal(CHAT, queuedTasks(CHAT)[1].id);
    sent(Date.now() + 1000);
    const again = (requestId: string, prompt?: string) =>
      create('Fix tests', { requestId, prompt });
    // It has no other way to change a waiting task, but may have meant another one.
    await expect(again('r3', 'The login tests, and lint.')).resolves.toMatchObject({
      proposal: { status: 'queued', replacedPrompt: 'The login tests.' },
    });
    expect(prompts()).toEqual(['The login tests, and lint.']);
    for (const same of [undefined, 'The login tests, and lint.'])
      expect(await again(`r-${same}`, same)).not.toHaveProperty('proposal.replacedPrompt');
  });

  it('records a start before anything saves the new task, so a crash starts none twice', async () => {
    fill(2);
    await create('a');
    await create('b');
    const { proposalId } = await propose('r1', 'card');
    const [a, b] = queuedTasks(CHAT);
    // The app saves right after it added a task, and again only some time later.
    const saved: unknown[] = [];
    mockCreateTask.mockImplementation(async ({ name, onAdded }) => {
      onAdded?.(`new-${name}`);
      saved.push(store.tasks[CHAT].taskSuggestions?.find((s) => s.title === name)?.startedTaskId);
      return `new-${name}`;
    });
    await startTaskProposal(CHAT, a.id);
    await startTaskProposal(CHAT, proposalId);
    setQueueFailure(b.id, 'No space left');
    closed('open-0');
    await expect(create('b', { requestId: 'again', prompt: undefined })).resolves.toEqual({
      taskId: 'new-b',
    });
    expect(saved).toEqual(['new-a', 'new-card', 'new-b']);
    // Project chat hears once of the card the user started.
    expect(mockReport).toHaveBeenCalledExactlyOnceWith(
      'p1',
      expect.objectContaining({ event: 'started', name: 'card', taskId: 'new-card' }),
    );
  });

  it('lines up what may start unasked, but never what waits for the user', async () => {
    fill(2);
    setStore('tasks', CHAT, 'lastPrompt', REPORT);
    await expect(create('a')).resolves.toMatchObject({ proposal: { status: 'awaiting_approval' } });
    chat.confirmTasks = false;
    await expect(create('b')).resolves.toMatchObject({ proposal: { status: 'queued' } });
    setStore('tasks', CHAT, 'lastPrompt', projectSetupText([]));
    await expect(create('c')).resolves.toMatchObject({ proposal: { status: 'awaiting_approval' } });
    expect(titles(taskProposals(CHAT))).toEqual(['a', 'c']);
    expect(titles(queuedTasks(CHAT))).toEqual(['b']);
  });

  it('refuses at once what could not start later, and a line without end', async () => {
    fill(2);
    mockHasCard.mockResolvedValueOnce(false);
    await expect(create('a', { card: 'Gone' })).rejects.toThrow('No card titled “Gone”');
    await expect(create('a', { model: 'gpt-5' })).rejects.toThrow('no model');
    await expect(create('a', { projectId: 'gone' })).rejects.toThrow('Project not found');
    expect(queuedTasks(CHAT)).toEqual([]);
    for (let i = 0; i < TASK_SUGGESTION_LIMITS.queued; i++) await create(`task ${i}`);
    await expect(create('one more')).rejects.toThrow('50 tasks already wait in line');
    // The cards have room of their own.
    const { proposalId } = await propose('r1');
    await expect(create('Fix auth', { prompt: undefined })).rejects.toThrow('already wait in line');
    expect(taskProposals(CHAT).map((p) => p.id)).toEqual([proposalId]);
  });

  it('starts a task in line past the limit when the user clicks, and drops one they dismiss', async () => {
    fill(2);
    await create('a');
    await create('b', { card: 'B card' });
    const [a, b] = queuedTasks(CHAT);
    await expect(startTaskProposal(CHAT, b.id)).resolves.toBe('new-0');
    expect(mockCreateTask).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'b', initialPrompt: 'Do b.', createdByTaskId: CHAT }),
    );
    // Project chat was told that it starts, so only a dismissal is news.
    expect(mockReport).not.toHaveBeenCalled();
    dismissTaskProposal(CHAT, a.id);
    expect(queuedTasks(CHAT)).toEqual([]);
    expect(mockReport).toHaveBeenCalledExactlyOnceWith(
      'p1',
      expect.objectContaining({ event: 'dismissed', name: 'a' }),
    );
  });

  it('lists the line after the proposals, with why a task in it could not start', async () => {
    fill(2);
    await create('a');
    await create('b');
    const card = await propose('r1');
    const [a, b] = queuedTasks(CHAT);
    setQueueFailure(b.id, `No space\nleft ${'x'.repeat(400)}`);
    const list = await answerTaskProposalRequest({ action: 'list', creatorTaskId: CHAT });
    expect(list).toEqual([
      { proposalId: card.proposalId, name: 'Fix auth', state: 'awaiting_approval' },
      { proposalId: a.id, name: 'a', state: 'queued' },
      { proposalId: b.id, name: 'b', state: 'queued', startError: expect.any(String) },
    ]);
    // As the main process passes it on.
    expect(parseWaitingTaskProposals(list)).toEqual(list);
  });

  it('keeps the line and its order through saving, whatever the clock does', async () => {
    fill(2);
    vi.useFakeTimers({ now: 5_000 });
    try {
      await create('a');
      vi.setSystemTime(1_000);
      await create('b');
      await create('c');
    } finally {
      vi.useRealTimers();
    }
    const saved = JSON.parse(JSON.stringify(store.tasks[CHAT].taskSuggestions)) as unknown[];
    setStore('tasks', CHAT, 'taskSuggestions', restoreTaskSuggestions(saved.reverse()));
    expect(titles(queuedTasks(CHAT))).toEqual(['a', 'b', 'c']);
  });
});

describe('answering', () => {
  it('starts a proposal as Project chat would have, and tells Project chat', async () => {
    const { proposalId } = await propose('r1');
    await expect(startTaskProposal(CHAT, proposalId)).resolves.toBe('t2');
    expect(mockCreateTask).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Fix auth',
        initialPrompt: 'Fix the login flow.',
        projectId: 'p1',
        createdByTaskId: CHAT,
        skipPermissions: false,
        activate: false,
      }),
    );
    expect(taskProposals(CHAT)).toEqual([]);
    expect(store.tasks[CHAT].taskSuggestions?.[0]).toMatchObject({
      status: 'started',
      startedTaskId: 't2',
    });
    expect(mockReport).toHaveBeenCalledWith('p1', {
      key: `proposal:${proposalId}`,
      taskId: 't2',
      name: 'Fix auth',
      event: 'started',
      at: expect.any(String),
    });
    await expect(startTaskProposal(CHAT, proposalId)).rejects.toThrow('no longer available');
    expect(mockLinkCard).not.toHaveBeenCalled();
  });

  it('links a task started from a card proposal to its card', async () => {
    const { proposalId } = await propose('r1', 'Fix auth', 'Fix it.', 'Login flow');
    await expect(startTaskProposal(CHAT, proposalId)).resolves.toBe('t2');
    expect(mockLinkCard).toHaveBeenCalledWith('t2', { projectId: 'p1', title: 'Login flow' }, 'p1');
  });

  it('dismisses a proposal and tells Project chat, but not one the user is starting', async () => {
    const { proposalId } = await propose('r1');
    const release = holdTaskSuggestion(proposalId);
    dismissTaskProposal(CHAT, proposalId);
    expect(taskProposals(CHAT)).toHaveLength(1);
    release();
    dismissTaskProposal(CHAT, proposalId);
    expect(taskProposals(CHAT)).toEqual([]);
    expect(mockReport).toHaveBeenCalledTimes(1);
    expect(mockReport).toHaveBeenCalledWith('p1', {
      key: `proposal:${proposalId}`,
      name: 'Fix auth',
      event: 'dismissed',
      at: expect.any(String),
    });
  });

  it('starts every waiting card one after another, holding all of them meanwhile', async () => {
    const a = (await propose('r1', 'First')).proposalId;
    const b = (await propose('r2', 'Second')).proposalId;
    const c = (await propose('r3', 'Third')).proposalId;
    let finish: (() => void) | undefined;
    mockCreateTask.mockImplementationOnce(async (options) => {
      await new Promise<void>((resolve) => (finish = resolve));
      return creates('t1')(options);
    });
    mockCreateTask.mockRejectedValueOnce(new Error('Worktree failed'));
    mockCreateTask.mockImplementationOnce(creates('t3'));
    const all = startAllTaskProposals(CHAT);
    await vi.waitFor(() => expect(finish).toBeDefined());
    expect([a, b, c].every(isTaskSuggestionInHand)).toBe(true);
    expect(mockCreateTask).toHaveBeenCalledTimes(1);
    finish?.();
    await expect(all).resolves.toEqual({
      started: ['t1', 't3'],
      failed: [{ title: 'Second', error: 'Worktree failed' }],
    });
    expect([a, b, c].some(isTaskSuggestionInHand)).toBe(false);
    expect(taskProposals(CHAT).map((p) => p.id)).toEqual([b]);
  });

  it('starts each card with the model and reasoning level picked on it', async () => {
    setStore('agents', 'agent-chat', 'def', { command: 'claude', args: [], resume_args: [] });
    const a = (await propose('r1', 'First')).proposalId;
    await propose('r2', 'Second');
    pickSuggestionModel(CHAT, a, { model: 'opus', effort: 'low' });
    await startAllTaskProposals(CHAT);
    expect(mockCreateTask.mock.calls.map(([options]) => options.agentDef.args)).toEqual([
      ['--model', 'opus', '--effort', 'low'],
      [],
    ]);
    const c = (await propose('r3', 'Third')).proposalId;
    pickSuggestionModel(CHAT, c, { model: 'haiku', effort: '' });
    await startTaskProposal(CHAT, c);
    expect(mockCreateTask.mock.calls[2][0].agentDef.args).toEqual(['--model', 'haiku']);
  });

  it('lets an edited proposal keep Project chat as its creator, in its own project only', async () => {
    const { proposalId } = await propose('r1');
    const source = { taskId: CHAT, suggestionId: proposalId };
    expect(proposalCreatorFor(source, 'p1')).toBe(CHAT);
    expect(proposalCreatorFor(source, 'p2')).toBeUndefined();
    expect(proposalCreatorFor(undefined, 'p1')).toBeUndefined();

    markSuggestionStarted(CHAT, proposalId, 't5');
    expect(mockReport).toHaveBeenCalledWith(
      'p1',
      expect.objectContaining({ taskId: 't5', event: 'started' }),
    );
    // Recorded once: a second start is not news.
    markSuggestionStarted(CHAT, proposalId, 't5');
    expect(mockReport).toHaveBeenCalledTimes(1);
  });
});

// "Do this one with a smaller model", said to Project chat.
describe('asking for a model', () => {
  async function ask(
    requestId: string,
    wish: { model?: string; effort?: string },
    name = 'Fix auth',
  ): Promise<TaskProposalResult> {
    return (await answerTaskProposalRequest({
      action: 'propose',
      creatorTaskId: CHAT,
      requestId,
      name,
      prompt: 'Fix the login flow.',
      ...wish,
    })) as TaskProposalResult;
  }

  /** The CLI arguments of every task started so far. */
  const startedArgs = () => mockCreateTask.mock.calls.map(([options]) => options.agentDef.args);

  it('starts the card with the model and level asked for', async () => {
    const both = await ask('r1', { model: 'haiku', effort: 'low' }, 'First');
    await startTaskProposal(CHAT, both.proposalId);
    const levelOnly = await ask('r2', { effort: 'high' }, 'Second');
    await startTaskProposal(CHAT, levelOnly.proposalId);
    expect(startedArgs()).toEqual([
      ['--model', 'haiku', '--effort', 'low'],
      ['--effort', 'high'],
    ]);
  });

  it('refuses an unknown model or level with the valid ones and leaves no card', async () => {
    await expect(ask('r1', { model: 'gpt-5' })).rejects.toThrow(
      'Claude Code has no model “gpt-5”. Valid models: fable, opus, sonnet, haiku.',
    );
    await expect(ask('r1', { model: 'haiku', effort: 'ultra' })).rejects.toThrow(
      'Claude Code with haiku takes no effort “ultra”. Valid efforts: low, medium, high, xhigh, max.',
    );
    expect(taskProposals(CHAT)).toEqual([]);
    // Corrected under the same request id.
    await expect(ask('r1', { model: 'haiku' })).resolves.toMatchObject({
      status: 'awaiting_approval',
    });
  });

  it('says so when the agent takes no model, and proposes the task without one', async () => {
    setStore('agents', 'agent-chat', 'def', { name: 'OpenCode', command: 'opencode' });
    await expect(ask('r1', { model: 'haiku' })).rejects.toThrow(
      'OpenCode takes no model or effort here, so its tasks run with its own. Leave both out.',
    );
    expect(taskProposals(CHAT)).toEqual([]);
    await expect(ask('r1', {})).resolves.toMatchObject({ status: 'awaiting_approval' });
  });

  it('finds the same card on a retry and keeps what the user picked on it', async () => {
    const first = await ask('r1', { model: 'haiku' });
    pickSuggestionModel(CHAT, first.proposalId, { model: 'opus', effort: '' });
    // Answered with what the card shows, so the chat does not claim the model it asked for.
    await expect(ask('r1', { model: 'haiku' })).resolves.toEqual({ ...first, model: 'opus' });
    expect(taskProposals(CHAT)).toHaveLength(1);
    await startTaskProposal(CHAT, first.proposalId);
    expect(startedArgs()).toEqual([['--model', 'opus']]);
  });

  it('takes the first model again when asked for it after the user picked another', async () => {
    const first = await ask('r1', { model: 'haiku' });
    pickSuggestionModel(CHAT, first.proposalId, { model: 'opus', effort: '' });
    await expect(ask('r2', { model: 'haiku' })).resolves.toEqual(first);
    // That request has a retry of its own, which keeps the next pick.
    pickSuggestionModel(CHAT, first.proposalId, { model: 'sonnet', effort: '' });
    await expect(ask('r2', { model: 'haiku' })).resolves.toEqual({ ...first, model: 'sonnet' });
    await startTaskProposal(CHAT, first.proposalId);
    expect(startedArgs()).toEqual([['--model', 'sonnet']]);
    await expect(ask('r2', { model: 'haiku' })).resolves.toMatchObject({ status: 'started' });
    expect(taskProposals(CHAT)).toEqual([]);
  });

  it('changes the card still waiting when asked again with another model', async () => {
    const first = await ask('r1', {});
    pickSuggestionModel(CHAT, first.proposalId, { model: 'opus', effort: '' });
    const changed = { ...first, model: 'haiku' };
    await expect(ask('r2', { model: 'haiku' })).resolves.toEqual(changed);
    // Repeated without a model, the card keeps the one it has.
    await expect(ask('r3', {})).resolves.toEqual(changed);
    expect(taskProposals(CHAT)).toHaveLength(1);
    await startTaskProposal(CHAT, first.proposalId);
    expect(startedArgs()).toEqual([['--model', 'haiku']]);
  });

  it('brings a model back when it is asked for again under its old request id', async () => {
    // Project chat tends to name its ids after the model, so changing back reuses one.
    const small = await ask('auth-haiku', { model: 'haiku' });
    await ask('auth-opus', { model: 'opus' });
    await expect(ask('auth-haiku', { model: 'haiku' })).resolves.toEqual(small);
    expect(taskProposals(CHAT)).toHaveLength(1);
  });

  it('changes only what a repeat names, also back to the agent’s own', async () => {
    const plain = await ask('r1', {});
    pickSuggestionModel(CHAT, plain.proposalId, { model: 'opus', effort: '' });
    await expect(ask('r2', { effort: 'high' })).resolves.toEqual({
      ...plain,
      model: 'opus',
      effort: 'high',
    });
    await expect(ask('r3', { model: '' })).resolves.toEqual({ ...plain, effort: 'high' });
    await expect(ask('r4', { effort: '' })).resolves.toEqual(plain);
    expect(taskProposals(CHAT)).toHaveLength(1);
    await startTaskProposal(CHAT, plain.proposalId);
    expect(startedArgs()).toEqual([[]]);
  });

  it('refuses the same wish again once Project chat runs an agent that does not take it', async () => {
    await ask('r1', { model: 'haiku' });
    setStore('agents', 'agent-chat', 'def', { name: 'OpenCode', command: 'opencode' });
    await expect(ask('r2', { model: 'haiku' })).rejects.toThrow(
      'OpenCode takes no model or effort here',
    );
  });

  it('does not change a card the user is starting or editing', async () => {
    const { proposalId } = await ask('r1', { model: 'haiku' });
    const release = holdTaskSuggestion(proposalId);
    await expect(ask('r2', { model: 'opus' })).rejects.toThrow(
      'This task is being started or edited right now, so its model can no longer change.',
    );
    // Asked for again without a model there is nothing to change, so it finds the card.
    await expect(ask('r3', {})).resolves.toMatchObject({ proposalId, model: 'haiku' });
    release();
    await startTaskProposal(CHAT, proposalId);
    expect(startedArgs()).toEqual([['--model', 'haiku']]);
  });

  it('starts every card with its own model, the user’s change first', async () => {
    await ask('r1', { model: 'haiku', effort: 'low' }, 'As asked');
    const changed = await ask('r2', { model: 'haiku', effort: 'low' }, 'Changed');
    const reset = await ask('r3', { model: 'haiku' }, 'Back to the agent’s own');
    await ask('r4', {}, 'Nothing asked');
    pickSuggestionModel(CHAT, changed.proposalId, { model: 'opus', effort: '' });
    pickSuggestionModel(CHAT, reset.proposalId, { model: '', effort: '' });
    await startAllTaskProposals(CHAT);
    expect(startedArgs()).toEqual([
      ['--model', 'haiku', '--effort', 'low'],
      ['--model', 'opus'],
      [],
      [],
    ]);
  });

  it('gives a task without a choice the agent’s own model, not Project chat’s small one', async () => {
    setStore('projects', 0, 'projectChatModels', {
      frontDesk: { claude: { model: 'haiku', effort: 'low' } },
    });
    setStore('agents', 'agent-chat', 'def', 'args', ['--model', 'opus']);
    const { proposalId } = await ask('r1', {});
    await startTaskProposal(CHAT, proposalId);
    // With confirming off.
    await createTaskForAgent(store.tasks[CHAT], { name: 'Own', prompt: 'Do it.' });
    expect(startedArgs()).toEqual([
      ['--model', 'opus'],
      ['--model', 'opus'],
    ]);
  });

  it('keeps the wish and the user’s change across a restart', async () => {
    const asked = await ask('r1', { model: 'haiku', effort: 'low' }, 'Asked');
    const changed = await ask('r2', { model: 'haiku' }, 'Changed');
    pickSuggestionModel(CHAT, changed.proposalId, { model: 'opus', effort: '' });
    const saved = JSON.parse(JSON.stringify(store.tasks[CHAT].taskSuggestions));
    setStore('tasks', CHAT, 'taskSuggestions', restoreTaskSuggestions(saved));
    await expect(ask('r1', { model: 'haiku', effort: 'low' }, 'Asked')).resolves.toEqual(asked);
    await startAllTaskProposals(CHAT);
    expect(startedArgs()).toEqual([
      ['--model', 'haiku', '--effort', 'low'],
      ['--model', 'opus'],
    ]);
  });
});

describe('createTaskForAgent', () => {
  // Bypass flags the user set on the creator's agent itself, not through the
  // task's permission setting.
  function creatorWithBypassArgs(propagate?: boolean): Task {
    setStore('agents', 'agent-chat', 'def', {
      args: ['--dangerously-skip-permissions', '--verbose'],
      resume_args: ['--resume', '--dangerously-skip-permissions'],
      // Set by "Resume with flags…" on this pane only.
      extra_args: ['--dangerously-skip-permissions', '--debug'],
    });
    setStore('tasks', CHAT, 'propagateSkipPermissions', propagate);
    return store.tasks[CHAT];
  }

  function launchedAgentDef(): { args: string[]; resume_args: string[]; extra_args?: string[] } {
    return mockCreateTask.mock.calls[0][0].agentDef;
  }

  // Same rule as children: the user did not allow handing on the bypass.
  it.each([false, undefined])(
    'drops bypass flags from an own-project task when propagation is %s',
    async (propagate) => {
      await createTaskForAgent(creatorWithBypassArgs(propagate), { name: 'Own', prompt: 'Do it.' });
      expect(mockCreateTask).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: 'p1', skipPermissions: false }),
      );
      expect(launchedAgentDef()).toMatchObject({
        args: ['--verbose'],
        resume_args: ['--resume'],
        extra_args: ['--debug'],
      });
    },
  );

  it('keeps bypass flags on an own-project task when the user allowed handing them on', async () => {
    await createTaskForAgent(creatorWithBypassArgs(true), { name: 'Own', prompt: 'Do it.' });
    expect(mockCreateTask).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'p1', skipPermissions: true }),
    );
    expect(launchedAgentDef()).toMatchObject({
      args: ['--dangerously-skip-permissions', '--verbose'],
      resume_args: ['--resume', '--dangerously-skip-permissions'],
      extra_args: ['--dangerously-skip-permissions', '--debug'],
    });
  });

  // A custom agent names its own flag; no built-in list knows it.
  it.each([
    {
      propagate: false,
      args: ['--dark-mode'],
      resume_args: ['--restore'],
      extra_args: ['--chrome'],
    },
    {
      propagate: true,
      args: ['--yes-always', '--dark-mode'],
      resume_args: ['--restore', '--yes-always'],
      extra_args: ['--yes-always', '--chrome'],
    },
  ])(
    'hands on the skip flag a custom agent defines only when allowed ($propagate)',
    async ({ propagate, ...expected }) => {
      setStore('agents', 'agent-chat', 'def', {
        command: 'aider',
        args: ['--yes-always', '--dark-mode'],
        resume_args: ['--restore', '--yes-always'],
        skip_permissions_args: ['--yes-always'],
        extra_args: ['--yes-always', '--chrome'],
      });
      setStore('tasks', CHAT, 'propagateSkipPermissions', propagate);
      await createTaskForAgent(store.tasks[CHAT], { name: 'Own', prompt: 'Do it.' });
      expect(launchedAgentDef()).toMatchObject(expected);
    },
  );

  // Another project never opted in, even when the creator may hand the bypass on.
  it('drops bypass flags from a task in another project', async () => {
    setStore('projects', [
      { id: 'p1', path: '/repo', name: 'One' } as Project,
      { id: 'p2', path: '/other', name: 'Two', isGitRepo: true } as Project,
    ]);
    await createTaskForAgent(creatorWithBypassArgs(true), {
      name: 'Other',
      prompt: 'Do it.',
      projectId: 'p2',
    });
    expect(mockCreateTask).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'p2', skipPermissions: false }),
    );
    expect(launchedAgentDef()).toMatchObject({ args: ['--verbose'], extra_args: ['--debug'] });
  });

  // Flags from "Resume with flags…" come last on the command line, so a model there
  // would beat both the agent's own and one chosen for the task.
  it('starts Project chat’s tasks without the model and level set on its own pane', async () => {
    setStore('agents', 'agent-chat', 'def', {
      args: ['--model', 'opus'],
      extra_args: ['--model', 'haiku', '--debug', '--effort=low'],
    });
    await createTaskForAgent(store.tasks[CHAT], { name: 'Own', prompt: 'Do it.' });
    expect(launchedAgentDef()).toMatchObject({
      args: ['--model', 'opus'],
      extra_args: ['--debug'],
    });
  });
});
