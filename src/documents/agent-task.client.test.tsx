import { afterEach, describe, expect, it, vi } from 'vitest';
import { createComputed, createRoot } from 'solid-js';
import { ensureProjectAgentTask } from '../store/github-agent';
import { IPC } from '../../electron/ipc/channels';
import { setStore, store } from '../store/core';
import { clearAgentHookStatus } from '../store/agentHookStatus';
import { clearAgentActivity } from '../store/taskStatus';
import type { AgentDef } from '../ipc/types';
import type { Project, Task } from '../store/types';
import {
  activateDocumentAgentTask,
  disposeHiddenAgentTasks,
  documentAgentTaskId,
  ensureDocumentAgentTask,
  ensureHiddenAgentTask,
  rearmDocumentAgents,
  releaseDocumentAgentTask,
} from './agent-task';
import { resetWorkspaceUi } from './workspace-ui';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn(() => Promise.resolve()) }));

vi.mock('../lib/ipc', () => ({
  invoke,
  Channel: class {
    dispose() {}
  },
}));

afterEach(() => {
  clearAgentActivity(documentAgentTaskId('docs'));
  clearAgentHookStatus(documentAgentTaskId('docs'));
  setStore({
    projects: [],
    availableAgents: [],
    tasks: {},
    agents: {},
    taskOrder: [],
    activeTaskId: null,
    activeAgentId: null,
  });
  resetWorkspaceUi();
  vi.clearAllMocks();
});

const agent = (id: string): AgentDef => ({
  id,
  name: id,
  command: id,
  args: [],
  resume_args: [],
  skip_permissions_args: [],
  description: '',
});

const project: Project = {
  id: 'docs',
  name: 'Docs',
  path: '/projects/docs',
  color: '',
  kind: 'document',
  documentPath: 'notes.md',
  documentTerminalAgentId: 'codex',
};

const codingTask: Task = {
  id: 't1',
  name: 'Task 1',
  projectId: 'code',
  branchName: 'task/t1',
  worktreePath: '/projects/code',
  agentIds: ['a1'],
  shellAgentIds: [],
  notes: '',
  lastPrompt: '',
  gitIsolation: 'worktree',
};

function install(...ids: string[]): void {
  setStore({ availableAgents: ids.map(agent), projects: [project] });
}

describe('ensureDocumentAgentTask', () => {
  it('creates a hidden task in the checkout whose first agent shares its id', () => {
    install('claude-code', 'codex');

    const task = ensureDocumentAgentTask(project);

    expect(task?.id).toBe(documentAgentTaskId('docs'));
    expect(store.taskOrder).not.toContain(task?.id);
    expect(task?.gitIsolation).toBe('none');
    expect(task?.worktreePath).toBe('/projects/docs');
    expect(task?.agentIds).toEqual([task?.id]);
    expect(task?.aiTerminalLayout).toBe('tabs');
    expect(store.agents[task?.id ?? '']?.def.id).toBe('codex');
    expect(store.agents[task?.id ?? '']?.attachExisting).toBe(true);
  });

  it('returns the existing task as it is', () => {
    install('codex');
    const task = ensureDocumentAgentTask(project);
    const id = task?.id ?? '';
    setStore('agents', id, 'attachExisting', false);

    expect(ensureDocumentAgentTask(project)?.id).toBe(id);
    expect(store.agents[id]?.attachExisting).toBe(false);
  });

  it('falls back to an installed agent, and to none when nothing is installed', () => {
    install('claude-code');
    expect(store.agents[ensureDocumentAgentTask(project)?.id ?? '']?.def.id).toBe('claude-code');

    setStore({ tasks: {}, agents: {}, availableAgents: [] });
    expect(ensureDocumentAgentTask(project)).toBeNull();
  });
});

