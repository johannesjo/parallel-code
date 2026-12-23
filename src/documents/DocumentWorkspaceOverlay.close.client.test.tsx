import { render } from 'solid-js/web';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { setStore, store } from '../store/core';
import { clearAgentActivity } from '../store/taskStatus';
import { TilingLayout } from '../components/TilingLayout';
import { setActiveTask } from '../store/navigation';
import { createAgentRecord } from '../store/tasks';
import { registerTaskTerminal, releaseTaskTerminal } from '../lib/task-terminal-host';
import { closeDocumentWorkspace, documentStore } from './store';
import { documentAgentTaskId } from './agent-task';
import type { AgentDef } from '../ipc/types';
import type { Project } from '../store/types';

vi.mock('../components/TaskPanel', () => ({ TaskPanel: () => <div>Code task</div> }));

vi.mock('../lib/ipc', () => ({
  invoke: vi.fn(() => Promise.resolve([])),
  Channel: class {
    dispose() {}
  },
}));
vi.mock('../lib/shell', () => ({ openInEditor: vi.fn(), revealItemInDir: vi.fn() }));

const disposers: Array<() => void> = [];

// A cold transform of these lazy modules exceeds the default 10s hook timeout
// when the whole client suite runs in parallel (pre-push hook).
const COLD_TRANSFORM_TIMEOUT_MS = 60_000;
// TilingLayout lazy-loads the document panel; transform it before the tests poll for it.
beforeAll(async () => {
  await import('./DocumentWorkspacePanel');
}, COLD_TRANSFORM_TIMEOUT_MS);

afterEach(() => {
  while (disposers.length > 0) disposers.pop()?.();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  for (const id of Object.keys(store.agents)) clearAgentActivity(id);
  setStore({
    projects: [],
    availableAgents: [],
    tasks: {},
    agents: {},
    taskOrder: [],
    activeTaskId: null,
    activeAgentId: null,
    activeDocumentProjectId: null,
    focusMode: false,
  });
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
  documentTaskId: 'dt',
  documentPanelCollapsed: false,
};

/** The document task's own terminal, as its panel registers it. */
function registerTerminal(): { element: HTMLElement; home: HTMLElement } {
  const home = document.createElement('div');
  const element = document.createElement('div');
  element.className = 'terminal-stub';
  home.append(element);
  document.body.append(home);
  disposers.push(registerTaskTerminal('dt', element, home));
  return { element, home };
}

function codeTask(id: string, agentIds: string[] = []): void {
  setStore('tasks', id, {
    id,
    name: id === 'dt' ? 'Plan' : 'Code',
    projectId: 'code',
    branchName: '',
    worktreePath: '/code',
    agentIds,
    shellAgentIds: [],
    notes: '',
    lastPrompt: '',
  });
}

/** Mount through the real tiling layout to exercise workspace lifetime. */
async function open(): Promise<{ host: HTMLElement; element: HTMLElement; home: HTMLElement }> {
  setStore({ availableAgents: [codex], projects: [project], activeDocumentProjectId: 'docs' });
  codeTask('dt', ['a-dt']);
  setStore('agents', 'a-dt', createAgentRecord({ id: 'a-dt', taskId: 'dt', def: codex }));
  setStore('taskOrder', ['dt']);
  const { element, home } = registerTerminal();
  const host = document.createElement('div');
  document.body.append(host);
  disposers.push(render(() => <TilingLayout />, host));
  await vi.waitFor(() => expect(host.querySelector('.docws-borrowed-term')).not.toBeNull());
  expect(store.activeTaskId).toBe(documentAgentTaskId('docs'));
  return { host, element, home };
}

describe('document panel lifetime', () => {
  it('keeps the borrowed terminal in place when resizing between stacked and wide layouts', async () => {
    let resize: ((width: number) => void) | undefined;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private callback: ResizeObserverCallback) {}
        observe(target: Element) {
          if (target.classList.contains('docws-workspace')) {
            resize = (width) =>
              this.callback([{ target, contentRect: { width } } as ResizeObserverEntry], this);
          }
        }
        unobserve() {}
        disconnect() {}
      },
    );
    const { host, element } = await open();
    expect(resize).toBeDefined();
    expect(host.querySelector('.docws-body .resize-handle-v')).not.toBeNull();
    resize?.(1000);
    expect(host.querySelector('.docws-body .resize-handle-h')).not.toBeNull();
    expect(host.querySelector('.docws-borrowed-term')?.contains(element)).toBe(true);
    resize?.(520);
    expect(host.querySelector('.docws-body .resize-handle-v')).not.toBeNull();
    expect(host.querySelector('.docws-borrowed-term')?.contains(element)).toBe(true);
  });

  it('keeps the terminal across task switches, focus mode and document project switches', async () => {
    const { host, element, home } = await open();
    codeTask('code');
    setStore('taskOrder', ['dt', 'code']);
    setActiveTask('code');
    expect(store.activeDocumentProjectId).toBe('docs');
    expect(store.activeTaskId).toBe('code');
    expect(host.querySelector('.docws-borrowed-term')?.contains(element)).toBe(true);
    setStore('focusMode', true);
    setActiveTask(documentAgentTaskId('docs'));
    setStore('focusMode', false);
    expect(host.querySelector('.docws-borrowed-term')?.contains(element)).toBe(true);
    // Another document has no task of its own: the terminal goes back to its task.
    setStore('projects', (projects) => [
      ...projects,
      { ...project, id: 'other', name: 'Other', documentTaskId: undefined },
    ]);
    setStore('activeDocumentProjectId', 'other');
    expect(store.activeTaskId).toBe(documentAgentTaskId('other'));
    expect(host.querySelectorAll('.docws-workspace')).toHaveLength(1);
    expect(home.contains(element)).toBe(true);
    setActiveTask('code');
    closeDocumentWorkspace();
    expect(store.activeTaskId).toBe('code');
    expect(host.querySelector('.docws-workspace')).toBeNull();
  });

  it('hands the terminal back to its task when the workspace closes', async () => {
    const { host, element, home } = await open();
    expect(home.contains(element)).toBe(false);

    expect(() => closeDocumentWorkspace()).not.toThrow();

    expect(home.contains(element)).toBe(true);
    expect(host.querySelector('.docws-workspace')).toBeNull();
    expect(documentStore.projectId).toBeNull();
    expect(store.activeTaskId).not.toBe(documentAgentTaskId('docs'));
    releaseTaskTerminal();
  });
});
