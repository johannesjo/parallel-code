import { reconcile } from 'solid-js/store';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import { fireAndForget } from '../lib/ipc';
import { applyAgentHookEvent } from './agentHookStatus';
import { setStore, store } from './core';
import {
  extraPrWatchId,
  getTaskExtraPrs,
  markPrimaryPrClosed,
  removePrChecks,
  setPrChecks,
  setTaskExtraPrs,
  type PrChecksState,
} from './pr-checks-state';
import { flagProjectChatDecision, resetProjectChatDecisions } from './project-chat-decision';
import { startRemoteStatusSync } from './remoteStatusSync';
import { clearAgentActivity, markAgentOutput } from './taskStatus';

vi.mock('../lib/ipc', () => ({ fireAndForget: vi.fn(), invoke: vi.fn() }));

let stop: (() => void) | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  setStore(
    'tasks',
    reconcile({
      task: {
        id: 'task',
        name: 'Task',
        projectId: 'project',
        branchName: 'task/test',
        worktreePath: '/tmp/task',
        agentIds: ['agent', 'other'],
        shellAgentIds: [],
        notes: '',
        lastPrompt: '',
        gitIsolation: 'worktree',
      },
    }),
  );
  setStore('agents', reconcile({}));
  for (const id of ['agent', 'other']) {
    setStore('agents', id, {
      id,
      taskId: 'task',
      def: {
        id: 'claude',
        name: 'Claude',
        command: 'claude',
        args: [],
        resume_args: [],
        skip_permissions_args: [],
        description: '',
      },
      resumed: false,
      status: 'running',
      exitCode: null,
      signal: null,
      lastOutput: [],
      generation: 0,
    });
  }
  setStore('taskOrder', ['task']);
  setStore('collapsedTaskOrder', []);
  setStore('activeTaskId', null);
  setStore('remoteAccess', 'enabled', true);
});

afterEach(() => {
  stop?.();
  stop = undefined;
  clearAgentActivity('agent');
  clearAgentActivity('other');
  removePrChecks('task');
  for (const pr of getTaskExtraPrs('task')) removePrChecks(extraPrWatchId('task', pr.url));
  setTaskExtraPrs('task', []);
  markPrimaryPrClosed('task', undefined);
  setStore('projects', []);
  vi.useRealTimers();
});

function expectAttention(attention: string): void {
  expect(fireAndForget).toHaveBeenLastCalledWith(
    IPC.Remote_UpdateTaskStatus,
    expect.objectContaining({ statuses: { task: attention } }),
  );
}

it.each(['active', 'review', 'error'] as const)(
  'publishes waiting hooks immediately over %s and restores it after the answer',
  (attention) => {
    applyAgentHookEvent({
      agentId: 'agent',
      taskId: 'task',
      state: 'working',
      event: 'UserPromptSubmit',
      at: Date.now(),
    });
    if (attention === 'review') setStore('tasks', 'task', 'needsReview', true);
    if (attention === 'error') setStore('agents', 'other', { status: 'exited', exitCode: 1 });
    stop = startRemoteStatusSync();
    expectAttention(attention);

    applyAgentHookEvent({
      agentId: 'agent',
      taskId: 'task',
      state: 'waiting',
      event: 'PermissionRequest',
      at: Date.now(),
    });
    expectAttention('needs_input');

    applyAgentHookEvent({
      agentId: 'agent',
      taskId: 'task',
      state: 'working',
      event: 'PostToolUse',
      at: Date.now(),
    });
    expectAttention(attention);
  },
);

it('syncs an existing terminal question in a collapsed review task when phone access starts', () => {
  setStore('tasks', 'task', { needsReview: true, collapsed: true });
  setStore('taskOrder', []);
  setStore('collapsedTaskOrder', ['task']);
  setStore('remoteAccess', 'enabled', false);
  markAgentOutput('agent', new TextEncoder().encode('Continue? [Y/n]'), 'task');
  stop = startRemoteStatusSync();
  expect(fireAndForget).not.toHaveBeenCalled();

  setStore('remoteAccess', 'enabled', true);
  expectAttention('needs_input');

  markAgentOutput('agent', new TextEncoder().encode('\r\n❯\r\n'), 'task');
  expectAttention('review');
});

