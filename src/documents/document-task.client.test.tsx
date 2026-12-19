import { afterEach, describe, expect, it, vi } from 'vitest';
import { produce } from 'solid-js/store';
import { setStore, store } from '../store/core';
import { closeAgentInTask, markAgentExited, restartAgent } from '../store/agents';
import { applyAgentHookEvent, clearAgentHookStatus } from '../store/agentHookStatus';
import { createAgentRecord } from '../store/tasks';
import { clearAgentActivity, markAgentSpawned } from '../store/taskStatus';
import { clearNotification } from '../store/notification';
import type { AgentDef } from '../ipc/types';
import type { Project, Task } from '../store/types';
import {
  adoptTaskForDocument,
  agentFilePath,
  documentTaskFor,
  hasQueuedDocumentPrompt,
  isDocumentTaskWaiting,
  projectContainingDocument,
  sendToDocumentTask,
  startTaskForDocument,
  takeBackDocumentPrompt,
  usableTasks,
} from './document-task';
import { resetWorkspaceUi, setRailTab, workspaceUi } from './workspace-ui';

const { sendPrompt } = vi.hoisted(() => ({ sendPrompt: vi.fn(() => Promise.resolve()) }));

vi.mock('../store/tasks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../store/tasks')>()),
  sendPrompt,
}));
vi.mock('../lib/ipc', () => ({
  invoke: vi.fn(() => Promise.resolve()),
  Channel: class {
    dispose() {}
  },
}));

const codex: AgentDef = {
  id: 'codex',
  name: 'Codex',
  command: 'codex',
  args: [],
  resume_args: [],
  skip_permissions_args: [],
  description: '',
};

const project: Project = {
  id: 'docs',
  name: 'Docs',
  path: '/projects/docs/',
  color: '',
  kind: 'document',
  documentPath: 'notes.md',
  documentTaskId: 't1',
};

function installTask(overrides: Partial<Task> = {}): void {
  const agent = createAgentRecord({ id: 'a1', taskId: 't1', def: { ...codex } });
  const task: Task = {
    id: 't1',
    name: 'Plan weather app',
    projectId: 'code',
    branchName: 'task/t1',
    worktreePath: '/projects/code',
    agentIds: ['a1'],
    shellAgentIds: [],
    notes: '',
    lastPrompt: '',
    gitIsolation: 'worktree',
    ...overrides,
  };
  setStore({
    projects: [project],
    agents: { a1: agent },
    tasks: { t1: task },
    taskOrder: ['t1'],
  });
}

afterEach(() => {
  clearAgentActivity('a1');
  clearAgentHookStatus('a1');
  setStore({ projects: [], tasks: {}, agents: {}, taskOrder: [], collapsedTaskOrder: [] });
  resetWorkspaceUi();
  vi.clearAllMocks();
});

it('keeps a quick edit as soon as its request is accepted, even during a slow save', async () => {
  installTask();
  setStore('projects', 0, 'quickEditTransient', true);
  const pending = sendToDocumentTask(store.projects[0], 'Explain', {
    beforeDelivery: async () => {},
  });
  expect.soft(sendPrompt).not.toHaveBeenCalled();
  expect.soft(store.projects[0].quickEditTransient).toBeUndefined();
  await pending;
  expect(sendPrompt).toHaveBeenCalledOnce();
});

describe('documentTaskFor', () => {
  it('finds the open task and treats a closed, archived or missing one as unset', () => {
    installTask();
    expect(documentTaskFor(project)?.id).toBe('t1');

    setStore('tasks', 't1', 'collapsed', true);
    expect(documentTaskFor(project)).toBeUndefined();

    setStore('tasks', 't1', 'collapsed', false);
    setStore(
      produce((s) => {
        delete s.tasks.t1;
      }),
    );
    expect(documentTaskFor(project)).toBeUndefined();
    expect(documentTaskFor({})).toBeUndefined();
  });

  it('lists open tasks with an agent, leaving out archived ones', () => {
    installTask();
    expect(usableTasks().map((t) => t.id)).toEqual(['t1']);
    setStore('tasks', 't1', 'collapsed', true);
    expect(usableTasks()).toEqual([]);
  });
});

