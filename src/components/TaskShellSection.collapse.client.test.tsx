import { createStore as createReactiveTask } from 'solid-js/store';
import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Task } from '../store/types';
import { collapseStoreMock } from './test-helpers/collapse-store-mock';
import { TaskShellSection } from './TaskShellSection';
import { setTaskSectionCollapsed, store } from '../store/store';

const { terminalProps, invoke, runBookmarkInTask, spawnShellForTask } = vi.hoisted(() => ({
  terminalProps: [] as Record<string, unknown>[],
  invoke: vi.fn(),
  runBookmarkInTask: vi.fn(),
  spawnShellForTask: vi.fn(),
}));

// Same mock surface as TaskShellSection.client.test.tsx, with the section
// collapse accessors shared via ./test-helpers/collapse-store-mock (a real
// Solid store at that module's scope, so clicks round-trip through
// panelUserSize reactively and one owner holds the key format).
vi.mock('../store/store', async () => {
  const { collapseStoreMock } = await import('./test-helpers/collapse-store-mock');
  return {
    store: {
      focusMode: false,
      taskSplitMode: {},
      documentWorkspacesEnabled: true,
      shellLayoutOverride: null,
      taskShellAutoLayout: {},
    },
    getProject: () => ({ terminalBookmarks: [{ command: 'npm run dev' }] }),
    spawnShellForTask,
    runBookmarkInTask,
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
    panelUserSize: collapseStoreMock.panelUserSize,
    setPanelUserSize: collapseStoreMock.setPanelUserSize,
    isTaskSectionCollapsed: collapseStoreMock.isTaskSectionCollapsed,
    setTaskSectionCollapsed: collapseStoreMock.setTaskSectionCollapsed,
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
  collapseStoreMock.reset();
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
    expect(collapseStoreMock.panelUserSize['task:task-1:collapsed:shell-section']).toBe(1);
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
    expect(collapseStoreMock.panelUserSize['task:task-1:collapsed:shell-section']).toBeUndefined();
    // CSS-hide instead of unmount: not even one remount across the round-trip.
    expect(terminalProps).toHaveLength(1);
  });

  it('reveals the section before spawning from the Open terminal button', () => {
    // The growth effect expands only after the terminal mounted, so the spawn
    // must see an expanded section or its PTY starts inside display:none.
    collapseStoreMock.setPanelUserSize('task:task-1:collapsed:shell-section', 1);
    const { container } = renderShell(['shell-1']);
    container.querySelector<HTMLButtonElement>('[aria-label="Open terminal"]')?.click();
    expect(collapseStoreMock.panelUserSize['task:task-1:collapsed:shell-section']).toBeUndefined();
    expect(spawnShellForTask).toHaveBeenCalledWith('task-1');
  });

  it('reveals the section before a bookmark reuses an existing shell', () => {
    // The reuse path writes into a shell without growing shellAgentIds, so
    // the growth effect never fires: runBookmark itself must expand first.
    collapseStoreMock.setPanelUserSize('task:task-1:collapsed:shell-section', 1);
    const { container } = renderShell(['shell-1']);
    container.querySelectorAll<HTMLButtonElement>('.shell-toolbar-button')[1]?.click();
    expect(collapseStoreMock.panelUserSize['task:task-1:collapsed:shell-section']).toBeUndefined();
    expect(runBookmarkInTask).toHaveBeenCalledWith('task-1', 'npm run dev');
  });

  it('renders no collapse toggle without shells so the flag can never be set', () => {
    const { container } = renderShell([]);

    expect(container.querySelector('[aria-controls="task-1-shell-body"]')).toBeNull();
    expect(container.querySelector('.shell-terminals-row')).toBeNull();
    expect(container.querySelector('.shell-toolbar-panel')).not.toBeNull();
    expect((container.firstElementChild as HTMLElement).style.minHeight).toBe('35px');
    // No way to persist the flag from a shell-less task, so a shell opened
    // later always starts expanded.
    collapseStoreMock.setPanelUserSize('task:task-1:collapsed:shell-section', 1);
    expect(container.querySelector('.shell-terminals-row')).toBeNull();
    expect((container.firstElementChild as HTMLElement).style.minHeight).toBe('35px');
    expect(container.querySelector('.shell-toolbar-panel')).not.toBeNull();
  });

  it('keeps the toolbar-only state for open shells collapsed by a stored flag', () => {
    collapseStoreMock.setPanelUserSize('task:task-1:collapsed:shell-section', 1);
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
    expect(collapseStoreMock.panelUserSize['task:task-1:collapsed:shell-section']).toBe(1);

    // Growth past what the user collapsed re-expands the section and deletes
    // the flag.
    setTask('shellAgentIds', ['shell-1', 'shell-2']);
    expect(collapseStoreMock.panelUserSize['task:task-1:collapsed:shell-section']).toBeUndefined();
    expect((container.querySelector('#task-1-shell-body') as HTMLElement).style.display).toBe(
      'grid',
    );

    // Collapse again so the shrink below exercises the count===0 clear itself
    // instead of riding on the growth expansion's already-cleared flag.
    setTaskSectionCollapsed('task-1', 'shell-section', true);
    expect(collapseStoreMock.panelUserSize['task:task-1:collapsed:shell-section']).toBe(1);
    expect((container.querySelector('#task-1-shell-body') as HTMLElement).style.display).toBe(
      'none',
    );

    // The last shell exiting on its own also clears the flag, so a shell
    // opened later never starts hidden; without shells the section is
    // toolbar-only again.
    setTask('shellAgentIds', []);
    expect(collapseStoreMock.panelUserSize['task:task-1:collapsed:shell-section']).toBeUndefined();
    expect(toggle()).toBeNull();
    expect(container.querySelector('.shell-toolbar-panel')).not.toBeNull();
    expect(container.querySelector('.shell-terminals-row')).toBeNull();
  });
});