it('tells the phone which tasks wait to be resumed', () => {
  const suspended = () => {
    const [, payload] = vi.mocked(fireAndForget).mock.lastCall ?? [];
    return (payload as { contexts: Record<string, { suspended?: unknown }> }).contexts.task
      .suspended;
  };
  stop = startRemoteStatusSync();
  expect(suspended()).toBe(false);

  for (const id of ['agent', 'other']) {
    setStore('agents', id, { status: 'exited', signal: 'suspended' });
  }
  expect(suspended()).toBe(true);
  expectAttention('idle');

  // One resumed agent is enough for the task to have a process again.
  setStore('agents', 'other', { status: 'running', signal: null });
  expect(suspended()).toBe(false);
});

function lastCi(): unknown {
  const [, payload] = vi.mocked(fireAndForget).mock.lastCall ?? [];
  return (payload as { contexts: Record<string, { ci?: unknown }> }).contexts.task.ci;
}

it('publishes the PR check status, and drops it once the PR merges or has no checks', () => {
  const checks: PrChecksState = {
    overall: 'failure',
    passing: 1,
    pending: 0,
    failing: 1,
    checks: [],
    checkedAt: '2026-10-10T00:00:00Z',
  };
  setStore('tasks', 'task', 'prUrl', 'https://github.com/o/r/pull/1');
  stop = startRemoteStatusSync();
  expect(lastCi()).toBeUndefined();

  setPrChecks('task', checks);
  expect(lastCi()).toBe('failure');

  const green = {
    ...checks,
    overall: 'success' as const,
    failing: 0,
    mergeable: 'MERGEABLE' as const,
  };
  setPrChecks('task', { ...green, mergeStateStatus: 'CLEAN' });
  expect(lastCi()).toBe('success');

  setStore('taskGitStatus', 'task', {
    current_branch: 'task/test',
    base_branch: 'main',
    has_committed_changes: true,
    has_uncommitted_changes: false,
    head_sha: 'local',
    refreshedAt: Date.now(),
  });
  setPrChecks('task', {
    ...green,
    mergeStateStatus: 'CLEAN',
    headRefName: 'task/test',
    headSha: 'remote',
  });
  expect(lastCi()).toBeUndefined();
  expect(vi.mocked(fireAndForget).mock.lastCall?.[1]).toMatchObject({
    contexts: {
      task: { lane: 'needs', pr: { kind: 'blocked', label: 'Local branch differs from PR' } },
    },
  });
  setStore('taskGitStatus', reconcile({}));

  // The phone reads success as "Ready to merge", which a branch behind its base is not.
  setPrChecks('task', { ...green, mergeStateStatus: 'BEHIND' });
  expect(lastCi()).toBeUndefined();

  setPrChecks('task', { ...checks, overall: 'none' });
  expect(lastCi()).toBeUndefined();

  setPrChecks('task', { ...checks, overall: 'success', merged: true });
  expect(lastCi()).toBeUndefined();
});

it('publishes the board lane so the phone groups tasks like the desktop board', () => {
  const lastLane = () => {
    const [, payload] = vi.mocked(fireAndForget).mock.lastCall ?? [];
    return (payload as { contexts: Record<string, { lane?: unknown }> }).contexts.task.lane;
  };
  stop = startRemoteStatusSync();
  expect(lastLane()).toBe('stopped');

  setStore('tasks', 'task', 'prUrl', 'https://github.com/o/r/pull/1');
  expect(lastLane()).toBe('pr');

  setStore('tasks', 'task', 'collapsed', true);
  expect(lastLane()).toBe('snoozed');
});

it('publishes the PR row of the PR that most needs attention', () => {
  const lastPr = () => {
    const [, payload] = vi.mocked(fireAndForget).mock.lastCall ?? [];
    return (payload as { contexts: Record<string, { pr?: unknown }> }).contexts.task.pr;
  };
  const extra = 'https://github.com/o/lib/pull/3';
  setStore('tasks', 'task', 'prUrl', 'https://github.com/o/r/pull/1');
  setPrChecks('task', {
    overall: 'none',
    merged: true,
    passing: 0,
    pending: 0,
    failing: 0,
    checks: [],
    checkedAt: '2026-10-10T00:00:00Z',
  });
  setTaskExtraPrs('task', [{ url: extra, repo: 'lib' }]);
  setPrChecks(extraPrWatchId('task', extra), {
    overall: 'failure',
    passing: 0,
    pending: 0,
    failing: 1,
    checks: [],
    checkedAt: '2026-10-10T00:00:00Z',
  });
  stop = startRemoteStatusSync();
  expect(lastPr()).toEqual({ url: extra, label: 'CI failed', kind: 'failed' });
});