describe('agentFilePath', () => {
  it('names the absolute path in the project, or the original file of a quick edit', () => {
    expect(agentFilePath(project, 'docs/notes.md')).toBe('/projects/docs/docs/notes.md');
    expect(
      agentFilePath(
        { ...project, quickEditSource: '/home/me/README.md', path: '/data/copy' },
        'README.md',
      ),
    ).toBe('/home/me/README.md');
  });
});

describe('sendToDocumentTask', () => {
  it('waits for terminal input to clear, including input typed while the agent was busy', async () => {
    installTask({ terminalInputPending: true });
    await sendToDocumentTask(project, 'First');
    expect(sendPrompt).not.toHaveBeenCalled();
    setStore('tasks', 't1', 'terminalInputPending', undefined);
    expect(sendPrompt).toHaveBeenCalledTimes(1);
    await Promise.resolve();

    markAgentSpawned('a1');
    await sendToDocumentTask(project, 'Second');
    setStore('tasks', 't1', 'terminalInputPending', true);
    clearAgentActivity('a1');
    expect(sendPrompt).toHaveBeenCalledTimes(1);
    setStore('tasks', 't1', 'terminalInputPending', undefined);
    expect(sendPrompt).toHaveBeenCalledTimes(2);
  });

  it.each(['resume', 'resume --last'])(
    'returns a prompt after an unverified restart (%s)',
    async (resume) => {
      installTask();
      setStore('agents', 'a1', 'def', { ...codex, resume_args: resume.split(' ') });
      markAgentSpawned('a1');
      const onTakenBack = vi.fn();
      await sendToDocumentTask(project, 'Check this', { onTakenBack });
      markAgentExited('a1', { exit_code: 1, signal: null, last_output: [] });
      restartAgent('a1', true);
      clearAgentActivity('a1');
      expect(sendPrompt).not.toHaveBeenCalled();
      expect(hasQueuedDocumentPrompt(store.tasks.t1)).toBe(false);
      expect(onTakenBack).toHaveBeenCalledTimes(1);
    },
  );

  it('waits through startup when resuming the queued session', async () => {
    installTask({ agentSessionIds: { a1: '0199a5c2-7d1e-7f3a-9b2c-4e5f6a7b8c9d' } });
    markAgentExited('a1', { exit_code: 1, signal: null, last_output: [] });
    await sendToDocumentTask(project, 'Check this');
    restartAgent('a1', true);
    expect(sendPrompt).not.toHaveBeenCalled();
    clearAgentActivity('a1');
    expect(sendPrompt).toHaveBeenCalledTimes(1);
  });

  it('returns a terminal prompt when the same pane opens a separate chat', async () => {
    installTask();
    setStore('agents', 'a1', 'def', { ...codex, id: 'claude-code', command: 'claude' });
    markAgentSpawned('a1');
    const onTakenBack = vi.fn();
    await sendToDocumentTask(project, 'For the terminal', { onTakenBack });
    setStore('tasks', 't1', 'mainAgentView', 'chat');
    expect(onTakenBack).toHaveBeenCalledOnce();
    expect(sendPrompt).not.toHaveBeenCalled();
  });

  it.each(['codex', 'claude-code'])(
    'returns a queued prompt on changing %s chat threads',
    async (id) => {
      const key = id === 'codex' ? 'codexChatThreadId' : 'claudeChatSessionId';
      installTask({ mainAgentView: 'chat', [key]: 'one' });
      setStore('agents', 'a1', 'def', { ...codex, id });
      const onTakenBack = vi.fn();
      await sendToDocumentTask(project, 'For the first thread', { onTakenBack });
      expect(hasQueuedDocumentPrompt(store.tasks.t1)).toBe(true);
      setStore('tasks', 't1', key, 'two');
      expect(onTakenBack).toHaveBeenCalledOnce();
      expect(sendPrompt).not.toHaveBeenCalled();
    },
  );

  it('returns a queued prompt when the pane changes conversation', async () => {
    installTask();
    markAgentSpawned('a1');
    const onTakenBack = vi.fn();
    await sendToDocumentTask(project, 'Check this', { onTakenBack });
    setStore('tasks', 't1', 'agentSessionIds', { a1: 'different' });
    clearAgentActivity('a1');
    expect(onTakenBack).toHaveBeenCalledTimes(1);
    expect(sendPrompt).not.toHaveBeenCalled();
  });

  it('hands back a prompt when its agent is removed from a task with another pane', async () => {
    installTask({ agentIds: ['a1', 'other'] });
    setStore('agents', 'other', createAgentRecord({ id: 'other', taskId: 't1', def: codex }));
    markAgentSpawned('a1');
    const onTakenBack = vi.fn();
    await sendToDocumentTask(project, 'Check this', { onTakenBack });
    await closeAgentInTask('t1', 'a1');
    expect(onTakenBack).toHaveBeenCalledTimes(1);
    expect(sendPrompt).not.toHaveBeenCalled();
  });

  it('keeps waiting for the original pane’s draft, even when another pane is selected', async () => {
    installTask({
      agentIds: ['a1', 'other'],
      selectedAgentId: 'other',
      terminalInputPending: true,
    });
    const other = createAgentRecord({ id: 'other', taskId: 't1', def: codex });
    setStore('agents', 'other', { ...other, terminalInputPending: true });
    await sendToDocumentTask(project, 'For the second pane');
    setStore('tasks', 't1', 'selectedAgentId', 'a1');
    expect(sendPrompt).not.toHaveBeenCalled();
    setStore('agents', 'other', 'terminalInputPending', undefined);
    expect(sendPrompt).toHaveBeenCalledWith(
      't1',
      'other',
      'For the second pane',
      expect.anything(),
    );
    expect(store.tasks.t1.terminalInputPending).toBe(true);
  });

  it('rechecks the terminal after saving before an immediate send', async () => {
    installTask();
    const beforeDelivery = async () => {
      setStore('tasks', 't1', 'terminalInputPending', true);
    };
    await expect(sendToDocumentTask(project, 'Check this', { beforeDelivery })).rejects.toThrow(
      'unsent input',
    );
    expect(sendPrompt).not.toHaveBeenCalled();
  });

  it('saves only when the queue drains and hands the prompt back on failure', async () => {
    installTask();
    markAgentSpawned('a1');
    const beforeDelivery = vi.fn().mockRejectedValue(new Error('File missing'));
    const onTakenBack = vi.fn();
    await sendToDocumentTask(project, 'Check this', { beforeDelivery, onTakenBack });
    expect(beforeDelivery).not.toHaveBeenCalled();
    clearAgentActivity('a1');
    await vi.waitFor(() => expect(onTakenBack).toHaveBeenCalledTimes(1));
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(store.notification).toContain('File missing');
  });

  it('allows Take back while saving, even if the save then fails', async () => {
    installTask();
    markAgentSpawned('a1');
    const onTakenBack = vi.fn();
    const beforeDelivery = vi.fn().mockRejectedValue(new Error('File missing'));
    await sendToDocumentTask(project, 'Check this', { beforeDelivery, onTakenBack });
    clearAgentActivity('a1');
    expect(beforeDelivery).toHaveBeenCalledTimes(1);
    takeBackDocumentPrompt(store.tasks.t1);
    await Promise.resolve();
    expect(onTakenBack).toHaveBeenCalledTimes(1);
    expect(sendPrompt).not.toHaveBeenCalled();
  });

  it('types into the task agent when it sits at its prompt', async () => {
    installTask();
    clearAgentActivity('a1');

    await sendToDocumentTask(project, 'Tighten /projects/docs/notes.md');

    expect(sendPrompt).toHaveBeenCalledWith(
      't1',
      'a1',
      'Tighten /projects/docs/notes.md',
      expect.objectContaining({ assertDocumentTarget: expect.any(Function) }),
    );
  });

  it('queues for an agent still starting, on the terminal tab, and Take back clears it', async () => {
    installTask();
    markAgentSpawned('a1');
    setRailTab('history');

    await sendToDocumentTask(project, 'Tighten the intro.');

    expect(workspaceUi.railTab).toBe('terminal');
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(hasQueuedDocumentPrompt(store.tasks.t1 as Task)).toBe(true);

    takeBackDocumentPrompt(store.tasks.t1 as Task);

    expect(hasQueuedDocumentPrompt(store.tasks.t1 as Task)).toBe(false);
    clearAgentActivity('a1');
    expect(sendPrompt).not.toHaveBeenCalled();
  });

  it('sends the waiting instruction once the agent looks idle, then tells the sender', async () => {
    installTask();
    markAgentSpawned('a1');
    const onDelivered = vi.fn();
    await sendToDocumentTask(project, 'Tighten the intro.', { onDelivered });
    expect(onDelivered).not.toHaveBeenCalled();

    clearAgentActivity('a1');

    expect(sendPrompt).toHaveBeenCalledWith(
      't1',
      'a1',
      'Tighten the intro.',
      expect.objectContaining({ assertDocumentTarget: expect.any(Function) }),
    );
    await vi.waitFor(() => expect(onDelivered).toHaveBeenCalledTimes(1));
    expect(hasQueuedDocumentPrompt(store.tasks.t1 as Task)).toBe(false);
  });

  it("waits outside the task's own first prompt, which its prompt box would hold back", async () => {
    installTask();
    markAgentSpawned('a1');

    await sendToDocumentTask(project, 'Tighten the intro.');

    expect(store.tasks.t1?.initialPrompt).toBeUndefined();
  });

  it('hands the instruction back, with a notice, when the agent cannot take it', async () => {
    installTask();
    markAgentSpawned('a1');
    const onTakenBack = vi.fn();
    const onDelivered = vi.fn();
    await sendToDocumentTask(project, 'Tighten the intro.', { onTakenBack, onDelivered });
    sendPrompt.mockRejectedValueOnce(new Error('The agent has exited.'));

    clearAgentActivity('a1');

    await vi.waitFor(() => expect(onTakenBack).toHaveBeenCalledTimes(1));
    expect(onDelivered).not.toHaveBeenCalled();
    expect(store.notification).toContain('The agent has exited.');
  });

  it('gives a taken-back instruction to its sender, but not one the agent already took', async () => {
    installTask();
    markAgentSpawned('a1');
    const onTakenBack = vi.fn();
    await sendToDocumentTask(project, 'Tighten the intro.', { onTakenBack });

    takeBackDocumentPrompt(store.tasks.t1 as Task);
    takeBackDocumentPrompt(store.tasks.t1 as Task);
    expect(onTakenBack).toHaveBeenCalledTimes(1);

    const delivered = vi.fn();
    await sendToDocumentTask(project, 'Cut the outro.', { onTakenBack: delivered });
    clearAgentActivity('a1');
    takeBackDocumentPrompt(store.tasks.t1 as Task);
    expect(delivered).not.toHaveBeenCalled();
  });

  it('hands a waiting instruction back when its task starts closing', async () => {
    installTask();
    markAgentSpawned('a1');
    const onTakenBack = vi.fn();
    await sendToDocumentTask(project, 'Tighten the intro.', { onTakenBack });

    setStore('tasks', 't1', 'closingStatus', 'closing');
    expect(onTakenBack).toHaveBeenCalledTimes(1);
  });

  it('leaves a prompt the user queued for the task alone when taking back', () => {
    installTask({ initialPrompt: 'Their own request' });

    takeBackDocumentPrompt(store.tasks.t1 as Task);

    expect(store.tasks.t1?.initialPrompt).toBe('Their own request');
  });

  it('holds the instruction while the hooks say a turn is in flight', async () => {
    installTask();
    clearAgentActivity('a1');
    applyAgentHookEvent({
      agentId: 'a1',
      taskId: 't1',
      at: Date.now(),
      state: 'working',
      event: 'PreToolUse',
    });

    await sendToDocumentTask(project, 'Tighten the intro.');

    expect(sendPrompt).not.toHaveBeenCalled();
    expect(hasQueuedDocumentPrompt(store.tasks.t1 as Task)).toBe(true);
  });

  it('refuses a second instruction while the first still waits', async () => {
    installTask();
    markAgentSpawned('a1');
    await sendToDocumentTask(project, 'Tighten the intro.');

    await expect(sendToDocumentTask(project, 'Cut the outro.')).rejects.toThrow(
      'The agent has not taken the previous instruction yet.',
    );
    clearAgentActivity('a1');
    expect(sendPrompt).toHaveBeenCalledTimes(1);
    expect(sendPrompt).toHaveBeenCalledWith(
      't1',
      'a1',
      'Tighten the intro.',
      expect.objectContaining({ assertDocumentTarget: expect.any(Function) }),
    );
  });

  it('sends to a resumed session that reopened its own conversation', async () => {
    installTask({ agentSessionIds: { a1: '0199a5c2-7d1e-7f3a-9b2c-4e5f6a7b8c9d' } });
    setStore('agents', 'a1', 'def', { ...codex, resume_args: ['resume'] });
    setStore('agents', 'a1', 'resumed', true);
    clearAgentActivity('a1');

    await sendToDocumentTask(project, 'Check this first');

    expect(sendPrompt).toHaveBeenCalledWith(
      't1',
      'a1',
      'Check this first',
      expect.objectContaining({ assertDocumentTarget: expect.any(Function) }),
    );
  });

  it('refuses, keeping the text out of the terminal, while a resumed session shows a picker', async () => {
    installTask();
    setStore('agents', 'a1', 'def', { ...codex, resume_args: ['resume'] });
    setStore('agents', 'a1', 'resumed', true);

    await expect(sendToDocumentTask(project, 'Check this first')).rejects.toThrow(
      'Pick the session',
    );
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(store.tasks.t1?.initialPrompt).toBeUndefined();
    expect(store.tasks.t1?.prefillPrompt).toBeUndefined();
  });

  it('asks for a task, showing the picker, when the document has none', async () => {
    installTask();
    setStore('tasks', 't1', 'collapsed', true);
    setRailTab('history');

    await expect(sendToDocumentTask(project, 'x')).rejects.toThrow('Pick a task first.');

    expect(workspaceUi.railTab).toBe('terminal');
    expect(sendPrompt).not.toHaveBeenCalled();
  });
});

