import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockCreateTask, mockReport, mockNotify, chat } = vi.hoisted(() => ({
  mockCreateTask: vi.fn(),
  mockReport: vi.fn(),
  mockNotify: vi.fn(),
  chat: { onScreen: true, open: vi.fn() },
}));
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

function propose(requestId: string, name = 'Fix auth', prompt = 'Fix the login flow.') {
  return answerTaskProposalRequest({
    action: 'propose',
    creatorTaskId: CHAT,
    requestId,
    name,
    prompt,
  }) as TaskProposalResult;
}

beforeEach(() => {
  vi.clearAllMocks();
  chat.onScreen = true;
  mockCreateTask.mockResolvedValue('t2');
  setStore('showNewTaskPanel', false);
  setStore('newTaskPrefillPrompt', null);
  setStore('projects', [{ id: 'p1', path: '/repo' } as Project]);
  setStore('agents', { 'agent-chat': { def: { id: 'claude', name: 'Claude Code' } } as Agent });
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
  it('leaves a card on Project chat’s task, and a repeat finds the same card', () => {
    const first = propose('r1');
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
    expect(propose('r1')).toEqual(first);
    // A retry under a new request id, of the same task.
    expect(propose('r2')).toEqual(first);
    expect(taskProposals(CHAT)).toHaveLength(1);
    expect(answerTaskProposalRequest({ action: 'list', creatorTaskId: CHAT })).toEqual([
      { proposalId: first.proposalId, name: 'Fix auth' },
    ]);
  });

  it('answers a repeat after the user answered with their answer', async () => {
    const { proposalId } = propose('r1');
    await startTaskProposal(CHAT, proposalId);
    expect(propose('r1')).toEqual({ status: 'started', proposalId, taskId: 't2' });
    const other = propose('r3', 'Other task');
    dismissTaskProposal(CHAT, other.proposalId);
    expect(propose('r3', 'Other task')).toEqual({
      status: 'dismissed',
      proposalId: other.proposalId,
    });
    expect(answerTaskProposalRequest({ action: 'list', creatorTaskId: CHAT })).toEqual([]);
  });

  it('says so when Project chat is off screen, where the card would wait unseen', () => {
    propose('r1');
    expect(mockNotify).not.toHaveBeenCalled();
    chat.onScreen = false;
    propose('r2', 'Docs');
    expect(mockNotify).toHaveBeenLastCalledWith('Project chat proposes 2 tasks', {
      action: { label: 'Open Project chat', run: expect.any(Function) },
    });
    mockNotify.mock.lastCall?.[1].action.run();
    expect(chat.open).toHaveBeenCalledWith('p1');
    // A repeat is not news.
    propose('r2', 'Docs');
    expect(mockNotify).toHaveBeenCalledTimes(1);
  });

  it('limits the cards waiting, and refuses for anything but Project chat', () => {
    for (let i = 0; i < TASK_SUGGESTION_LIMITS.pending; i++) propose(`r${i}`, `Task ${i}`);
    expect(() => propose('one-more', 'One more')).toThrow('proposals already wait');
    setStore('tasks', 'plain', { id: 'plain', projectId: 'p1', agentIds: [] } as unknown as Task);
    expect(() =>
      answerTaskProposalRequest({
        action: 'propose',
        creatorTaskId: 'plain',
        requestId: 'r1',
        name: 'Fix',
        prompt: 'Do it',
      }),
    ).toThrow('Project chat not found');
  });
});

describe('answering', () => {
  it('starts a proposal as Project chat would have, and tells Project chat', async () => {
    const { proposalId } = propose('r1');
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
  });

  it('dismisses a proposal and tells Project chat, but not one the user is starting', () => {
    const { proposalId } = propose('r1');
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
    const a = propose('r1', 'First').proposalId;
    const b = propose('r2', 'Second').proposalId;
    const c = propose('r3', 'Third').proposalId;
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

  it('lets an edited proposal keep Project chat as its creator, in its own project only', () => {
    const { proposalId } = propose('r1');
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