it('still links its own PR once that closed unmerged, without a status', () => {
  const url = 'https://github.com/o/r/pull/1';
  setStore('tasks', 'task', 'prUrl', url);
  // Babysit can outlive the PR while another repository's PRs cannot be listed.
  setStore('tasks', 'task', 'prBabysit', { attempts: 0 });
  markPrimaryPrClosed('task', url);
  stop = startRemoteStatusSync();
  const [, payload] = vi.mocked(fireAndForget).mock.lastCall ?? [];
  expect((payload as { contexts: Record<string, { pr?: unknown }> }).contexts.task.pr).toEqual({
    url,
  });
});

it('publishes the PR row and project icon the board card shows', () => {
  const lastContext = () => {
    const [, payload] = vi.mocked(fireAndForget).mock.lastCall ?? [];
    return (payload as { contexts: Record<string, { pr?: unknown; projectIcon?: unknown }> })
      .contexts.task;
  };
  setStore('projects', [
    { id: 'project', name: 'App', path: '/tmp', color: '#fff', icon: 'rocket' },
  ]);
  stop = startRemoteStatusSync();
  expect(lastContext().projectIcon).toBe('rocket');
  expect(lastContext().pr).toBeUndefined();

  const url = 'https://github.com/o/r/pull/1';
  setStore('tasks', 'task', 'prUrl', url);
  expect(lastContext().pr).toEqual({ url });

  setPrChecks('task', {
    overall: 'failure',
    passing: 0,
    pending: 0,
    failing: 1,
    checks: [],
    checkedAt: '2026-10-10T00:00:00Z',
  });
  setStore('tasks', 'task', 'prBabysit', { attempts: 0 });
  expect(lastContext().pr).toEqual({ url, label: 'CI failed', kind: 'failed', babysit: true });
});

it('describes each project’s Project chat for the phone, apart from the board', () => {
  const lastPayload = () =>
    (vi.mocked(fireAndForget).mock.lastCall?.[1] ?? {}) as {
      statuses: Record<string, string>;
      contexts: Record<string, Record<string, unknown>>;
    };
  setStore('projects', [
    { id: 'project', name: 'App', path: '/tmp', color: '#fff', icon: 'rocket' },
    { id: 'docs', name: 'Notes', path: '/tmp/notes', color: '#000', kind: 'document' },
  ]);
  stop = startRemoteStatusSync();
  // No Project chat yet: nothing to describe.
  expect(Object.keys(lastPayload().contexts)).toEqual(['task']);

  setStore('tasks', 'kanban-agent-project', {
    id: 'kanban-agent-project',
    name: 'App',
    projectId: 'project',
    branchName: '',
    worktreePath: '/tmp',
    agentIds: ['agent'],
    shellAgentIds: [],
    notes: '',
    lastPrompt: '',
    gitIsolation: 'none',
  });
  setStore('tasks', 'doc-agent-docs', {
    id: 'doc-agent-docs',
    name: 'Notes',
    projectId: 'docs',
    branchName: '',
    worktreePath: '/tmp/notes',
    agentIds: [],
    shellAgentIds: [],
    notes: '',
    lastPrompt: '',
    gitIsolation: 'none',
  });
  setStore('projects', 0, 'projectChatOutbox', [
    { id: 'm1', kind: 'phone', text: 'Hi', createdAt: '2026-12-08T10:00:00.000Z' },
  ]);
  vi.advanceTimersByTime(2000);
  const { statuses, contexts } = lastPayload();
  expect(Object.keys(contexts).sort()).toEqual(['kanban-agent-project', 'task']);
  expect(statuses['kanban-agent-project']).toBeDefined();
  expect(contexts['kanban-agent-project']).toMatchObject({
    taskName: 'Project chat',
    projectName: 'App',
    projectIcon: 'rocket',
    agentName: 'Claude',
    waiting: 1,
    waitReason: expect.stringContaining('Project chat is not open on your computer.'),
    threads: {
      needYou: 0,
      others: 'Nothing needs you',
      groups: [{ name: 'Idle', threads: [{ taskId: 'task' }] }],
    },
  });
  // Not on the board, so it has no lane.
  expect(contexts['kanban-agent-project'].lane).toBeUndefined();
});

