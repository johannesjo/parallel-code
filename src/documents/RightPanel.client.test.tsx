import { createSignal, type JSX } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import { setStore, store } from '../store/core';
import { createAgentRecord } from '../store/tasks';
import { clearAgentActivity, markAgentSpawned } from '../store/taskStatus';
import { registerTaskTerminal, releaseTaskTerminal } from '../lib/task-terminal-host';
import { RightPanel } from './RightPanel';
import { sendToDocumentTask, trackDocumentTaskStart } from './document-task';
import { resetWorkspaceUi, setRailTab, workspaceUi } from './workspace-ui';
import type { AgentDef } from '../ipc/types';
import type { Project, Task } from '../store/types';

const { restartAgent } = vi.hoisted(() => ({ restartAgent: vi.fn() }));
vi.mock('../store/agents', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../store/agents')>()),
  restartAgent,
}));
vi.mock('../lib/ipc', () => ({
  invoke: vi.fn((channel: string) => Promise.resolve(channel === IPC.WriteToAgent ? true : [])),
  Channel: class {
    dispose() {}
  },
}));
vi.mock('../lib/shell', () => ({ openInEditor: vi.fn(), revealItemInDir: vi.fn() }));

const disposers: Array<() => void> = [];

afterEach(() => {
  while (disposers.length > 0) disposers.pop()?.();
  releaseTaskTerminal();
  document.body.replaceChildren();
  for (const id of Object.keys(store.agents)) clearAgentActivity(id);
  resetWorkspaceUi();
  setStore({
    projects: [],
    availableAgents: [],
    tasks: {},
    agents: {},
    taskOrder: [],
    activeTaskId: null,
    activeAgentId: null,
    activeDocumentProjectId: null,
  });
  vi.clearAllMocks();
});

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
  path: '/projects/docs',
  color: '',
  kind: 'document',
  documentPath: 'notes.md',
  documentTaskId: 't1',
};

function task(id: string, name: string): Task {
  return {
    id,
    name,
    projectId: 'code',
    branchName: `task/${id}`,
    worktreePath: '/projects/code',
    agentIds: [`a-${id}`],
    shellAgentIds: [],
    notes: '',
    lastPrompt: '',
    gitIsolation: 'worktree',
  };
}

/** The task's own terminal, as its panel registers it: an element in a home slot. */
function registerTerminal(id: string): { element: HTMLElement; home: HTMLElement } {
  const home = document.createElement('div');
  const element = document.createElement('div');
  element.className = 'fake-terminal';
  home.append(element);
  document.body.append(home);
  disposers.push(registerTaskTerminal(id, element, home));
  return { element, home };
}

function install(withProject: Project = project): void {
  const tasks = { t1: task('t1', 'Plan weather app'), t2: task('t2', 'Cache forecasts') };
  setStore({
    availableAgents: [codex],
    projects: [withProject],
    tasks,
    taskOrder: ['t1', 't2'],
    agents: {
      'a-t1': createAgentRecord({ id: 'a-t1', taskId: 't1', def: codex }),
      'a-t2': createAgentRecord({ id: 'a-t2', taskId: 't2', def: codex }),
    },
  });
}

function mount(panel?: () => JSX.Element): HTMLElement {
  const host = document.createElement('div');
  document.body.append(host);
  disposers.push(
    render(panel ?? (() => <RightPanel project={store.projects[0] as Project} />), host),
  );
  return host;
}

function button(host: HTMLElement, label: string): HTMLButtonElement | null {
  return (
    Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.trim() === label,
    ) ?? null
  );
}