describe('rearmDocumentAgents', () => {
  it('leaves a running agent to attach, or to be replaced when a restart asked for that', () => {
    install('codex');
    const task = ensureDocumentAgentTask(project);
    const id = task?.id ?? '';

    rearmDocumentAgents(store.tasks[id] as Task);
    expect(store.agents[id]).toMatchObject({ attachExisting: true, status: 'running' });

    setStore('agents', id, 'attachExisting', false);
    rearmDocumentAgents(store.tasks[id] as Task);
    expect(store.agents[id]).toMatchObject({ attachExisting: false, status: 'running' });
  });

  it('resets an agent that exited, since the mount spawns it afresh', () => {
    install('codex');
    const task = ensureDocumentAgentTask(project);
    const id = task?.id ?? '';
    setStore('agents', id, { status: 'exited', exitCode: 1, lastOutput: ['bye'] });

    rearmDocumentAgents(store.tasks[id] as Task);

    expect(store.agents[id]?.status).toBe('running');
    expect(store.agents[id]?.exitCode).toBeNull();
    expect(store.agents[id]?.lastOutput).toEqual([]);
  });
});

describe('active task hand-over', () => {
  it('activates the agent task while the workspace is up and hands back after', () => {
    install('codex');
    setStore({ tasks: { t1: codingTask }, taskOrder: ['t1'], activeTaskId: 't1' });

    activateDocumentAgentTask(project);
    expect(store.activeTaskId).toBe(documentAgentTaskId('docs'));

    releaseDocumentAgentTask('t1');
    expect(store.activeTaskId).toBe('t1');
  });

  it('falls back to the first task, or none, when the previous one is gone', () => {
    install('codex');
    setStore({ tasks: { t1: codingTask }, taskOrder: ['t1'] });
    activateDocumentAgentTask(project);

    releaseDocumentAgentTask('gone');
    expect(store.activeTaskId).toBe('t1');

    activateDocumentAgentTask(project);
    setStore({
      tasks: { [documentAgentTaskId('docs')]: store.tasks[documentAgentTaskId('docs')] },
    });
    setStore({ taskOrder: [] });
    releaseDocumentAgentTask('t1');
    expect(store.activeTaskId).toBeNull();
  });

  it('leaves a task the user picked meanwhile alone', () => {
    install('codex');
    setStore({ tasks: { t1: codingTask }, taskOrder: ['t1'], activeTaskId: 't1' });
    activateDocumentAgentTask(project);
    setStore('activeTaskId', 't1');

    releaseDocumentAgentTask(null);
    expect(store.activeTaskId).toBe('t1');
  });
});

describe('page agent creation', () => {
  it('never shows the new task to observers before its session is held for registration', () => {
    install('codex');
    const codeProject: Project = { id: 'code', name: 'Code', path: '/projects/code', color: '' };
    const seen: (string | undefined)[] = [];
    createRoot((dispose) => {
      createComputed(() => {
        const task = store.tasks['gh-agent-code'];
        if (task) seen.push(task.mcpStartupStatus);
      });
      ensureProjectAgentTask('gh-agent-code', codeProject);
      dispose();
    });
    expect(seen).toEqual(['pending']);
  });
});

describe('disposeHiddenAgentTasks', () => {
  it('kills the sessions, forgets the task and gives up the active slot', async () => {
    install('codex');
    activateDocumentAgentTask(project);
    const id = documentAgentTaskId('docs');

    await disposeHiddenAgentTasks('docs');

    expect(invoke).toHaveBeenCalledWith(IPC.KillAgent, { agentId: id });
    expect(store.tasks[id]).toBeUndefined();
    expect(store.agents[id]).toBeUndefined();
    expect(store.activeTaskId).toBeNull();
  });

  it('revokes task creation for page agents but not the document agent', async () => {
    install('codex');
    const codeProject: Project = { id: 'code', name: 'Code', path: '/projects/code', color: '' };
    ensureHiddenAgentTask('gh-agent-code', codeProject, () => agent('codex'));
    ensureHiddenAgentTask('doc-agent-code', codeProject, () => agent('codex'));

    await disposeHiddenAgentTasks('code');

    expect(invoke).toHaveBeenCalledWith(IPC.DelegationRequest, {
      action: 'unregister',
      taskId: 'gh-agent-code',
    });
    expect(invoke).not.toHaveBeenCalledWith(IPC.DelegationRequest, {
      action: 'unregister',
      taskId: 'doc-agent-code',
    });
    expect(store.tasks['gh-agent-code']).toBeUndefined();
  });

  it('does nothing for a project that never had one', async () => {
    await disposeHiddenAgentTasks('docs');
    expect(invoke).not.toHaveBeenCalledWith(IPC.KillAgent, expect.anything());
  });
});