it('previews the last line Project chat wrote when it runs as a native chat', () => {
  const chatId = 'kanban-agent-project';
  setStore('projects', [{ id: 'project', name: 'App', path: '/tmp', color: '#fff' }]);
  setStore('tasks', chatId, {
    id: chatId,
    name: 'App',
    projectId: 'project',
    branchName: '',
    worktreePath: '/tmp',
    agentIds: [chatId],
    shellAgentIds: [],
    notes: '',
    lastPrompt: 'Plan the release',
    promptHistory: [{ text: 'Plan the release', sentAt: Date.now() }],
    gitIsolation: 'none',
    mainAgentView: 'chat',
  });
  setStore('agents', chatId, {
    ...store.agents.agent,
    id: chatId,
    taskId: chatId,
    def: { ...store.agents.agent.def, id: 'claude-code' },
    chatState: {
      status: 'ready',
      requests: [],
      items: [
        { id: '1', kind: 'user', text: 'Plan the release' },
        { id: '2', kind: 'assistant', text: 'Two tasks are left.\n\nThe docs go first.' },
      ],
    },
  });
  // A native chat writes nothing to a terminal; an earlier terminal's output is stale.
  markAgentOutput(chatId, new TextEncoder().encode('old terminal line\r\n'), chatId);
  stop = startRemoteStatusSync();
  const { contexts } = vi.mocked(fireAndForget).mock.lastCall?.[1] as {
    contexts: Record<string, { lastLine: string }>;
  };
  expect(contexts[chatId].lastLine).toBe('The docs go first.');
});

it('lists a Project chat on the phone only while it is in use', () => {
  vi.setSystemTime(new Date('2026-12-10T12:00:00.000Z'));
  const contextIds = () =>
    Object.keys(
      (
        (vi.mocked(fireAndForget).mock.lastCall?.[1] ?? {}) as {
          contexts: Record<string, unknown>;
        }
      ).contexts ?? {},
    ).sort();
  setStore('projects', [{ id: 'project', name: 'App', path: '/tmp', color: '#fff' }]);
  // Kept running since it was last used two days ago.
  setStore('tasks', 'kanban-agent-project', {
    id: 'kanban-agent-project',
    name: 'App',
    projectId: 'project',
    branchName: '',
    worktreePath: '/tmp',
    agentIds: ['other'],
    shellAgentIds: [],
    notes: '',
    lastPrompt: 'Plan the release',
    promptHistory: [{ text: 'Plan the release', sentAt: Date.parse('2026-12-08T12:00:00.000Z') }],
    gitIsolation: 'none',
  });
  stop = startRemoteStatusSync();
  expect(contextIds()).toEqual(['task']);

  // A message waits for it.
  setStore('projects', 0, 'projectChatOutbox', [
    { id: 'm1', kind: 'phone', text: 'Hi', createdAt: '2026-12-10T11:00:00.000Z' },
  ]);
  vi.advanceTimersByTime(2000);
  expect(contextIds()).toEqual(['kanban-agent-project', 'task']);
  setStore('projects', 0, 'projectChatOutbox', undefined);
  vi.advanceTimersByTime(2000);
  expect(contextIds()).toEqual(['task']);

  // Messaged within the last day, and gone again a day after.
  setStore('tasks', 'kanban-agent-project', 'promptHistory', [
    { text: 'What is left?', sentAt: Date.parse('2026-12-10T12:00:04.000Z') },
  ]);
  vi.advanceTimersByTime(2000);
  expect(contextIds()).toEqual(['kanban-agent-project', 'task']);
  vi.setSystemTime(new Date('2026-12-11T12:00:04.000Z'));
  vi.advanceTimersByTime(2000);
  expect(contextIds()).toEqual(['task']);

  // It asks the user something.
  applyAgentHookEvent({
    agentId: 'other',
    taskId: 'kanban-agent-project',
    state: 'waiting',
    event: 'PermissionRequest',
    at: Date.now(),
  });
  vi.advanceTimersByTime(2000);
  expect(contextIds()).toEqual(['kanban-agent-project', 'task']);
});

it('lists a Project chat that flagged a decision as needing input, with its question', () => {
  setStore('projects', [{ id: 'project', name: 'App', path: '/tmp', color: '#fff' }]);
  setStore('tasks', 'kanban-agent-project', {
    id: 'kanban-agent-project',
    name: 'App',
    projectId: 'project',
    branchName: '',
    worktreePath: '/tmp',
    agentIds: ['other'],
    shellAgentIds: [],
    notes: '',
    lastPrompt: '',
    gitIsolation: 'none',
  });
  flagProjectChatDecision('kanban-agent-project', { question: 'Ship the `API` first?' });
  stop = startRemoteStatusSync();
  const { statuses, contexts } = vi.mocked(fireAndForget).mock.lastCall?.[1] as {
    statuses: Record<string, string>;
    contexts: Record<string, { lastLine: string }>;
  };
  expect(statuses['kanban-agent-project']).toBe('needs_input');
  expect(contexts['kanban-agent-project'].lastLine).toBe('Ship the API first?');
  resetProjectChatDecisions();
});
