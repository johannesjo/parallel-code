import { createStore as createReactiveTask, produce } from 'solid-js/store';
import type { SetStoreFunction } from 'solid-js/store';
import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Task } from '../store/types';
import { TaskShellSection } from './TaskShellSection';
import { setTaskSectionCollapsed, store } from '../store/store';

const { terminalProps, invoke } = vi.hoisted(() => ({
  terminalProps: [] as Record<string, unknown>[],
  invoke: vi.fn(),
}));

// The mock factory builds its own Solid store; these refs hand it to the tests
// (the real '../store/store' module exports neither name directly).
const mockPanel = vi.hoisted(() => ({
  panelUserSize: null as unknown as Record<string, number>,
  setPanelUserSize: null as unknown as SetStoreFunction<Record<string, number>>,
}));

// Same mock surface as TaskShellSection.client.test.tsx, plus the section
// collapse accessors mirroring ui.ts over a real Solid store so clicks round-
// trip through panelUserSize reactively.
vi.mock('../store/store', async () => {
  const { createStore, produce } = await import('solid-js/store');
  const [panelUserSize, setPanelUserSize] = createStore<Record<string, number>>({});
  mockPanel.panelUserSize = panelUserSize;
  mockPanel.setPanelUserSize = setPanelUserSize;
  const keyFor = (taskId: string, section: string) => `task:${taskId}:collapsed:${section}`;
  return {
    store: {
      focusMode: false,
      taskSplitMode: {},
      documentWorkspacesEnabled: true,
      shellLayoutOverride: null,
      taskShellAutoLayout: {},
    },
    getProject: () => ({ terminalBookmarks: [] }),
    spawnShellForTask: vi.fn(),
    runBookmarkInTask: vi.fn(),
    updateProject: vi.fn(),
    closeShell: vi.fn(),
    markAgentOutput: vi.fn(),
    clearAgentActivity: vi.fn(),
    refreshTaskStatus: vi.fn(),
    registerFocusFn: vi.fn(),
    unregisterFocusFn: vi.fn(),
    setActiveTask: vi.fn(),
    setTaskFocusedPanel: vi.fn(),
    shellPanelId: (index: number) => `shell:${index}`,
    isPanelFocused: () => false,
    isPanelFocusedPrefix: () => false,
    getTaskShellLayout: () => 'row',
    setTaskShellAutoLayout: vi.fn(),
    panelUserSize,
    setPanelUserSize,
    isTaskSectionCollapsed: (taskId: string, section: string) =>
      mockPanel.panelUserSize[keyFor(taskId, section)] !== undefined,
    setTaskSectionCollapsed: (taskId: string, section: string, collapsed: boolean) => {
      if (collapsed) mockPanel.setPanelUserSize(keyFor(taskId, section), 1);
      else
        mockPanel.setPanelUserSize(
          produce((sizes: Record<string, number>) => {
            Reflect.deleteProperty(sizes, keyFor(taskId, section));
          }),
        );
    },
  };
});
vi.mock('../store/staged-prompt', () => ({ stageTaskPrompt: vi.fn() }));
vi.mock('./TerminalView', () => ({
  TerminalView: (props: Record<string, unknown>) => {
    terminalProps.push(props);
    return null;
  },
}));
vi.mock('../documents/store', () => ({ editAsDocument: vi.fn() }));
vi.mock('../lib/ipc', () => ({ invoke }));

const disposers: Array<() => void> = [];

afterEach(() => {
  store.taskSplitMode = {};
  while (disposers.length > 0) disposers.pop()?.();
  document.body.replaceChildren();
  terminalProps.length = 0;
  mockPanel.setPanelUserSize(
    produce((sizes: Record<string, number>) => {
      for (const key of Object.keys(sizes)) Reflect.deleteProperty(sizes, key);
    }),
  );
  vi.clearAllMocks();
});

function makeTask(shellAgentIds: string[] = []): Task {
  return {
    id: 'task-1',
    name: 'Task',
    projectId: 'project-1',
    branchName: 'task/shells',
    worktreePath: '/tmp/task',
    agentIds: [],
    shellAgentIds,
    notes: '',
    lastPrompt: '',
    gitIsolation: 'worktree',
  };
}

function renderShell(shellAgentIds: string[]) {
  const container = document.createElement('div');
  document.body.append(container);
  disposers.push(
    render(() => <TaskShellSection task={makeTask(shellAgentIds)} isActive />, container),
  );
  // Null without shells: the toggle is only rendered when there is something
  // to collapse (shell-less tasks must not persist the flag).
  const toggle = container.querySelector<HTMLButtonElement>('[aria-controls="task-1-shell-body"]');
  return { container, toggle: toggle ?? null };
}

