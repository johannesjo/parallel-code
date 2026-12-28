import { describe, it, expect } from 'vitest';
import { setStore } from './core';
import { persistedSnapshot } from './autosave';
import type { Task } from './types';

it('notes a message waiting for Project chat, but not its images, which never change', () => {
  const data = 'TUFSSw==';
  const project = { id: 'p1', name: 'Acme', path: '/acme', color: '#fff' };
  const waiting = (count: number, held?: true) =>
    setStore('projects', [
      {
        ...project,
        projectChatOutbox: [
          {
            id: 'm1',
            kind: 'typed',
            text: 'Fix this',
            images: Array.from({ length: count }, () => ({
              name: 'shot.png',
              mediaType: 'image/png' as const,
              data,
            })),
            ...(held && { held }),
            createdAt: '2026-12-22T10:00:00.000Z',
          },
        ],
      },
    ]);
  try {
    waiting(1);
    const one = persistedSnapshot();
    expect(one).toContain('Fix this');
    expect(one).not.toContain(data);
    waiting(2);
    expect(persistedSnapshot()).not.toBe(one);
    waiting(1, true);
    expect(persistedSnapshot()).not.toBe(one);
  } finally {
    setStore('projects', []);
  }
});

describe('autosave snapshot includes new-task-default fields', () => {
  it('preferUiMode changes the snapshot', () => {
    setStore('preferUiMode', false);
    const before = persistedSnapshot();
    setStore('preferUiMode', true);
    try {
      expect(persistedSnapshot()).not.toBe(before);
    } finally {
      setStore('preferUiMode', false);
    }
  });

  it('showChatToolCalls changes the snapshot', () => {
    setStore('showChatToolCalls', false);
    const before = persistedSnapshot();
    setStore('showChatToolCalls', true);
    try {
      expect(persistedSnapshot()).not.toBe(before);
    } finally {
      setStore('showChatToolCalls', false);
    }
  });

  it('a remembered reasoning level changes the snapshot', () => {
    setStore('askCodeEffort', {});
    const before = persistedSnapshot();
    setStore('askCodeEffort', 'codex', 'high');
    try {
      expect(persistedSnapshot()).not.toBe(before);
    } finally {
      setStore('askCodeEffort', 'codex', undefined);
    }
  });

  it('mcpOrchestrationEnabled changes the snapshot', () => {
    setStore('mcpOrchestrationEnabled', true);
    const before = persistedSnapshot();
    setStore('mcpOrchestrationEnabled', false);
    expect(persistedSnapshot()).not.toBe(before);
    setStore('mcpOrchestrationEnabled', true);
  });

  it('defaultSkipPermissions changes the snapshot', () => {
    setStore('defaultSkipPermissions', false);
    const before = persistedSnapshot();
    setStore('defaultSkipPermissions', true);
    const after = persistedSnapshot();
    expect(before).not.toBe(after);
    setStore('defaultSkipPermissions', false);
  });

  it('canvasOwnershipBadges changes the snapshot', () => {
    setStore('canvasOwnershipBadges', true);
    const before = persistedSnapshot();
    setStore('canvasOwnershipBadges', false);
    expect(persistedSnapshot()).not.toBe(before);
    setStore('canvasOwnershipBadges', true);
  });

  it('finishReview changes the snapshot', () => {
    setStore('finishReview', true);
    const before = persistedSnapshot();
    setStore('finishReview', false);
    expect(persistedSnapshot()).not.toBe(before);
    setStore('finishReview', true);
  });

  it('resumeAgentsOnLaunch changes the snapshot', () => {
    setStore('resumeAgentsOnLaunch', true);
    const before = persistedSnapshot();
    setStore('resumeAgentsOnLaunch', false);
    expect(persistedSnapshot()).not.toBe(before);
    setStore('resumeAgentsOnLaunch', true);
  });

  it('showUsageAsUsed changes the snapshot', () => {
    setStore('showUsageAsUsed', false);
    const before = persistedSnapshot();
    setStore('showUsageAsUsed', true);
    expect(persistedSnapshot()).not.toBe(before);
    setStore('showUsageAsUsed', false);
  });

  it('modelTaskNames changes the snapshot', () => {
    setStore('modelTaskNames', false);
    const before = persistedSnapshot();
    setStore('modelTaskNames', true);
    expect(persistedSnapshot()).not.toBe(before);
    setStore('modelTaskNames', false);
  });

  it('autoBabysit changes the snapshot', () => {
    setStore('autoBabysit', false);
    const before = persistedSnapshot();
    setStore('autoBabysit', true);
    expect(persistedSnapshot()).not.toBe(before);
    setStore('autoBabysit', false);
  });

  it('defaultPropagateSkipPermissions changes the snapshot', () => {
    setStore('defaultPropagateSkipPermissions', false);
    const before = persistedSnapshot();
    setStore('defaultPropagateSkipPermissions', true);
    const after = persistedSnapshot();
    expect(before).not.toBe(after);
    setStore('defaultPropagateSkipPermissions', false);
  });

  it('a hidden task side column changes the snapshot', () => {
    setStore('taskSideCollapsed', false);
    const before = persistedSnapshot();
    setStore('taskSideCollapsed', true);
    try {
      expect(persistedSnapshot()).not.toBe(before);
    } finally {
      setStore('taskSideCollapsed', false);
    }
  });

  it('terminalScreenReaderMode changes the snapshot', () => {
    setStore('terminalScreenReaderMode', false);
    const before = persistedSnapshot();
    setStore('terminalScreenReaderMode', true);
    const after = persistedSnapshot();
    expect(before).not.toBe(after);
    setStore('terminalScreenReaderMode', false);
  });

  // Their setters do not save; without autosave a crash would lose the change.
  it.each([
    ['activeCustomThemeId', 'theme-a', 'theme-b'],
    ['showPromptInput', false, true],
    ['shellLayoutOverride', null, 'grid'],
    ['fontSmoothing', false, true],
    ['verboseLogging', false, true],
    ['dockerImage', 'image-a', 'image-b'],
    ['askCodeProvider', 'claude', 'codex'],
    ['askCodeModel', 'model-a', 'model-b'],
    ['documentFullWidth', false, true],
  ] as const)('%s changes the snapshot', (key, from, to) => {
    const set = setStore as (key: string, value: unknown) => void;
    set(key, from);
    const before = persistedSnapshot();
    set(key, to);
    try {
      expect(persistedSnapshot()).not.toBe(before);
    } finally {
      set(key, from);
    }
  });

  it('a Super Productivity or cloud session link changes the snapshot', () => {
    // Links are made in the background (first focus, title sync); if they were
    // left out, a crash before the next unrelated save would lose the link and
    // the next focus would create a duplicate task over there.
    const taskId = 'autosave-sp-task';
    setStore('tasks', taskId, {
      id: taskId,
      name: taskId,
      projectId: 'p1',
      branchName: 'task/sp',
      worktreePath: '/tmp/autosave-sp-task',
      agentIds: [],
      shellAgentIds: [],
      notes: '',
      lastPrompt: '',
      gitIsolation: 'worktree',
    } as Task);
    setStore('taskOrder', (order) => [...order, taskId]);
    try {
      const before = persistedSnapshot();
      setStore('tasks', taskId, 'superProductivity', { taskId: 'sp-1', syncedTitle: 'x' });
      const linked = persistedSnapshot();
      expect(linked).not.toBe(before);
      setStore('tasks', taskId, 'superProductivity', 'syncedTitle', 'y');
      const synced = persistedSnapshot();
      expect(synced).not.toBe(linked);
      // A cloud session link is made in the background as well.
      setStore('tasks', taskId, 'cloudSessionId', 'session-1');
      expect(persistedSnapshot()).not.toBe(synced);
    } finally {
      setStore('taskOrder', (order) => order.filter((id) => id !== taskId));
      setStore('tasks', taskId, undefined as unknown as Task);
    }
  });

  it('branch adoption banner fields change the snapshot', () => {
    // Dismissing the adoption banner touches only these fields — if they ever
    // drop out of the snapshot, the dismissal survives until the next unrelated
    // change and then silently never persists on its own.
    const taskId = 'autosave-banner-task';
    const task: Task = {
      id: taskId,
      name: taskId,
      projectId: 'p1',
      branchName: 'feature/adopted',
      worktreePath: '/tmp/autosave-banner-task',
      agentIds: [],
      shellAgentIds: [],
      notes: '',
      lastPrompt: '',
      gitIsolation: 'worktree',
    };
    setStore('tasks', taskId, task);
    setStore('taskOrder', (order) => [...order, taskId]);
    try {
      const before = persistedSnapshot();
      setStore('tasks', taskId, 'branchAdoptedFrom', 'task/original');
      const afterAdopt = persistedSnapshot();
      expect(afterAdopt).not.toBe(before);

      setStore('tasks', taskId, 'branchAdoptedFrom', undefined);
      setStore('tasks', taskId, 'branchOfferDismissed', 'feature/adopted');
      const afterDismiss = persistedSnapshot();
      expect(afterDismiss).not.toBe(before);
      expect(afterDismiss).not.toBe(afterAdopt);
    } finally {
      setStore('taskOrder', (order) => order.filter((id) => id !== taskId));
      setStore('tasks', taskId, undefined as unknown as Task);
    }
  });

  it.each([
    'promptDraft',
    'browserUrl',
    'promptHistory',
    'autoMergeChildren',
    'autoSendChildUpdates',
    'propagateSkipPermissions',
    'maxConcurrentTasks',
    'snoozedUntil',
    'snoozedUntilCi',
    'reviewModel',
    'worktreePath',
  ] as const)('%s changes the snapshot', (field) => {
    const taskId = 'autosave-draft-task';
    const task: Task = {
      id: taskId,
      name: taskId,
      projectId: 'p1',
      branchName: 'feature/draft',
      worktreePath: '/tmp/autosave-draft-task',
      agentIds: [],
      shellAgentIds: [],
      notes: '',
      lastPrompt: '',
      gitIsolation: 'worktree',
    };
    setStore('tasks', taskId, task);
    setStore('taskOrder', (order) => [...order, taskId]);
    try {
      const before = persistedSnapshot();
      if (field === 'promptHistory') {
        setStore('tasks', taskId, 'promptHistory', [{ text: 'Repeated prompt', sentAt: 1 }]);
      } else if (field === 'reviewModel') {
        setStore('tasks', taskId, 'reviewModel', { provider: 'claude', model: 'opus' });
      } else if (field === 'maxConcurrentTasks' || field === 'snoozedUntil') {
        setStore('tasks', taskId, field, 5);
      } else if (
        field === 'autoMergeChildren' ||
        field === 'autoSendChildUpdates' ||
        field === 'propagateSkipPermissions' ||
        field === 'snoozedUntilCi'
      ) {
        setStore('tasks', taskId, field, true);
      } else {
        setStore('tasks', taskId, field, 'changed persisted value');
      }
      expect(persistedSnapshot()).not.toBe(before);
    } finally {
      setStore('taskOrder', (order) => order.filter((id) => id !== taskId));
      setStore('tasks', taskId, undefined as unknown as Task);
    }
  });
});

