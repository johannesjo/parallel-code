import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockCreateTask, mockReport, mockNotify, mockHasCard, mockLinkCard, chat } = vi.hoisted(
  () => ({
    mockCreateTask: vi.fn(),
    mockReport: vi.fn(),
    mockNotify: vi.fn(),
    mockHasCard: vi.fn(),
    mockLinkCard: vi.fn(),
    chat: { onScreen: true, open: vi.fn() },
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
  openProjectChat: chat.open,
}));

import { store, setStore } from './core';
import type { Agent, Project, Task } from './types';
import {
  answerTaskProposalRequest,
  dismissTaskProposal,
  markSuggestionStarted,
  proposalCreatorFor,
  startAllTaskProposals,
  startTaskProposal,
  taskProposals,
} from './task-proposals';
import { holdTaskSuggestion, isTaskSuggestionInHand } from './task-suggestions';
import { TASK_SUGGESTION_LIMITS } from '../../electron/shared/task-suggestion';
import type { TaskProposalResult } from '../../electron/shared/delegation-types';

const CHAT = 'kanban-agent-p1';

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
  mockCreateTask.mockResolvedValue('t2');
  mockHasCard.mockResolvedValue(true);
  mockLinkCard.mockResolvedValue(undefined);
  setStore('showNewTaskPanel', false);
  setStore('newTaskPrefillPrompt', null);
  setStore('projects', [{ id: 'p1', path: '/repo' } as Project]);
  setStore('agents', {
    'agent-chat': {
      def: { id: 'claude', name: 'Claude Code', command: 'claude', args: [], resume_args: [] },
    } as unknown as Agent,
  });
  setStore('tasks', {
    [CHAT]: {
      id: CHAT,
      projectId: 'p1',
      agentIds: ['agent-chat'],
      dockerMode: false,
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
    ).resolves.toEqual([{ proposalId: first.proposalId, name: 'Fix auth' }]);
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
    let finish: ((id: string) => void) | undefined;
    mockCreateTask.mockImplementationOnce(
      () => new Promise<string>((resolve) => (finish = resolve)),
    );
    mockCreateTask.mockRejectedValueOnce(new Error('Worktree failed'));
    mockCreateTask.mockResolvedValueOnce('t3');
    const all = startAllTaskProposals(CHAT);
    await vi.waitFor(() => expect(finish).toBeDefined());
    expect([a, b, c].every(isTaskSuggestionInHand)).toBe(true);
    expect(mockCreateTask).toHaveBeenCalledTimes(1);
    finish?.('t1');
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
    await startAllTaskProposals(CHAT, (id) =>
      id === a ? { model: 'opus', effort: 'low' } : { model: '', effort: '' },
    );
    expect(mockCreateTask.mock.calls.map(([options]) => options.agentDef.args)).toEqual([
      ['--model', 'opus', '--effort', 'low'],
      [],
    ]);
    const c = (await propose('r3', 'Third')).proposalId;
    await startTaskProposal(CHAT, c, { model: 'haiku', effort: '' });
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