describe('TaskShellSection collapse', () => {
  it('hides only the terminals row when the user collapses open shells', () => {
    const { container, toggle } = renderShell(['shell-1']);
    if (!toggle) throw new Error('collapse toggle not rendered');

    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.getAttribute('aria-label')).toBe('Hide shell terminals');
    expect(container.querySelector('.shell-terminals-row')).not.toBeNull();
    expect(container.querySelector('.shell-toolbar-panel')).not.toBeNull();
    expect((container.firstElementChild as HTMLElement).style.minHeight).toBe('140px');

    toggle.click();

    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('aria-label')).toBe('Show shell terminals');
    // The row stays mounted so xterm instances keep their scrollback and
    // buffers; it only contributes no layout.
    const body = container.querySelector('#task-1-shell-body');
    expect(body).not.toBeNull();
    expect((body as HTMLElement).style.display).toBe('none');
    expect(container.querySelector('.shell-toolbar-panel')).not.toBeNull();
    expect((container.firstElementChild as HTMLElement).style.minHeight).toBe('35px');
    expect(mockPanel.panelUserSize['task:task-1:collapsed:shell-section']).toBe(1);
    expect(terminalProps).toHaveLength(1); // no terminal remounted meanwhile
  });

  it('restores the terminals row and deletes the key when expanded', () => {
    const { container, toggle } = renderShell(['shell-1']);
    if (!toggle) throw new Error('collapse toggle not rendered');
    toggle.click();
    toggle.click();

    const body = container.querySelector('#task-1-shell-body');
    expect(body).not.toBeNull();
    expect((body as HTMLElement).style.display).toBe('grid');
    expect(mockPanel.panelUserSize['task:task-1:collapsed:shell-section']).toBeUndefined();
    // CSS-hide instead of unmount: not even one remount across the round-trip.
    expect(terminalProps).toHaveLength(1);
  });

  it('renders no collapse toggle without shells so the flag can never be set', () => {
    const { container } = renderShell([]);

    expect(container.querySelector('[aria-controls="task-1-shell-body"]')).toBeNull();
    expect(container.querySelector('.shell-terminals-row')).toBeNull();
    expect(container.querySelector('.shell-toolbar-panel')).not.toBeNull();
    expect((container.firstElementChild as HTMLElement).style.minHeight).toBe('35px');
    // No way to persist the flag from a shell-less task, so a shell opened
    // later always starts expanded.
    mockPanel.setPanelUserSize('task:task-1:collapsed:shell-section', 1);
    expect(container.querySelector('.shell-terminals-row')).toBeNull();
    expect((container.firstElementChild as HTMLElement).style.minHeight).toBe('35px');
    expect(container.querySelector('.shell-toolbar-panel')).not.toBeNull();
  });

  it('keeps the toolbar-only state for open shells collapsed by a stored flag', () => {
    mockPanel.setPanelUserSize('task:task-1:collapsed:shell-section', 1);
    const { container, toggle } = renderShell(['shell-1']);
    if (!toggle) throw new Error('collapse toggle not rendered');

    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    const body = container.querySelector('#task-1-shell-body');
    expect(body).not.toBeNull();
    expect((body as HTMLElement).style.display).toBe('none');
    expect(container.querySelector('.shell-toolbar-panel')).not.toBeNull();
    expect((container.firstElementChild as HTMLElement).style.minHeight).toBe('35px');
  });

  it('re-expands when shells grow while collapsed and clears the flag when the last one closes', () => {
    // A store-backed task so shellAgentIds changes stay reactive through the
    // section's auto-expand effect, like the real TaskPanel passes them.
    const [task, setTask] = createReactiveTask<Task>(makeTask(['shell-1']));
    const container = document.createElement('div');
    document.body.append(container);
    disposers.push(render(() => <TaskShellSection task={task} isActive />, container));

    const toggle = () =>
      container.querySelector<HTMLButtonElement>('[aria-controls="task-1-shell-body"]');
    const initialToggle = toggle();
    if (!initialToggle) throw new Error('collapse toggle not rendered');
    initialToggle.click();
    expect((container.querySelector('#task-1-shell-body') as HTMLElement).style.display).toBe(
      'none',
    );
    expect(mockPanel.panelUserSize['task:task-1:collapsed:shell-section']).toBe(1);

    // Growth past what the user collapsed re-expands the section and deletes
    // the flag.
    setTask('shellAgentIds', ['shell-1', 'shell-2']);
    expect(mockPanel.panelUserSize['task:task-1:collapsed:shell-section']).toBeUndefined();
    expect((container.querySelector('#task-1-shell-body') as HTMLElement).style.display).toBe(
      'grid',
    );

    // Collapse again so the shrink below exercises the count===0 clear itself
    // instead of riding on the growth expansion's already-cleared flag.
    setTaskSectionCollapsed('task-1', 'shell-section', true);
    expect(mockPanel.panelUserSize['task:task-1:collapsed:shell-section']).toBe(1);
    expect((container.querySelector('#task-1-shell-body') as HTMLElement).style.display).toBe(
      'none',
    );

    // The last shell exiting on its own also clears the flag, so a shell
    // opened later never starts hidden; without shells the section is
    // toolbar-only again.
    setTask('shellAgentIds', []);
    expect(mockPanel.panelUserSize['task:task-1:collapsed:shell-section']).toBeUndefined();
    expect(toggle()).toBeNull();
    expect(container.querySelector('.shell-toolbar-panel')).not.toBeNull();
    expect(container.querySelector('.shell-terminals-row')).toBeNull();
  });
});