describe('isDocumentTaskWaiting', () => {
  it('follows the task agent, and is false without a task', () => {
    installTask();
    expect(isDocumentTaskWaiting('docs')).toBe(false);
    applyAgentHookEvent({
      agentId: 'a1',
      taskId: 't1',
      at: Date.now(),
      state: 'waiting',
      event: 'Notification',
    });
    expect(isDocumentTaskWaiting('docs')).toBe(true);

    setStore('projects', 0, 'documentTaskId', undefined);
    expect(isDocumentTaskWaiting('docs')).toBe(false);
  });
});

describe('adoptTaskForDocument', () => {
  it('sets the task while the document has none', () => {
    installTask();
    setStore('projects', 0, 'documentTaskId', undefined);
    adoptTaskForDocument('docs', 't1');
    expect(store.projects[0]?.documentTaskId).toBe('t1');
  });

  it('leaves a usable task the user picked meanwhile alone', () => {
    installTask();
    adoptTaskForDocument('docs', 'other');
    expect(store.projects[0]?.documentTaskId).toBe('t1');
  });

  it('replaces a stored task that was closed since', () => {
    installTask({ collapsed: true });
    adoptTaskForDocument('docs', 'fresh');
    expect(store.projects[0]?.documentTaskId).toBe('fresh');
  });
});