describe('autosave snapshot covers how a task is shown', () => {
  // Each of these writes nothing else: missing from the snapshot, it is saved
  // only when something unrelated changes, and lost if the app does not close cleanly.
  it.each<[string, (taskId: string) => void]>([
    ['switching the main agent to chat', (id) => setStore('tasks', id, 'mainAgentView', 'chat')],
    ['selecting another agent', (id) => setStore('tasks', id, 'selectedAgentId', 'agent-2')],
    ['adding a shell', (id) => setStore('tasks', id, 'shellAgentIds', ['shell-1'])],
    ['handing the agent to a Codex chat', (id) => setStore('tasks', id, 'codexChatThreadId', 't1')],
    [
      'handing the agent to a Claude chat',
      (id) => setStore('tasks', id, 'claudeChatSessionId', 's1'),
    ],
    ['showing its agents as tabs', (id) => setStore('tasks', id, 'aiTerminalLayout', 'tabs')],
    ['suspending its worktree', (id) => setStore('tasks', id, 'worktreeSuspended', true)],
    ['finding its pull request', (id) => setStore('tasks', id, 'prUrl', 'https://x/pull/1')],
    [
      'sending review feedback to its agent',
      (id) => setStore('tasks', id, 'prFollowUp', { sentFeedback: ['PRRC_1'], rounds: 1 }),
    ],
    ['switching its canvas tab', (id) => setStore('tasks', id, 'canvasActiveTab', 'graph')],
    [
      'handing it to Project chat',
      (id) => setStore('tasks', id, 'handedToTaskId', 'kanban-agent-p1'),
    ],
  ])('%s changes the snapshot', (_, change) => {
    const taskId = 'autosave-view-task';
    const task: Task = {
      id: taskId,
      name: taskId,
      projectId: 'p1',
      branchName: 'feature/view',
      worktreePath: '/tmp/autosave-view-task',
      agentIds: ['agent-1', 'agent-2'],
      shellAgentIds: [],
      notes: '',
      lastPrompt: '',
      gitIsolation: 'worktree',
    };
    setStore('tasks', taskId, task);
    setStore('taskOrder', (order) => [...order, taskId]);
    try {
      const before = persistedSnapshot();
      change(taskId);
      expect(persistedSnapshot()).not.toBe(before);
    } finally {
      setStore('taskOrder', (order) => order.filter((id) => id !== taskId));
      setStore('tasks', taskId, undefined as unknown as Task);
    }
  });
});

describe('autosave snapshot covers visualizations', () => {
  it('an added page, a given permission and the page shown each change the snapshot', () => {
    setStore({ visualizations: [], activeVisualizationId: null });
    const empty = persistedSnapshot();
    setStore('visualizations', [{ id: 'v1', name: 'Farm', html: '<p>farm</p>' }]);
    try {
      const added = persistedSnapshot();
      expect(added).not.toBe(empty);
      // Granting writes nothing else, so without it here the permission would not be saved.
      setStore('visualizations', 0, 'grantedDigest', 'abc123');
      const granted = persistedSnapshot();
      expect(granted).not.toBe(added);
      setStore('activeVisualizationId', 'v1');
      expect(persistedSnapshot()).not.toBe(granted);
    } finally {
      setStore({ visualizations: [], activeVisualizationId: null });
    }
  });
});