describe('RightPanel terminal tab', () => {
  it('remembers the selected tab per document project', () => {
    install({ ...project });
    setStore('activeDocumentProjectId', project.id);
    setRailTab('history');
    setStore('activeDocumentProjectId', null);
    resetWorkspaceUi();
    expect(workspaceUi.railTab).toBe('terminal');
    setStore('activeDocumentProjectId', project.id);
    resetWorkspaceUi();
    expect(workspaceUi.railTab).toBe('history');
    setStore('activeDocumentProjectId', null);
  });

  it('moves the task terminal in and gives it back when another tab is up', () => {
    install();
    const { element, home } = registerTerminal('t1');
    const host = mount();

    expect(host.querySelector('.docws-borrowed-term')?.contains(element)).toBe(true);
    expect(host.textContent).toContain('Plan weather app');
    expect(host.textContent).toContain('idle');

    setRailTab('comments');
    expect(home.contains(element)).toBe(true);

    setRailTab('terminal');
    expect(host.querySelector('.docws-borrowed-term')?.contains(element)).toBe(true);
  });

  it('takes the terminal in once a task panel that mounts later registers it', () => {
    install();
    const host = mount();

    const { element } = registerTerminal('t1');

    expect(host.querySelector('.docws-borrowed-term')?.contains(element)).toBe(true);
  });

  it('leaves the terminal with its task while the panel is closed', () => {
    install();
    const { element, home } = registerTerminal('t1');
    const [visible, setVisible] = createSignal(false);
    const host = mount(() => (
      <RightPanel project={store.projects[0] as Project} visible={visible()} />
    ));
    expect(home.contains(element)).toBe(true);

    setVisible(true);
    expect(host.querySelector('.docws-borrowed-term')?.contains(element)).toBe(true);
  });

  it('hands the terminal back when the workspace closes', () => {
    install();
    const { element, home } = registerTerminal('t1');
    mount();
    expect(home.contains(element)).toBe(false);

    while (disposers.length > 1) disposers.pop()?.();
    disposers.pop()?.();

    expect(home.firstChild).toBe(element);
  });

  it('hands the terminal back when the task is no longer the document task', () => {
    install();
    const { element, home } = registerTerminal('t1');
    mount();

    setStore('tasks', 't1', 'collapsed', true);

    expect(home.contains(element)).toBe(true);
  });

  it('Open task activates the task and returns its terminal', () => {
    install();
    const { element, home } = registerTerminal('t1');
    const host = mount();

    button(host, 'Open task')?.click();

    expect(store.activeTaskId).toBe('t1');
    expect(home.contains(element)).toBe(true);
  });

  it('offers open tasks to pick from when the document has none, and remembers the choice', () => {
    install({ ...project, documentTaskId: undefined });
    const { element } = registerTerminal('t2');
    const host = mount();

    expect(host.textContent).toContain('Pick the task whose terminal this document uses');
    expect(host.textContent).toContain('Plan weather app');
    expect(button(host, 'Cache forecastsCodex · idle')?.title).toBe(
      'Cache forecasts · Codex · idle',
    );

    button(host, 'Cache forecastsCodex · idle')?.click();

    expect(store.projects[0]?.documentTaskId).toBe('t2');
    expect(host.querySelector('.docws-borrowed-term')?.contains(element)).toBe(true);
  });

  it('starts a task from the picker, in the project that holds the document', () => {
    install({ ...project, path: '/projects/code/docs', documentTaskId: undefined });
    setStore('projects', (list) => [
      ...list,
      { id: 'code', name: 'Code', path: '/projects/code', color: '' },
    ]);
    const host = mount();

    button(host, 'Start a task here')?.click();

    expect(store.showNewTaskPanel).toBe(true);
    expect(store.newTaskPrefillPrompt).toMatchObject({
      projectId: 'code',
      documentProjectId: 'docs',
    });
    setStore({ showNewTaskPanel: false, newTaskPrefillPrompt: null });
  });

  it('starts a task with no project chosen when the document lies outside every project', () => {
    install({ ...project, path: '/elsewhere', documentTaskId: undefined });
    setStore('projects', (list) => [
      ...list,
      { id: 'code', name: 'Code', path: '/projects/code', color: '' },
    ]);
    const host = mount();

    button(host, 'Start a task here')?.click();

    expect(store.newTaskPrefillPrompt?.projectId).toBeNull();
    setStore({ showNewTaskPanel: false, newTaskPrefillPrompt: null });
  });

  it('shows a working indicator while the task started here is set up', async () => {
    install({ ...project, documentTaskId: undefined });
    const host = mount();
    let finish = () => {};
    trackDocumentTaskStart(
      'docs',
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );

    const busy = button(host, 'Setting up a task…');
    expect(busy?.disabled).toBe(true);
    expect(busy?.querySelector('.inline-spinner')).not.toBeNull();
    expect(button(host, 'Start a task here')).toBeNull();

    finish();
    await Promise.resolve();
    await Promise.resolve();
    expect(button(host, 'Start a task here')?.disabled).toBe(false);
  });

  it('offers to start a task when no open task has an agent', () => {
    install({ ...project, documentTaskId: undefined });
    setStore({ tasks: {}, taskOrder: [] });
    const host = mount();

    expect(host.textContent).toContain('No open task has an agent.');
    expect(button(host, 'Start a task here')).not.toBeNull();
  });

  it('shows the picker when the stored task was closed since', () => {
    install({ ...project, documentTaskId: 'gone' });
    const host = mount();
    expect(host.textContent).toContain('Pick the task whose terminal this document uses');
  });

  it('shows a waiting instruction with Take back, and withdraws it', async () => {
    install();
    registerTerminal('t1');
    markAgentSpawned('a-t1');
    const host = mount();

    await sendToDocumentTask(store.projects[0] as Project, 'Tighten the intro.');
    expect(host.textContent).toContain('Waiting to send, when Codex is ready');

    button(host, 'Take back')?.click();

    expect(host.textContent).not.toContain('Waiting to send');
    expect(button(host, 'Take back')).toBeNull();
  });

  it('offers Restart agent, and still Take back, when the agent exited with an instruction waiting', async () => {
    install();
    registerTerminal('t1');
    markAgentSpawned('a-t1');
    const host = mount();
    await sendToDocumentTask(store.projects[0] as Project, 'Tighten the intro.');

    setStore(
      'agents',
      'other',
      createAgentRecord({
        id: 'other',
        taskId: 't1',
        def: { ...codex, name: 'Another agent' },
      }),
    );
    setStore('tasks', 't1', { agentIds: ['a-t1', 'other'], selectedAgentId: 'other' });
    expect(host.querySelector('.docws-borrowed-head')?.textContent).toContain('idle');
    expect(host.querySelector('.docws-queued')?.textContent).toContain('Codex');
    setStore('tasks', 't1', 'terminalInputPending', true);
    expect(host.querySelector('.docws-queued')?.textContent).toContain('unsent input in Codex');
    setStore('agents', 'a-t1', 'status', 'exited');

    expect(host.textContent).toContain('Codex has exited');
    expect(host.textContent).not.toContain('Waiting to send');
    button(host, 'Restart agent')?.click();
    expect(restartAgent).toHaveBeenCalledWith('a-t1', true);

    button(host, 'Take back')?.click();
    expect(button(host, 'Restart agent')).toBeNull();
  });

  it('opens the terminal tab for an instruction sent while the panel sat elsewhere', async () => {
    install();
    registerTerminal('t1');
    setRailTab('comments');
    mount();
    expect(workspaceUi.railTab).toBe('comments');

    await sendToDocumentTask(store.projects[0] as Project, 'Tighten the intro.');

    expect(workspaceUi.railTab).toBe('terminal');
  });
});