describe('startTaskForDocument', () => {
  it('says to finish an open task draft rather than show it unlinked to the document', () => {
    setStore({ projects: [project], showNewTaskPanel: true, newTaskPrefillPrompt: null });
    try {
      startTaskForDocument(project);
      // The open draft keeps its own fields: a task started from it would not be the document's.
      expect(store.newTaskPrefillPrompt).toBeNull();
      expect(store.notification).toBe(
        'Finish or dismiss your open task draft before starting another',
      );
    } finally {
      clearNotification();
      setStore({ showNewTaskPanel: false });
    }
  });
});

describe('projectContainingDocument', () => {
  const code = (id: string, path: string): Project => ({ id, name: id, path, color: '' });
  const quickEdit = (source: string): Project => ({
    ...project,
    quickEditSource: source,
    documentTaskId: undefined,
  });

  it('finds the code project whose folder holds the file, the innermost when nested', () => {
    setStore('projects', [code('outer', '/work'), code('inner', '/work/app'), code('other', '/x')]);
    expect(projectContainingDocument(quickEdit('/work/app/docs/a.md'))?.id).toBe('inner');
    expect(projectContainingDocument(quickEdit('/work/readme.md'))?.id).toBe('outer');
  });

  it('finds nothing outside every project, and ignores a sibling that shares a name prefix', () => {
    setStore('projects', [code('app', '/work/app')]);
    expect(projectContainingDocument(quickEdit('/work/app-two/a.md'))).toBeUndefined();
    expect(projectContainingDocument(quickEdit('/elsewhere/a.md'))).toBeUndefined();
  });
});
