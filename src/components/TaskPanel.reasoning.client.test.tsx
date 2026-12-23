import { expectDefined } from '../store/test-helpers';
import {
  For,
  Show,
  createComputed,
  createEffect,
  createRoot,
  createSignal,
  ErrorBoundary,
  onCleanup,
  type ComponentProps,
  type JSX,
} from 'solid-js';
import { render } from 'solid-js/web';
import { createStore } from 'solid-js/store';
import { afterEach, beforeAll, expect, it, onTestFinished, vi } from 'vitest';
import { TaskPanel } from './TaskPanel';
import { IPC } from '../../electron/ipc/channels';
import type { ChangedFile, CommitInfo } from '../ipc/types';
import { invoke } from '../lib/ipc';
import { topDialog } from '../lib/dialog-stack';
import {
  store,
  uncollapseTask,
  openCanvasReasoning,
  openCanvasMindMap,
  openCanvasDocument,
  activateCanvasTab,
  showNotification,
  toggleFocusMode,
  setTaskFocusedPanel,
  recordTaskFocusedPanel,
  setShowCards,
  setActiveTask,
  referenceTourCard,
  setDocTourCards,
  setAgentTourFocus,
  setTaskSideCollapsed,
} from '../store/store';
import { openThread } from '../store/agent-threads';
import { setStore as setCoreStore } from '../store/core';
import { answerVisualizationOffer, offerVisualization } from '../store/visualization-offers';
import { NEEDS_USER_HOLD_MS } from '../lib/settled-flag';
import { GIST_LABEL } from '../lib/understanding-tour';
import type { Task } from '../store/types';
import type { FinishDialog } from './FinishDialog';
import { UNCOMMITTED_SELECTION } from './CommitNavBar';
import type { DiffViewerDialog } from './DiffViewerDialog';
import type { TaskNotesBody } from './TaskNotesBody';
import type { UnderstandingTourDialog } from './UnderstandingTourDialog';
import type { TaskTourDialog } from '../documents/tour/TaskTourDialog';

// Understanding tours stream through Channel, so the panel's ipc mock provides one.
const fileInventory = vi.hoisted(() => ({
  report: (_count: number) => {},
  isActive: (): boolean => false,
  isShown: (): boolean => false,
  mounts: 0,
  disposals: 0,
}));

/** The pane beside the terminals whose stand-in throws; backed by a signal below. */
const panes = vi.hoisted(() => ({ broken: (): string | null => null }));
const [brokenPane, setBrokenPane] = createSignal<string | null>(null);
panes.broken = brokenPane;
const pane = vi.hoisted(() => (name: string) => () => {
  if (panes.broken() === name) throw new Error(`${name} broke`);
  return undefined;
});

const parentNavigation = vi.hoisted(() => ({ setCollapsed: (_value: boolean) => {} }));
const pending = vi.hoisted(() => ({ set: (_action: unknown) => {} }));
const terminalDialog = vi.hoisted(() => ({ open: () => {} }));
const chat = vi.hoisted(() => ({ offerPlace: (_place: HTMLElement | undefined) => {} }));
const projectStub = vi.hoisted(() => ({ value: undefined as unknown }));
const viewport = vi.hoisted(() => ({ set: (_taskId: string, _visibility: string) => {} }));
const focusedPanel = vi.hoisted(() => ({ set: (_panel: string | undefined) => {} }));
// How long the canvas document says it is; the canvas offers a tour of a long one only.
const canvasDoc = vi.hoisted(() => ({ chars: 0 }));

const channels = vi.hoisted(
  () =>
    [] as {
      onmessage: ((message: { type: string; text?: string; exitCode?: number }) => void) | null;
      dispose: () => void;
    }[],
);

vi.mock('../store/store', async () => {
  const core = await vi.importActual<typeof import('../store/core')>('../store/core');
  const [store, setStore] = createStore({
    activeTaskId: 'other-task',
    tasks: { parent: { id: 'parent', name: 'Parent task', collapsed: false } },
    focusMode: false,
    taskSplitMode: {} as Record<string, unknown>,
    taskSideCollapsed: false,
    themePreset: 'obsidian',
    showPlans: true,
    focusedPanel: { task: 'prompt' },
    showPromptInput: true,
    taskGitStatus: {},
    // The shared tile is in view, so its panel reads git.
    taskViewportVisibility: { task: 'visible' } as Record<string, string>,
    askCodeProvider: 'minimax',
    agentEnvFiles: {},
    showCards: true,
    docTourCards: false,
    agentTourFocus: false,
    pendingAction: null as unknown,
  });
  pending.set = (action: unknown) => setStore('pendingAction', action);
  parentNavigation.setCollapsed = (value: boolean) =>
    setStore('tasks', 'parent', 'collapsed', value);
  viewport.set = (taskId: string, visibility: string) =>
    setStore('taskViewportVisibility', taskId, visibility);
  focusedPanel.set = (panel) => setStore('focusedPanel', { task: panel });
  return {
    store,
    getProject: () => projectStub.value,
    cleansUpOnMerge: () => true,
    isPanelFocused: () => false,
    openCanvasReasoning: vi.fn(),
    openCanvasMindMap: vi.fn(),
    openCanvasBrowser: vi.fn(),
    openCanvasDocument: vi.fn(),
    referenceTourCard: vi.fn(),
    showNotification: vi.fn(),
    registerAction: vi.fn(),
    unregisterAction: vi.fn(),
    activateCanvasTab: vi.fn(),
    isTaskCanvasVisible: () => true,
    getPanelUserSize: () => undefined,
    deletePanelUserSize: vi.fn(),
    setPanelUserSize: vi.fn(),
    setTaskSplitMode: vi.fn(),
    setTaskSideCollapsed: (on: boolean) => setStore('taskSideCollapsed', on),
    isSideColumnPanel: (panel: string) => ['notes', 'changed-files'].includes(panel),
    registerFocusFn: vi.fn(),
    unregisterFocusFn: vi.fn(),
    setActiveAgent: vi.fn(),
    setTaskFocusedPanel: vi.fn((_taskId: string, panel: string) =>
      setStore('focusedPanel', 'task', panel),
    ),
    recordTaskFocusedPanel: vi.fn((_taskId: string, panel: string) =>
      setStore('focusedPanel', 'task', panel),
    ),
    triggerFocus: vi.fn(),
    setActiveTask: (id: string) => setStore('activeTaskId', id),
    activateTaskFromPointer: (id: string) => setStore('activeTaskId', id),
    uncollapseTask: vi.fn(),
    clearPendingAction: () => setStore('pendingAction', null),
    // Also in the app's store, where shared checks such as isSoloTaskColumn read it.
    toggleFocusMode: (on?: boolean) => {
      const next = on ?? !store.focusMode;
      setStore('focusMode', next);
      core.setStore('focusMode', next);
    },
    setShowCards: (on: boolean) => setStore('showCards', on),
    setDocTourCards: (on: boolean) => setStore('docTourCards', on),
    setAgentTourFocus: (on: boolean) => setStore('agentTourFocus', on),
    // One card stands in for all of them, so cards follow the master switch.
    enabledCards: () => (store.showCards ? [{ id: 'notes', slots: [] }] : []),
    isTaskPromptInputShown: (task?: { promptInputRevealed?: boolean }) =>
      store.showPromptInput || task?.promptInputRevealed === true,
    showCanvasContext: vi.fn(),
    runsInDocker: (task: Task) => task.dockerMode === true,
  };
});
// Where a thread opens has its own tests; here only which task it was asked for.
vi.mock('../store/agent-threads', async (importOriginal) => {
  const { setActiveTask } = await import('../store/store');
  return {
    ...(await importOriginal<typeof import('../store/agent-threads')>()),
    openThread: vi.fn((id: string) => setActiveTask(id)),
  };
});
vi.mock('../lib/theme', () => ({ theme: {} }));
vi.mock('../lib/ipc', () => ({
  invoke: vi.fn(() => Promise.resolve(undefined)),
  Channel: class {
    onmessage = null;
    dispose = vi.fn();
    constructor() {
      channels.push(this);
    }
  },
}));
// The terminal builds before the panel's JSX, as its confirms and viewers do.
vi.mock('./TaskAITerminal', async () => {
  const { Dialog } = await import('./Dialog');
  const { activateTaskFromPointer } = await import('../store/store');
  return {
    TaskAITerminal: (props: {
      onReview?: (path?: string, line?: number) => void;
      onOpenInSidePanel?: (path: string) => void;
      onCardsPlace?: (place: HTMLElement | undefined) => void;
    }) => {
      const [confirming, setConfirming] = createSignal(false);
      terminalDialog.open = () => setConfirming(true);
      // eslint-disable-next-line solid/reactivity -- the test calls it, as the chat would
      chat.offerPlace = (place) => props.onCardsPlace?.(place);
      return (
        <div class="test-terminal">
          <Dialog
            open={confirming()}
            onClose={() => setConfirming(false)}
            ariaLabel="Restart agent"
          >
            <button class="test-terminal-confirm" />
          </Dialog>
          {/* Like the card line, which opens a card without switching tasks. */}
          <button
            class="test-keeps-background"
            data-keeps-task-in-background
            onClick={(event) => event.stopPropagation()}
          />
          {/* Like Later or a right-click menu: a menu that takes focus as it opens. */}
          <button
            class="test-open-menu"
            onClick={(event) => {
              event.stopPropagation();
              const menu = document.createElement('div');
              menu.setAttribute('role', 'menu');
              menu.tabIndex = -1;
              document.body.append(menu);
              menu.focus();
            }}
          />
          {/* Like a link to another task that doesn't opt out. */}
          <button
            class="test-open-other"
            onClick={(event) => {
              event.stopPropagation();
              activateTaskFromPointer('parent');
            }}
          />
          {/* Like Detach or the chat view switch: the button keeps its click to itself. */}
          <button
            class="test-terminal-restart"
            onClick={(event) => {
              event.stopPropagation();
              setConfirming(true);
            }}
          />
          <button
            class="test-side-panel"
            onClick={() => props.onOpenInSidePanel?.('docs/plan.md')}
          />
          Scrollback
          <button
            class="test-chat-review"
            disabled={!props.onReview}
            onClick={() => props.onReview?.()}
          >
            Review
          </button>
          <button class="test-chat-review-file" onClick={() => props.onReview?.('src/app.ts', 20)}>
            Review file
          </button>
        </div>
      );
    },
  };
});
vi.mock('./cards/CardLine', () => ({
  CardLine: () => <div class="test-card-line" />,
}));
vi.mock('./cards/CardsPane', () => ({
  CardsPane: () => <div class="test-cards-pane">{pane('cards')()}</div>,
}));
vi.mock('./PromptInput', () => ({
  PromptInput: (props: { ref?: (el: HTMLTextAreaElement) => void }) => (
    <textarea class="test-prompt" value="Draft" ref={(el) => props.ref?.(el)} />
  ),
}));
// A real Dialog with state of its own: a typed note and work it has started.
vi.mock('./CloseTaskDialog', async () => {
  const { Dialog } = await import('./Dialog');
  return {
    CloseTaskDialog: (props: { open: boolean; onDone: () => void }) => {
      const [running, setRunning] = createSignal(false);
      return (
        <Dialog open={props.open} onClose={() => props.onDone()} ariaLabel="Close task">
          <textarea class="test-close-note" />
          <button class="test-close-start" onClick={() => setRunning(true)}>
            {running() ? 'Running' : 'Start'}
          </button>
        </Dialog>
      );
    },
  };
});
vi.mock('./FinishDialog', () => ({
  FinishDialog: (props: ComponentProps<typeof FinishDialog>) => (
    <Show when={props.open}>
      <output class="test-finish-cleanup">{String(props.initialCleanup)}</output>
      <button
        class="test-evidence-review"
        onClick={() => {
          props.onClose();
          props.onDiffFileClick({
            path: 'src/earlier.ts',
            status: 'M',
            lines_added: 1,
            lines_removed: 0,
            committed: true,
          });
        }}
      >
        Review evidence file
      </button>
    </Show>
  ),
}));
vi.mock('./DiffViewerDialog', () => ({
  DiffViewerDialog: (props: ComponentProps<typeof DiffViewerDialog>) => (
    <div
      class="test-diff"
      data-open={props.scrollToFile !== null}
      data-file={props.scrollToFile}
      data-line={props.scrollToLine ?? ''}
      data-commit={props.selectedCommit ?? 'all'}
      data-findings={props.findingProvider ? (props.findingProvider.request?.label ?? 'auto') : ''}
    >
      <button class="test-diff-select" onClick={() => props.onCommitNavigate?.('old-commit')}>
        Select commit
      </button>
      <button
        class="test-diff-uncommitted"
        onClick={() => props.onCommitNavigate?.(UNCOMMITTED_SELECTION)}
      >
        Select uncommitted changes
      </button>
      <button class="test-diff-close" onClick={() => props.onClose()}>
        Close
      </button>
    </div>
  ),
}));
vi.mock('./PlanViewerDialog', () => ({
  PlanViewerDialog: (props: { open: boolean }) => (
    <div class="test-plan-viewer" data-open={props.open} />
  ),
}));
vi.mock('./EditProjectDialog', () => ({ EditProjectDialog: () => null }));
vi.mock('./TaskActions', () => ({
  TaskActions: (props: { onFinish: () => void }) => (
    // Like the real button, which keeps the click from activating the column.
    <button
      class="test-finish-open"
      onClick={(e) => {
        e.stopPropagation();
        props.onFinish();
      }}
    >
      Finish
    </button>
  ),
}));
vi.mock('./TaskTitleBar', () => ({
  TaskTitleBar: (props: { taskActions?: JSX.Element; onClose: () => void }) => (
    <div class="test-title-bar">
      {props.taskActions}
      <button
        class="test-close-open"
        onClick={(e) => {
          e.stopPropagation();
          props.onClose();
        }}
      >
        Close task
      </button>
    </div>
  ),
}));
vi.mock('./TaskBranchInfoBar', () => ({ TaskBranchInfoBar: () => null }));
vi.mock('./TaskBranchAdoptionBanner', () => ({ TaskBranchAdoptionBanner: () => null }));
vi.mock('./TaskSuperProductivityBanner', () => ({ TaskSuperProductivityBanner: () => null }));
vi.mock('./TaskNotesBody', async (importOriginal) => ({
  notesMinHeight: (await importOriginal<typeof import('./TaskNotesBody')>()).notesMinHeight,
  TOUR_FOOTER_HEIGHT: (await importOriginal<typeof import('./TaskNotesBody')>()).TOUR_FOOTER_HEIGHT,
  TaskNotesBody: (props: ComponentProps<typeof TaskNotesBody>) => (
    <div>
      {pane('notes')()}
      <textarea class="test-notes" />
      <button class="test-plan-tour" onClick={() => props.onPlanTour()}>
        Take tour
      </button>
      <button class="test-plan-fullscreen" onClick={() => props.onPlanFullscreen()}>
        Fullscreen
      </button>
      <Show when={props.task.agentTour}>
        <button class="test-agent-tour" onClick={() => props.onAgentTour?.()}>
          Agent tour
        </button>
      </Show>
    </div>
  ),
}));
vi.mock('./UnderstandingTourDialog', () => ({
  UnderstandingTourDialog: (props: ComponentProps<typeof UnderstandingTourDialog>) => (
    <div
      class="test-understanding"
      data-open={props.open}
      data-subject={props.tour.subject()}
      data-kind={props.tour.kind() ?? ''}
      data-gist={props.tour.tour()?.cards[props.tour.step()]?.title ?? ''}
    >
      <button class="test-understanding-close" onClick={() => props.onClose()}>
        Close
      </button>
      <button
        class="test-understanding-ref"
        data-in-diff={String(props.changes?.has('file-0.ts') ?? false)}
        onClick={() => props.changes?.open('file-0.ts', 12)}
      >
        file-0.ts:12
      </button>
      <Show when={props.focusView}>
        {(view) => (
          <button class="test-understanding-focus" onClick={() => view().open()}>
            Focus view
          </button>
        )}
      </Show>
    </div>
  ),
}));
// The tour view of a plan or document: what it shows of the tour it was handed.
vi.mock('../documents/tour/TaskTourDialog', () => ({
  TaskTourDialog: (props: ComponentProps<typeof TaskTourDialog>) => (
    <div
      class="test-page-tour"
      data-open={props.host.tour.active()}
      data-subject={props.host.tour.controller.subject()}
      data-kind={props.host.tour.controller.kind() ?? ''}
    >
      <button class="test-page-tour-improve" onClick={() => props.onImprove?.('Improve the plan.')}>
        Improve the document
      </button>
      <button class="test-page-tour-close" onClick={() => props.host.tour.stop()}>
        Close
      </button>
      <button
        class="test-page-tour-ref"
        onClick={() => props.host.tour.played?.openRef({ filePath: 'file-0.ts', line: 12 })}
      >
        file-0.ts:12
      </button>
      <Show when={props.onCardView}>
        {(toCards) => (
          <button class="test-page-tour-cards" onClick={() => toCards()()}>
            Cards
          </button>
        )}
      </Show>
    </div>
  ),
}));
vi.mock('./TaskChangedFilesSection', () => ({
  TaskChangedFilesSection: (props: {
    onFilesChange?: (files: ChangedFile[]) => void;
    commitList: CommitInfo[];
    isActive: boolean;
    isShown: boolean;
  }) => {
    fileInventory.mounts++;
    createEffect(() => {
      const report = props.onFilesChange;
      fileInventory.report = (count) =>
        report?.(
          Array.from({ length: count }, (_, i) => ({
            path: `file-${i}.ts`,
            lines_added: 1,
            lines_removed: 0,
            status: 'M',
            committed: true,
          })),
        );
    });
    createEffect(() => {
      const active = props.isActive;
      fileInventory.isActive = () => active;
    });
    createEffect(() => {
      const shown = props.isShown;
      fileInventory.isShown = () => shown;
    });
    onCleanup(() => fileInventory.disposals++);
    return (
      <div class="test-files">
        {pane('files')()}
        <For each={props.commitList}>
          {(commit) => <span data-commit-hash={commit.hash}>{commit.message}</span>}
        </For>
      </div>
    );
  },
}));
vi.mock('./TaskShellSection', async (importOriginal) => ({
  shellSectionMinHeight: (await importOriginal<typeof import('./TaskShellSection')>())
    .shellSectionMinHeight,
  TaskShellSection: () => <div class="test-shells" />,
}));
vi.mock('./CanvasFilePicker', () => ({ CanvasFilePicker: () => null }));
vi.mock('./TaskCanvasDocument', () => ({
  TaskCanvasDocument: (props: { onLength?: (chars: number) => void }) => {
    createEffect(() => props.onLength?.(canvasDoc.chars));
    return <textarea class="test-canvas" />;
  },
}));
vi.mock('./ConfirmDialog', () => ({ ConfirmDialog: () => null }));
vi.mock('./TaskClosingOverlay', () => ({ TaskClosingOverlay: () => null }));
vi.mock('./SubTaskStrip', () => ({ SubTaskStrip: () => null }));
vi.mock('./TaskReasoningGraphHost', () => ({
  TaskReasoningGraphHost: () => <textarea class="test-graph" />,
}));

// A cold transform of these lazy modules exceeds the default 10s hook timeout
// when the whole client suite runs in parallel (pre-push hook).
const COLD_TRANSFORM_TIMEOUT_MS = 60_000;
let dispose: (() => void) | undefined;
// The graph canvases and document tabs are lazy-loaded; transform them before the tests poll for them.
beforeAll(async () => {
  await Promise.all([
    import('./TaskMindMap'),
    import('./TaskReasoningGraphHost'),
    import('./TaskCanvasDocument'),
  ]);
}, COLD_TRANSFORM_TIMEOUT_MS);

afterEach(() => {
  dispose?.();
  toggleFocusMode(false);
  setDocTourCards(false);
  setAgentTourFocus(false);
  setTaskFocusedPanel('task', 'prompt');
  setTaskSideCollapsed(false);
  document.body.replaceChildren();
  channels.length = 0;
  canvasDoc.chars = 0;
  vi.mocked(showNotification).mockClear();
  vi.mocked(referenceTourCard).mockClear();
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockResolvedValue(undefined);
  vi.useRealTimers();
});

it('opens a terminal Markdown link in the side panel and moves focus there', async () => {
  const task: Task = {
    id: 'task',
    name: 'Task',
    projectId: 'project',
    agentIds: ['agent'],
    shellAgentIds: [],
    notes: '',
    gitIsolation: 'none',
    branchName: '',
    worktreePath: '/tmp/task',
    lastPrompt: '',
  };
  const container = document.createElement('div');
  document.body.append(container);
  dispose = render(() => <TaskPanel task={task} isActive />, container);
  vi.mocked(setTaskFocusedPanel).mockClear();
  container.querySelector<HTMLButtonElement>('.test-side-panel')?.click();
  expect(openCanvasDocument).toHaveBeenCalledWith('task', 'docs/plan.md');
  // Queued so the clicked agent pane, which selects itself as the click bubbles, does not win.
  expect(setTaskFocusedPanel).not.toHaveBeenCalledWith('task', 'canvas');
  await Promise.resolve();
  expect(setTaskFocusedPanel).toHaveBeenLastCalledWith('task', 'canvas');

  // A task switch before the microtask leaves the newly active task's focus alone.
  vi.mocked(setTaskFocusedPanel).mockClear();
  container.querySelector<HTMLButtonElement>('.test-side-panel')?.click();
  setActiveTask('other-task');
  await Promise.resolve();
  expect(setTaskFocusedPanel).not.toHaveBeenCalledWith('task', 'canvas');
});

it('hides the card line while cards are off', () => {
  const task: Task = {
    id: 'task',
    name: 'Task',
    projectId: 'project',
    agentIds: ['agent'],
    shellAgentIds: [],
    notes: '',
    gitIsolation: 'none',
    branchName: '',
    worktreePath: '/tmp/task',
    lastPrompt: '',
  };
  const container = document.createElement('div');
  document.body.append(container);
  dispose = render(() => <TaskPanel task={task} isActive />, container);
  const line = () => container.querySelector('.test-card-line');
  const header = expectDefined(container.querySelector<HTMLElement>('.task-header-stack'));
  expect(line()).not.toBeNull();
  // Title 38px + card line 28px + branch bar 28px; only the setting changes it.
  expect(header.style.flex).toBe('0 0 94px');
  setShowCards(false);
  try {
    expect(line()).toBeNull();
    expect(header.style.flex).toBe('0 0 66px');
  } finally {
    setShowCards(true);
  }
});

it('puts Finish at the end of the card line, and back in the title row without one', () => {
  const container = document.createElement('div');
  document.body.append(container);
  dispose = render(() => <TaskPanel task={agentTask()} isActive />, container);
  const finishRow = () => container.querySelector('.test-finish-open')?.parentElement?.className;
  // The card row leaves the whole title row to the title.
  expect(finishRow()).toBe('task-card-row-actions');
  expect(container.querySelectorAll('.test-finish-open')).toHaveLength(1);
  setShowCards(false);
  try {
    expect(finishRow()).toBe('test-title-bar');
    expect(container.querySelectorAll('.test-finish-open')).toHaveLength(1);
  } finally {
    setShowCards(true);
  }
});

function agentTask(): Task {
  return {
    id: 'task',
    name: 'Task',
    projectId: 'project',
    agentIds: ['agent'],
    shellAgentIds: [],
    notes: '',
    gitIsolation: 'none',
    branchName: '',
    worktreePath: '/tmp/task',
    lastPrompt: '',
  };
}

it.each(['cards', 'notes', 'files'])(
  "keeps the task's terminals when its %s crash, and brings them back on Retry",
  (name) => {
    const container = document.createElement('div');
    document.body.append(container);
    const columnCrash = vi.fn();
    // Wide enough for the split, where all three have a pane beside the shells.
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
    dispose = render(
      () => (
        <ErrorBoundary fallback={(err) => void columnCrash(err)}>
          <TaskPanel
            task={{ ...agentTask(), gitIsolation: 'worktree', branchName: 'work' }}
            isActive
          />
        </ErrorBoundary>
      ),
      container,
    );
    const terminals = ['.test-terminal', '.test-shells'].map((selector) =>
      expectDefined(container.querySelector(selector), selector),
    );
    setBrokenPane(name);
    onTestFinished(() => void setBrokenPane(null));
    expect(columnCrash).not.toHaveBeenCalled();
    expect(container.textContent).toContain(`${name} broke`);
    expect(terminals.every((terminal) => terminal.isConnected)).toBe(true);

    setBrokenPane(null);
    const retry = [...container.querySelectorAll('button')].find(
      (el) => el.textContent?.trim() === 'Retry',
    );
    expectDefined(retry).click();
    expect(container.textContent).not.toContain('broke');
    expect(terminals.every((terminal) => terminal.isConnected)).toBe(true);
  },
);

it.each<[string, Partial<Task>, string]>([
  ['a task of your own', {}, 'auto'],
  ['one that opened a pull request itself', { prUrl: 'https://github.com/o/r/pull/5' }, 'auto'],
  ['one on an issue', { githubUrl: 'https://github.com/o/r/issues/5' }, 'auto'],
  ['one started from a pull request', { githubUrl: 'https://github.com/o/r/pull/5' }, 'Run ESLint'],
  ['one made from such a task', { foreignCode: true }, 'Run ESLint'],
  ['an imported worktree', { externalWorktree: true }, 'Run ESLint'],
  ['a Docker task', { dockerMode: true, githubUrl: 'https://github.com/o/r/pull/5' }, ''],
])('loads the lint findings of %s by its rule', (_name, fields, findings) => {
  const container = document.createElement('div');
  document.body.append(container);
  const task: Task = { ...agentTask(), gitIsolation: 'worktree', branchName: 'work', ...fields };
  dispose = render(() => <TaskPanel task={task} isActive />, container);
  expect(expectDefined(container.querySelector<HTMLElement>('.test-diff')).dataset.findings).toBe(
    findings,
  );
});

it("shows the agent's cards in the place its chat offers, else under its terminal", () => {
  const task: Task = {
    ...agentTask(),
    taskSuggestions: [
      {
        id: 'suggestion_ab12cd34',
        title: 'Fix stale README badge',
        tldr: 'The badge points at a removed workflow.',
        prompt: 'Update README.md to use the ci.yml badge.',
        createdAt: 1,
        status: 'pending',
      },
    ],
    finishRequest: {
      closes: [],
      followUps: [],
      userApproved: false,
      headSha: 'abc1234def5678',
      requestedAt: 1,
    },
  };
  // The offer and the finish request are read from the store by the task's id.
  setCoreStore('tasks', { task });
  offerVisualization('task', { name: 'Rain radar', html: '<p>rain</p>' });
  onTestFinished(() => {
    answerVisualizationOffer('task', false);
    setCoreStore('tasks', { task: undefined });
  });
  const container = document.createElement('div');
  document.body.append(container);
  dispose = render(() => <TaskPanel task={task} isActive />, container);
  const names = (root: HTMLElement) =>
    Array.from(
      root.querySelectorAll('.test-terminal, .task-suggestions'),
      (element) => element.getAttribute('aria-label') ?? 'Terminal',
    );
  const cards = ['Suggested tasks', 'Offered visualization', 'Finish request'];
  expect(names(container)).toEqual(['Terminal', ...cards]);

  const place = document.createElement('div');
  chat.offerPlace(place);
  expect(names(place)).toEqual(cards);
  expect(names(container)).toEqual(['Terminal']);

  chat.offerPlace(undefined);
  expect(names(container)).toEqual(['Terminal', ...cards]);
});

it('caps the cards pane lower when shell terminals share the column, so they keep room', () => {
  const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
  try {
    toggleFocusMode(true);
    const container = document.createElement('div');
    document.body.append(container);
    dispose = render(
      () => (
        <TaskPanel
          task={{ ...agentTask(), gitIsolation: 'worktree', shellAgentIds: ['shell-1'] }}
          isActive
        />
      ),
      container,
    );
    const cardsCell = expectDefined(
      container.querySelector('.test-cards-pane')?.closest<HTMLElement>('.rp-cell'),
    );
    expect(cardsCell.style.maxHeight).toBe('min(25%, 300px)');
  } finally {
    toggleFocusMode(false);
    width.mockRestore();
  }
});

it('puts the side panel beside the terminal from 860px wide, stacking it below that', () => {
  const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get');
  try {
    toggleFocusMode(true);
    for (const [px, split] of [
      [900, true],
      [800, false],
    ] as const) {
      width.mockReturnValue(px);
      const container = document.createElement('div');
      document.body.append(container);
      dispose = render(
        () => <TaskPanel task={{ ...agentTask(), gitIsolation: 'worktree' }} isActive />,
        container,
      );
      // The cards pane exists only in the split view's side column.
      expect(container.querySelector('.test-cards-pane') !== null).toBe(split);
      dispose();
      dispose = undefined;
      container.remove();
    }
  } finally {
    toggleFocusMode(false);
    width.mockRestore();
  }
});

it('shows the cards as a pane above the changed files in the split view, not in the header', () => {
  const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
  try {
    toggleFocusMode(true);
    const container = document.createElement('div');
    document.body.append(container);
    dispose = render(
      () => <TaskPanel task={{ ...agentTask(), gitIsolation: 'worktree' }} isActive />,
      container,
    );
    const cardsCell = expectDefined(
      container.querySelector('.test-cards-pane')?.closest<HTMLElement>('.rp-cell'),
    );
    const filesCell = expectDefined(
      container.querySelector('.test-files')?.closest<HTMLElement>('.rp-cell'),
    );
    expect(cardsCell.parentElement).toBe(filesCell.parentElement);
    expect(cardsCell.parentElement?.querySelector(':scope > .rp-cell')).toBe(cardsCell);
    // Sized to its cards up to a cap, so the panes below keep their room.
    expect(cardsCell.style.maxHeight).toBe('45%');
    expect(
      cardsCell.compareDocumentPosition(filesCell) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(container.querySelector('.test-card-line')).toBeNull();
    // Title 38px + branch bar 28px: the pane took over from the card line.
    const header = expectDefined(container.querySelector<HTMLElement>('.task-header-stack'));
    expect(header.style.flex).toBe('0 0 66px');
    setShowCards(false);
    expect(container.querySelector('.test-cards-pane')).toBeNull();
  } finally {
    setShowCards(true);
    toggleFocusMode(false);
    width.mockRestore();
  }
});

const tourCard = (title: string, label = 'KEY DECISION') => ({
  label,
  title,
  body: 'Body text.',
  tone: 'neutral',
});
const TOUR_JSON = JSON.stringify({
  gist: tourCard('Gist title', GIST_LABEL),
  cards: [tourCard('One'), tourCard('Two')],
});

/** Drains the microtask queue the tour controller awaits. */
async function flush() {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

function finishTourStream() {
  channels[0]?.onmessage?.({ type: 'chunk', text: TOUR_JSON });
  channels[0]?.onmessage?.({ type: 'done', exitCode: 0 });
}

it.each([undefined, 'landed_pending_review'] as const)(
  'opens chat review for active and landed tasks (%s) and resets stale commit filters',
  (landingState) => {
    const task: Task = {
      id: 'task',
      name: 'Task',
      projectId: 'project',
      agentIds: [],
      shellAgentIds: [],
      notes: '',
      gitIsolation: 'worktree',
      branchName: 'task-branch',
      worktreePath: '/tmp/task',
      lastPrompt: '',
      landingState,
    };
    const container = document.createElement('div');
    document.body.append(container);
    dispose = render(() => <TaskPanel task={task} isActive />, container);
    const click = (selector: string) =>
      expectDefined(container.querySelector<HTMLButtonElement>(selector)).click();
    const diff = () => expectDefined(container.querySelector<HTMLElement>('.test-diff'));
    click('.test-chat-review');
    expect(diff().dataset.open).toBe('true');
    expect(diff().dataset.commit).toBe('all');
    click('.test-diff-select');
    expect(diff().dataset.commit).toBe('old-commit');
    click('.test-diff-close');
    expect(diff().dataset.open).toBe('false');
    click('.test-chat-review-file');
    expect(diff().dataset.open).toBe('true');
    expect(diff().dataset.file).toBe('src/app.ts');
    expect(diff().dataset.line).toBe('20');
    expect(diff().dataset.commit).toBe('all');
  },
);

it.each(['reasoning', 'mindmap'] as const)(
  'gives the %s canvas the larger share in focus mode and keeps every pane',
  async (kind) => {
    const [task, setTask] = createStore<Task>({
      id: 'task',
      name: 'Task',
      projectId: 'project',
      agentIds: ['agent'],
      shellAgentIds: [],
      // Exercise the pane with an existing note.
      notes: 'Saved notes',
      gitIsolation: 'none',
      branchName: '',
      worktreePath: '/tmp/task',
      lastPrompt: '',
      canvasOpen: true,
      canvasTabs: [{ kind: 'markdown', path: 'notes.md' }],
      canvasActiveTab: 'markdown:notes.md',
    });
    vi.mocked(kind === 'reasoning' ? openCanvasReasoning : openCanvasMindMap).mockImplementation(
      () =>
        setTask({
          canvasTabs: [{ kind: 'markdown', path: 'notes.md' }, { kind }],
          canvasActiveTab: kind,
        }),
    );
    vi.mocked(activateCanvasTab).mockImplementation((_, key) => setTask('canvasActiveTab', key));
    const container = document.createElement('div');
    container.className = 'task-workspace';
    const code = document.createElement('div');
    code.className = 'task-workspace-code';
    container.append(code);
    document.body.append(container);
    const [active, setActive] = createSignal(true);
    dispose = render(() => <TaskPanel task={task} isActive={active()} />, code);
    const terminal = container.querySelector('.test-terminal');
    const prompt = expectDefined(container.querySelector<HTMLTextAreaElement>('.test-prompt'));
    expect(terminal).not.toBeNull();
    prompt.value = 'Draft';
    const notes = expectDefined(container.querySelector<HTMLTextAreaElement>('.test-notes'));
    const canvas = await vi.waitFor(() =>
      expectDefined(container.querySelector<HTMLTextAreaElement>('.test-canvas')),
    );
    notes.value = 'Unsaved notes';
    canvas.value = 'Unsaved Markdown';
    expectDefined(
      container.querySelector<HTMLButtonElement>('[title="Open another canvas"]'),
    ).click();
    // The menu floats over the window, outside the panel.
    expectDefined(
      [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
        (button) => button.textContent === (kind === 'reasoning' ? 'Reasoning' : 'Mind map'),
      ),
    ).click();
    const graphSelector = kind === 'reasoning' ? '.test-graph' : '.mindmap-editor';
    const graph = await vi.waitFor(() =>
      expectDefined(
        container.querySelector<HTMLTextAreaElement>(`.task-canvas-reasoning ${graphSelector}`),
      ),
    );
    graph.value = 'Held graph state';
    const canvasCell = expectDefined(graph.closest<HTMLElement>('.rp-cell'));
    const mainCell = expectDefined(
      canvasCell.parentElement?.querySelector<HTMLElement>(':scope > .rp-cell'),
    );
    expect(mainCell).not.toBe(canvasCell);
    expect(canvasCell.style.flexGrow).toBe('0');
    for (let visit = 0; visit < 3; visit++) {
      toggleFocusMode(true);
      expect(canvasCell.style.flexGrow).toBe('2');
      expect(mainCell.style.flexGrow).toBe('1');
      expect(container.querySelector(`.task-canvas-reasoning ${graphSelector}`)).toBe(graph);
      expect(container.querySelector('.test-terminal')).toBe(terminal);
      expect(container.querySelector('.test-prompt')).toBe(prompt);
      prompt.value = 'Edited draft';
      toggleFocusMode(false);
      expect(canvasCell.style.flexGrow).toBe('0');
      expect(container.querySelector('.test-terminal')).toBe(terminal);
      expect(container.querySelector('.test-prompt')).toBe(prompt);
      expect(prompt.value).toBe('Edited draft');
      expect(container.querySelector(`.task-canvas-reasoning ${graphSelector}`)).toBe(graph);
      expect(graph.value).toBe('Held graph state');
      expect(container.querySelector('.test-notes')).toBe(notes);
      expect(container.querySelector('.test-canvas')).toBe(canvas);
      expect(notes.value).toBe('Unsaved notes');
      expect(canvas.value).toBe('Unsaved Markdown');
    }
    // Only the active tile is the whole window; a hidden one keeps its side-panel split.
    toggleFocusMode(true);
    setActive(false);
    expect(canvasCell.style.flexGrow).toBe('0');
    setActive(true);
    expect(canvasCell.style.flexGrow).toBe('2');
    toggleFocusMode(false);
  },
);

function mountPlanTask() {
  const [task, setTask] = createStore<Task>({
    id: 'task',
    name: 'Task',
    projectId: 'project',
    agentIds: [],
    shellAgentIds: [],
    notes: '',
    gitIsolation: 'worktree',
    branchName: 'task-branch',
    worktreePath: '/tmp/task',
    lastPrompt: '',
    planContent: '# Plan',
    planFileName: 'plan.md',
  });
  const container = document.createElement('div');
  document.body.append(container);
  const [active, setActive] = createSignal(true);
  dispose = render(() => <TaskPanel task={task} isActive={active()} />, container);
  return {
    setTask,
    setActive,
    container,
    // Collapsing a task unmounts its panel; expanding it mounts a fresh one.
    remount: () => {
      dispose?.();
      dispose = render(() => <TaskPanel task={task} isActive={active()} />, container);
    },
    click: (selector: string) =>
      expectDefined(container.querySelector<HTMLButtonElement>(selector)).click(),
    tourState: () =>
      expectDefined(container.querySelector<HTMLElement>('.test-understanding')).dataset,
    /** The plan's tour view, which loads on the first request for a tour. */
    pageTour: async () =>
      (
        await vi.waitFor(() =>
          expectDefined(container.querySelector<HTMLElement>('.test-page-tour')),
        )
      ).dataset,
  };
}

it('generates a plan tour in the background and plays it on the plan on the next click', async () => {
  const { click, tourState, pageTour, container } = mountPlanTask();

  // Nothing of the tour view exists before a tour is asked for.
  expect(container.querySelector('.test-page-tour')).toBeNull();

  click('.test-plan-tour');
  const page = await pageTour();
  await flush();
  // Generation runs behind the panel: the plan's tour view stays closed.
  expect(page.subject).toBe('plan.md');
  expect(page.kind).toBe('plan');
  expect(page.open).toBe('false');
  expect(showNotification).not.toHaveBeenCalled();

  finishTourStream();
  await flush();
  expect(showNotification).toHaveBeenCalledWith('Tour ready: plan.md');
  expect(page.open).toBe('false');

  click('.test-plan-tour');
  expect(page.open).toBe('true');
  // A plan plays on its own page; the cards are for tours that have none.
  expect(tourState().open).toBe('false');
  expect(tourState().subject).toBe('');
});

it('switches a plan tour between the page and cards, and remembers the choice', async () => {
  const { click, pageTour, container } = mountPlanTask();
  /** The cards view of the plan's tour: the only cards that offer a way back to the page. */
  const cardsView = () =>
    container.querySelector<HTMLElement>('.test-understanding-focus')?.parentElement ?? undefined;
  const cards = () => cardsView()?.dataset;

  click('.test-plan-tour');
  await pageTour();
  await flush();
  finishTourStream();
  await flush();
  click('.test-plan-tour');
  expect((await pageTour()).open).toBe('true');
  expect(cards()).toBeUndefined();

  click('.test-page-tour-cards');
  // The tour written for the page, shown as cards: nothing is generated again.
  expect(container.querySelector('.test-page-tour')).toBeNull();
  expect(cards()).toMatchObject({ open: 'true', subject: 'plan.md', kind: 'plan' });
  expect(cards()?.gist).toBe('Gist title');
  expect(store.docTourCards).toBe(true);
  expect(channels).toHaveLength(1);

  // Closing the cards ends the tour; the next one opens as cards straight away.
  expectDefined(cardsView()?.querySelector<HTMLButtonElement>('.test-understanding-close')).click();
  expect(cards()?.open).toBe('false');
  expect(container.querySelector('.test-page-tour')).toBeNull();

  click('.test-plan-tour');
  expect(cards()?.open).toBe('true');
  click('.test-understanding-focus');
  expect((await pageTour()).open).toBe('true');
  expect(store.docTourCards).toBe(false);
  expect(channels).toHaveLength(1);
});

// A clicked notification switches tasks under an open tour, which must not then cover the next task.
it("hides a task's tour while another task is on screen and brings it back on return", async () => {
  const { click, pageTour, setActive, container } = mountPlanTask();
  const cards = () =>
    container.querySelector<HTMLElement>('.test-understanding-focus')?.parentElement?.dataset;

  click('.test-plan-tour');
  await pageTour();
  await flush();
  finishTourStream();
  await flush();
  click('.test-plan-tour');
  expect((await pageTour()).open).toBe('true');

  setActive(false);
  expect(container.querySelector('.test-page-tour')).toBeNull();
  setActive(true);
  expect((await pageTour()).open).toBe('true');

  // The same tour shown as cards follows its task too.
  click('.test-page-tour-cards');
  expect(cards()?.open).toBe('true');
  setActive(false);
  // Closed, not gone: the cards keep the reader's notes for the way back.
  expect(cards()?.open).toBe('false');
  setActive(true);
  expect(cards()?.open).toBe('true');
});

it('reports a failed tour without opening it', async () => {
  const { click, tourState, pageTour } = mountPlanTask();

  click('.test-plan-tour');
  await flush();
  channels[0]?.onmessage?.({ type: 'chunk', text: 'not json' });
  channels[0]?.onmessage?.({ type: 'done', exitCode: 0 });
  await flush();

  expect((await pageTour()).open).toBe('false');
  expect(tourState().open).toBe('false');
  expect(vi.mocked(showNotification).mock.calls[0][0]).toContain('Tour failed:');
});

it('opens a tour the agent published and keeps it reachable after closing', () => {
  const card = { label: 'KEY DECISION', title: 'One idea', body: 'Body text.' };
  const payload = {
    subject: 'the retry bug',
    gist: { ...card, title: 'Retries hide the failure' },
    cards: [card],
    context: 'The agent read the retry loop.',
  };
  const { setTask, click, tourState, container } = mountPlanTask();

  expect(container.querySelector('.test-agent-tour')).toBeNull();
  setTask('agentTour', { revision: 1, payload });
  expect(tourState().open).toBe('true');
  expect(tourState().kind).toBe('agent');
  expect(tourState().subject).toBe('the retry bug');
  expect(tourState().gist).toBe('Retries hide the failure');
  // Publishing calls no provider, so nothing streams and nothing is notified as failed.
  expect(channels).toHaveLength(0);
  expect(showNotification).toHaveBeenCalledWith('Tour ready: the retry bug');

  click('.test-understanding-close');
  expect(tourState().open).toBe('false');
  click('.test-agent-tour');
  expect(tourState().open).toBe('true');
  expect(tourState().gist).toBe('Retries hide the failure');
});

it('keeps a tour the agent published while its task is off screen until the task is back', () => {
  const card = { label: 'KEY DECISION', title: 'One idea', body: 'Body text.' };
  const payload = { subject: 'the retry bug', gist: card, cards: [card] };
  const { setTask, setActive, tourState, click, container } = mountPlanTask();
  const page = () => container.querySelector<HTMLElement>('.test-page-tour')?.dataset;

  setActive(false);
  setTask('agentTour', { revision: 1, payload });
  // The reader is on another task: a tour over it would belong to the wrong one.
  expect(tourState().open).toBe('false');
  setActive(true);
  expect(tourState().open).toBe('true');
  expect(tourState().subject).toBe('the retry bug');

  // Played on its own page, it follows its task the same way.
  click('.test-understanding-focus');
  expect(page()?.open).toBe('true');
  setActive(false);
  expect(page()).toBeUndefined();
  setActive(true);
  expect(page()?.open).toBe('true');
});

it('plays an agent tour on its own page when switched there, and opens it there next time', () => {
  const card = { label: 'KEY DECISION', title: 'One idea', body: 'Body text.' };
  const payload = {
    subject: 'the retry bug',
    gist: { ...card, title: 'Retries hide the failure' },
    cards: [card],
  };
  const { setTask, click, tourState, container } = mountPlanTask();
  const diff = () => expectDefined(container.querySelector<HTMLElement>('.test-diff')).dataset;
  const page = () => container.querySelector<HTMLElement>('.test-page-tour')?.dataset;

  setTask('agentTour', { revision: 1, payload });
  expect(tourState().open).toBe('true');
  click('.test-understanding-focus');
  // One tour, another view: the cards make way for the tour's own page; the diff stays shut.
  expect(store.agentTourFocus).toBe(true);
  expect(tourState().open).toBe('false');
  expect(page()).toMatchObject({ open: 'true', subject: 'the retry bug', kind: 'agent' });
  expect(diff().open).toBe('false');

  click('.test-page-tour-cards');
  expect(store.agentTourFocus).toBe(false);
  expect(tourState().open).toBe('true');
  expect(page()).toBeUndefined();

  // Closing the page ends the tour; the next one opens on its page straight away.
  click('.test-understanding-focus');
  click('.test-page-tour-close');
  expect(page()).toBeUndefined();
  expect(tourState().open).toBe('false');
  click('.test-agent-tour');
  expect(page()?.open).toBe('true');
  expect(tourState().open).toBe('false');
});

it("opens a reference on an agent tour's page in the task diff, and the page steps aside", () => {
  const card = { label: 'KEY DECISION', title: 'One idea', body: 'Body text.' };
  const { setTask, click, container } = mountPlanTask();
  setTask('agentTour', { revision: 1, payload: { subject: 'the bug', gist: card, cards: [card] } });
  fileInventory.report(1);
  click('.test-understanding-focus');

  click('.test-page-tour-ref');
  expect(container.querySelector('.test-page-tour')).toBeNull();
  const diff = expectDefined(container.querySelector<HTMLElement>('.test-diff')).dataset;
  expect(diff).toMatchObject({ open: 'true', file: 'file-0.ts', line: '12' });
});

it('opens a published tour reference to a changed file in the task diff at its line', () => {
  const card = { label: 'KEY DECISION', title: 'One idea', body: 'Body text.' };
  const { setTask, click, tourState, container } = mountPlanTask();
  setTask('agentTour', { revision: 1, payload: { subject: 'the bug', gist: card, cards: [card] } });
  const ref = () => expectDefined(container.querySelector<HTMLElement>('.test-understanding-ref'));
  expect(ref().dataset.inDiff).toBe('false');
  fileInventory.report(1);
  expect(ref().dataset.inDiff).toBe('true');

  click('.test-understanding-ref');
  // The diff opens behind the tour, so the tour steps aside for it.
  expect(tourState().open).toBe('false');
  const diff = expectDefined(container.querySelector<HTMLElement>('.test-diff')).dataset;
  expect(diff.open).toBe('true');
  expect(diff.file).toBe('file-0.ts');
  expect(diff.line).toBe('12');
  // A later plain file click must not inherit the tour's line.
  click('.test-diff-close');
  expect(diff.line).toBe('');
});

it('does not reopen a dismissed agent tour when the panel remounts', () => {
  const card = { label: 'KEY DECISION', title: 'One idea', body: 'Body text.' };
  const payload = { subject: 'the retry bug', gist: card, cards: [card] };
  const { setTask, click, tourState, remount } = mountPlanTask();

  setTask('agentTour', { revision: 1, payload });
  expect(tourState().open).toBe('true');
  click('.test-understanding-close');

  remount();
  expect(tourState().open).toBe('false');

  setTask('agentTour', { revision: 2, payload });
  expect(tourState().open).toBe('true');
});

it('keeps a tour restored at startup closed until its button is pressed', () => {
  const card = { label: 'KEY DECISION', title: 'One idea', body: 'Body text.' };
  const payload = { subject: 'the retry bug', gist: card, cards: [card] };
  const { setTask, click, tourState } = mountPlanTask();

  setTask('agentTour', { revision: 0, payload });
  expect(tourState().open).toBe('false');

  click('.test-agent-tour');
  expect(tourState().open).toBe('true');
  expect(tourState().subject).toBe('the retry bug');
});

it('reports a published tour with a card the validator rejects', () => {
  const { setTask, tourState } = mountPlanTask();
  setTask('agentTour', {
    revision: 1,
    payload: {
      subject: 'the retry bug',
      gist: { label: 'GIST', title: 'Title', body: 'Body.' },
      cards: [{ label: 'KEY', title: 'One idea', body: '' }],
    },
  });
  expect(tourState().open).toBe('false');
  expect(vi.mocked(showNotification).mock.calls[0][0]).toContain('Tour rejected:');
});

// A plan tour survives diff navigation: its identity is the task, not the diff.
it('keeps a plan tour while browsing commits and drops it when the task changes', async () => {
  const { setTask, click, pageTour, container } = mountPlanTask();

  click('.test-plan-tour');
  await flush();
  finishTourStream();
  await flush();
  click('.test-plan-tour');
  const page = await pageTour();
  expect(page.subject).toBe('plan.md');
  expect(page.open).toBe('true');

  click('.test-diff-select');
  expect(page.subject).toBe('plan.md');
  expect(page.open).toBe('true');

  setTask('id', 'task-2');
  // The view goes with the tour it showed, and the next click writes a new one.
  expect(container.querySelector('.test-page-tour')).toBeNull();
  click('.test-plan-tour');
  await flush();
  expect(channels).toHaveLength(2);
  expect((await pageTour()).open).toBe('false');
});

const GUIDE = `# Guide\n\n${'Every release moves through four stages. '.repeat(200)}`;

/** A task with a long Markdown document on its canvas, read from disk when its tour is asked for. */
function mountCanvasDocumentTask(read: () => Promise<unknown>) {
  canvasDoc.chars = GUIDE.length;
  vi.mocked(invoke).mockImplementation((cmd) =>
    cmd === IPC.ReadDocument ? read() : Promise.resolve(undefined),
  );
  const mounted = mountPlanTask();
  mounted.setTask({
    canvasOpen: true,
    canvasTabs: [{ kind: 'markdown', path: 'docs/guide.md' }],
    canvasActiveTab: 'markdown:docs/guide.md',
  });
  return mounted;
}

it('has a canvas document toured on the page, not as cards', async () => {
  const { click, pageTour, tourState } = mountCanvasDocumentTask(() =>
    Promise.resolve({ content: GUIDE, missing: false }),
  );

  click('.canvas-tour-btn');
  const page = await pageTour();
  await flush();

  expect(page.subject).toBe('docs/guide.md');
  expect(page.kind).toBe('document');
  expect(channels).toHaveLength(1);
  expect(tourState().open).toBe('false');
});

it('drops a canvas document that is read only after the panel moved on to another task', async () => {
  let arrive: (snapshot: unknown) => void = () => {};
  const { click, setTask, container } = mountCanvasDocumentTask(
    () => new Promise((resolve) => (arrive = resolve)),
  );

  click('.canvas-tour-btn');
  setTask('id', 'task-2');
  arrive({ content: GUIDE, missing: false });
  await flush();

  // No tour of the first task's document is written under the second one.
  expect(channels).toHaveLength(0);
  expect(container.querySelector('.test-page-tour')).toBeNull();
});

it('steps the plan viewer aside too when a tour started in it hands its notes to the prompt', async () => {
  const { click, pageTour, container } = mountPlanTask();
  const planViewer = () =>
    expectDefined(container.querySelector<HTMLElement>('.test-plan-viewer')).dataset;

  click('.test-plan-fullscreen');
  click('.test-plan-tour');
  await flush();
  finishTourStream();
  await flush();
  click('.test-plan-tour');
  await pageTour();
  expect(planViewer().open).toBe('true');

  click('.test-page-tour-improve');

  expect(referenceTourCard).toHaveBeenCalledExactlyOnceWith('task', 'Improve the plan.');
  // The prompt the notes went to lies behind the plan viewer as well.
  expect(planViewer().open).toBe('false');
});

// The same holds for a tour shown as cards, here the one an agent published.
it('keeps a card tour while browsing commits and drops it when the task changes', () => {
  const card = { label: 'KEY DECISION', title: 'One idea', body: 'Body text.' };
  const { setTask, click, tourState } = mountPlanTask();

  setTask('agentTour', { revision: 1, payload: { subject: 'the bug', gist: card, cards: [card] } });
  expect(tourState().subject).toBe('the bug');
  expect(tourState().open).toBe('true');

  click('.test-diff-select');
  expect(tourState().subject).toBe('the bug');
  expect(tourState().open).toBe('true');

  setTask('id', 'task-2');
  expect(tourState().subject).toBe('');
  expect(tourState().kind).toBe('');
  expect(tourState().open).toBe('false');
});

function mountEmptyTask() {
  const [task, setTask] = createStore<Task>({
    id: 'task',
    name: 'Task',
    projectId: 'project',
    agentIds: [],
    shellAgentIds: [],
    notes: '',
    gitIsolation: 'worktree',
    branchName: 'task-branch',
    worktreePath: '/tmp/task',
    lastPrompt: '',
  });
  const container = document.createElement('div');
  document.body.append(container);
  dispose = render(() => <TaskPanel task={task} isActive />, container);
  return { container, task, setTask };
}

it('gives the focus support column height to changed files until a shell opens, preserving its panels', () => {
  const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
  try {
    toggleFocusMode(true);
    const { container, setTask } = mountEmptyTask();
    fileInventory.report(1);
    const notes = expectDefined(container.querySelector('.test-notes'));
    const terminal = container.querySelector('.test-terminal');
    const notesCell = expectDefined(notes.closest<HTMLElement>('.rp-cell'));
    const filesCell = expectDefined(
      container.querySelector('.test-files')?.closest<HTMLElement>('.rp-cell'),
    );
    const column = expectDefined(notesCell.parentElement);

    expect(column.style.height).toBe('100%');
    // Oversized pins must scroll inside the column instead of being clipped.
    expect(column.style.maxHeight).toBe('100%');
    expect(column.style.overflow).toBe('auto');
    // Without notes the cell is only the 31px action bar, which holds Add note.
    expect(notesCell.style.minHeight).toBe('31px');
    // Focus-mode notes are 240px tall; a shorter cell would clip their bottom edge.
    setTask('notes', 'Check the migration');
    expect(notesCell.style.minHeight).toBe('240px');
    // Without shells the changed files fill the column instead of stopping at their cap.
    expect(filesCell.style.flex).toBe('1 1 0px');
    expect(filesCell.style.maxHeight).toBe('');
    setTask('shellAgentIds', ['shell']);
    expect(filesCell.style.flex).toBe('0 0 auto');
    expect(container.querySelector('.test-notes')).toBe(notes);
    expect(container.querySelector('.test-terminal')).toBe(terminal);
    setTask('shellAgentIds', []);
    expect(filesCell.style.flex).toBe('1 1 0px');
  } finally {
    width.mockRestore();
  }
});

it('hides the side column with its toggle and brings it back for focus, keeping the terminal', () => {
  const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
  try {
    toggleFocusMode(true);
    const { container } = mountEmptyTask();
    const terminal = expectDefined(container.querySelector('.test-terminal'));
    const toggle = expectDefined(container.querySelector<HTMLButtonElement>('.task-side-toggle'));
    expect(toggle.getAttribute('aria-label')).toBe('Hide side panel');
    expect(container.querySelector('.test-notes')).not.toBeNull();

    setTaskFocusedPanel('task', 'notes');
    toggle.click();
    expect(container.querySelector('.test-notes')).toBeNull();
    expect(container.querySelector('.test-files')).toBeNull();
    expect(container.querySelector('.test-terminal')).toBe(terminal);
    // Focus leaves the hidden notes instead of bringing them straight back.
    expect(store.focusedPanel.task).toBe('ai-terminal');
    expect(toggle.getAttribute('aria-label')).toBe('Show side panel');
    expect(toggle.classList.contains('collapsed')).toBe(true);

    toggle.click();
    expect(container.querySelector('.test-notes')).not.toBeNull();
    toggle.click();
    // A keyboard jump into the hidden column shows it again.
    setTaskFocusedPanel('task', 'changed-files');
    expect(container.querySelector('.test-files')).not.toBeNull();
    expect(container.querySelector('.test-terminal')).toBe(terminal);
  } finally {
    width.mockRestore();
  }
});

it('shows the card line in the header while the side column, and its cards pane, is hidden', () => {
  const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
  try {
    toggleFocusMode(true);
    const container = document.createElement('div');
    document.body.append(container);
    dispose = render(
      () => <TaskPanel task={{ ...agentTask(), gitIsolation: 'worktree' }} isActive />,
      container,
    );
    const header = expectDefined(container.querySelector<HTMLElement>('.task-header-stack'));
    expect(container.querySelector('.test-cards-pane')).not.toBeNull();
    expect(container.querySelector('.test-card-line')).toBeNull();

    setTaskSideCollapsed(true);
    expect(container.querySelector('.test-cards-pane')).toBeNull();
    expect(container.querySelector('.test-card-line')).not.toBeNull();
    expect(header.style.flex).toBe('0 0 94px');

    setTaskSideCollapsed(false);
    expect(container.querySelector('.test-cards-pane')).not.toBeNull();
    expect(container.querySelector('.test-card-line')).toBeNull();
  } finally {
    width.mockRestore();
  }
});

it("moves a background task's focus out of the side column another task's toggle hid", () => {
  const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
  try {
    toggleFocusMode(true);
    setTaskFocusedPanel('task', 'notes');
    const container = document.createElement('div');
    document.body.append(container);
    dispose = render(() => <TaskPanel task={agentTask()} isActive={false} />, container);
    vi.mocked(setTaskFocusedPanel).mockClear();
    vi.mocked(recordTaskFocusedPanel).mockClear();

    // The setting is global: another task's toggle hides this column too.
    setTaskSideCollapsed(true);
    expect(store.focusedPanel.task).toBe('ai-terminal');
    // Recorded without moving DOM focus, which belongs to the active task.
    expect(recordTaskFocusedPanel).toHaveBeenCalledWith('task', 'ai-terminal');
    expect(setTaskFocusedPanel).not.toHaveBeenCalled();
    expect(container.querySelector('.test-notes')).toBeNull();
  } finally {
    width.mockRestore();
  }
});

it('moves focus out of the hidden side column when the task widens into the split', () => {
  const observers: ResizeObserverCallback[] = [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: ResizeObserverCallback) {
        observers.push(callback);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
  try {
    toggleFocusMode(true);
    setTaskSideCollapsed(true);
    const { container } = mountEmptyTask();
    // Stacked, the notes are on screen and can hold focus.
    setTaskFocusedPanel('task', 'notes');
    expect(store.taskSideCollapsed).toBe(true);
    expect(container.querySelector('.task-side-toggle')).toBeNull();

    width.mockReturnValue(1200);
    for (const notify of observers) {
      notify([{ contentRect: { width: 1200 } } as ResizeObserverEntry], {} as ResizeObserver);
    }
    expect(container.querySelector('.task-side-toggle')).not.toBeNull();
    expect(store.focusedPanel.task).toBe('ai-terminal');
    expect(store.taskSideCollapsed).toBe(true);
    expect(container.querySelector('.test-notes')).toBeNull();
  } finally {
    width.mockRestore();
    vi.unstubAllGlobals();
  }
});

it('leaves keyboard focus outside the task when it widens into the split with the column hidden', () => {
  const observers: ResizeObserverCallback[] = [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: ResizeObserverCallback) {
        observers.push(callback);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
  const sidebarButton = document.createElement('button');
  try {
    toggleFocusMode(true);
    setTaskSideCollapsed(true);
    mountEmptyTask();
    setTaskFocusedPanel('task', 'notes');
    // The user has moved keyboard focus to the sidebar.
    document.body.append(sidebarButton);
    sidebarButton.focus();
    vi.mocked(setTaskFocusedPanel).mockClear();
    vi.mocked(recordTaskFocusedPanel).mockClear();

    width.mockReturnValue(1200);
    for (const notify of observers) {
      notify([{ contentRect: { width: 1200 } } as ResizeObserverEntry], {} as ResizeObserver);
    }
    expect(store.focusedPanel.task).toBe('ai-terminal');
    expect(recordTaskFocusedPanel).toHaveBeenCalledWith('task', 'ai-terminal');
    expect(setTaskFocusedPanel).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(sidebarButton);
  } finally {
    sidebarButton.remove();
    width.mockRestore();
    vi.unstubAllGlobals();
  }
});

it('preserves commit rows on unchanged polls and updates changed messages, order and length', async () => {
  vi.useFakeTimers();
  let commits: CommitInfo[] = [
    { hash: 'a', message: 'First' },
    { hash: 'b', message: 'Second' },
  ];
  vi.mocked(invoke).mockImplementation(async (cmd) =>
    cmd === IPC.GetBranchCommits ? commits.map((commit) => ({ ...commit })) : undefined,
  );
  const { container } = mountEmptyTask();
  await flush();
  const rows = () => [...container.querySelectorAll<HTMLElement>('[data-commit-hash]')];
  const initial = rows();
  expect(initial.map((row) => row.textContent)).toEqual(['First', 'Second']);

  await vi.advanceTimersByTimeAsync(5000);
  expect(rows()[0]).toBe(initial[0]);
  expect(rows()[1]).toBe(initial[1]);

  commits = [{ hash: 'a', message: 'Reworded' }, commits[1]];
  await vi.advanceTimersByTimeAsync(5000);
  expect(rows().map((row) => row.textContent)).toEqual(['Reworded', 'Second']);
  commits = [commits[1], commits[0]];
  await vi.advanceTimersByTimeAsync(5000);
  expect(rows().map((row) => row.dataset.commitHash)).toEqual(['b', 'a']);
  commits = [commits[0]];
  await vi.advanceTimersByTimeAsync(5000);
  expect(rows()).toHaveLength(1);
  commits = [{ hash: 'c', message: 'New hash' }];
  await vi.advanceTimersByTimeAsync(5000);
  expect(rows()[0].dataset.commitHash).toBe('c');
});

it('starts git checks only once a task stays active and stops them at once', async () => {
  vi.useFakeTimers();
  toggleFocusMode(true);
  const commitFetches = () =>
    vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === IPC.GetBranchCommits).length;
  const task: Task = {
    id: 'task',
    name: 'Task',
    projectId: 'project',
    agentIds: [],
    shellAgentIds: [],
    notes: '',
    gitIsolation: 'worktree',
    branchName: 'task-branch',
    worktreePath: '/tmp/task',
    lastPrompt: '',
  };
  const [active, setActive] = createSignal(false);
  const container = document.createElement('div');
  document.body.append(container);
  dispose = render(() => <TaskPanel task={task} isActive={active()} />, container);

  // Passed over by a held Alt+Arrow: no git work starts.
  setActive(true);
  await vi.advanceTimersByTimeAsync(30);
  setActive(false);
  await vi.advanceTimersByTimeAsync(100);
  expect(commitFetches()).toBe(0);
  expect(fileInventory.isActive()).toBe(false);

  setActive(true);
  await vi.advanceTimersByTimeAsync(60);
  expect(commitFetches()).toBe(1);
  expect(fileInventory.isActive()).toBe(true);

  setActive(false);
  expect(fileInventory.isActive()).toBe(false);
  await vi.advanceTimersByTimeAsync(5000);
  expect(commitFetches()).toBe(1);
});

it('starts commit polling only once a tile stays scrolled into view', async () => {
  vi.useFakeTimers();
  viewport.set('task', 'offscreen-right');
  const commitFetches = () =>
    vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === IPC.GetBranchCommits).length;
  mountEmptyTask();

  // Scrolled past by a held Alt+Arrow: no git work starts.
  viewport.set('task', 'visible');
  await vi.advanceTimersByTimeAsync(30);
  viewport.set('task', 'offscreen-left');
  await vi.advanceTimersByTimeAsync(100);
  expect(commitFetches()).toBe(0);
  expect(fileInventory.isShown()).toBe(false);

  viewport.set('task', 'visible');
  await vi.advanceTimersByTimeAsync(60);
  expect(commitFetches()).toBe(1);
  expect(fileInventory.isShown()).toBe(true);
  viewport.set('task', 'offscreen-left');
  expect(fileInventory.isShown()).toBe(false);
  await vi.advanceTimersByTimeAsync(5000);
  expect(commitFetches()).toBe(1);
  // Other tests expect the shared mock store's tile to poll.
  viewport.set('task', 'visible');
});

it('keeps empty notes and files mounted as content arrives without replacing the terminal', () => {
  const mounts = fileInventory.mounts;
  const disposals = fileInventory.disposals;
  const { container, setTask } = mountEmptyTask();
  const terminal = expectDefined(container.querySelector('.test-terminal'));
  const prompt = expectDefined(container.querySelector<HTMLTextAreaElement>('.test-prompt'));
  const notes = expectDefined(container.querySelector('.test-notes'));
  const files = expectDefined(container.querySelector('.test-files'));
  prompt.value = 'Unsent prompt';
  for (const text of ['Keep the wording consistent.', '']) {
    setTask('notes', text);
    fileInventory.report(text ? 2 : 0);
    expect(container.querySelector('.test-notes')).toBe(notes);
    expect(container.querySelector('.test-files')).toBe(files);
    expect(container.querySelector('.test-terminal')).toBe(terminal);
    expect(container.querySelector('.test-prompt')).toBe(prompt);
    expect(prompt.value).toBe('Unsent prompt');
  }
  expect(fileInventory.mounts).toBe(mounts + 1);
  expect(fileInventory.disposals).toBe(disposals);
});

it.each(['notes', 'changed-files'])(
  'keeps support panes mounted when keyboard navigation targets %s',
  (panel) => {
    const { container } = mountEmptyTask();
    const notes = expectDefined(container.querySelector('.test-notes'));
    const files = expectDefined(container.querySelector('.test-files'));
    setTaskFocusedPanel('task', panel);
    expect(container.querySelector('.test-notes')).toBe(notes);
    expect(container.querySelector('.test-files')).toBe(files);
  },
);

it('never sizes the notes row below the notes pane, so its bottom edge stays visible', () => {
  const { container, setTask } = mountEmptyTask();
  const notesRow = () =>
    expectDefined(
      container.querySelector<HTMLElement>('.test-notes')?.closest('.rp-cell'),
    ).parentElement?.closest<HTMLElement>('.rp-cell');
  expect(notesRow()?.style.minHeight).toBe('100px');
  const card = { label: 'KEY DECISION', title: 'One idea', body: 'Body text.' };
  const payload = { subject: 'notes', gist: card, cards: [card], context: 'Context.' };
  setTask('agentTour', { revision: 1, payload });
  expect(notesRow()?.style.minHeight).toBe('131px');
});

it('never sizes the shell row below its open terminals, so their bottom edge stays visible', () => {
  const { container, setTask } = mountEmptyTask();
  const shellRow = () =>
    container.querySelector<HTMLElement>('.test-shells')?.closest<HTMLElement>('.rp-cell');
  // With nothing in it the row is left out; the branch bar opens a terminal.
  expect(shellRow()).toBeUndefined();
  setTask('shellAgentIds', ['shell-1']);
  expect(shellRow()?.style.minHeight).toBe('140px');
});

it('keeps prompt focus when files arrive in the supporting column', async () => {
  const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
  try {
    toggleFocusMode(true);
    const { container } = mountEmptyTask();
    const prompt = expectDefined(container.querySelector<HTMLTextAreaElement>('.test-prompt'));
    prompt.value = 'Keep typing';
    prompt.focus();
    fileInventory.report(1);
    await flush();
    expect(document.activeElement).toBe(prompt);
    expect(prompt.value).toBe('Keep typing');
    expect(container.querySelector('.test-files')).not.toBeNull();
  } finally {
    width.mockRestore();
  }
});

it.each([
  ['.test-diff-select', 'old-commit'],
  ['.test-diff-uncommitted', UNCOMMITTED_SELECTION],
])('opens evidence in the cumulative diff after selecting %s', (selectionButton, selection) => {
  const { container } = mountEmptyTask();
  const click = (selector: string) =>
    expectDefined(container.querySelector<HTMLButtonElement>(selector)).click();
  const diff = () => expectDefined(container.querySelector<HTMLElement>('.test-diff'));
  click('.test-chat-review');
  click(selectionButton);
  expect(diff().dataset.commit).toBe(selection);
  click('.test-diff-close');
  click('.test-finish-open');
  click('.test-evidence-review');
  expect(diff().dataset.open).toBe('true');
  expect(diff().dataset.file).toBe('src/earlier.ts');
  expect(diff().dataset.commit).toBe('all');
  expect(container.querySelector('.test-evidence-review')).toBeNull();
});

it('leaves focus with the task a background column links to', async () => {
  parentNavigation.setCollapsed(false);
  // Nothing focused in this task yet: becoming active would focus its prompt.
  focusedPanel.set(undefined);
  onTestFinished(() => {
    focusedPanel.set('prompt');
    setActiveTask('other-task');
  });
  const parentPrompt = document.createElement('textarea');
  document.body.append(parentPrompt);
  onTestFinished(() => parentPrompt.remove());
  const task: Task = {
    id: 'task',
    name: 'Child',
    projectId: 'project',
    agentIds: [],
    shellAgentIds: [],
    notes: '',
    gitIsolation: 'worktree',
    branchName: 'child',
    worktreePath: '/tmp/child',
    lastPrompt: '',
    coordinatedBy: 'parent',
  };
  const container = document.createElement('div');
  document.body.append(container);
  dispose = render(
    () => <TaskPanel task={task} isActive={store.activeTaskId === 'task'} />,
    container,
  );
  // The column's click capture activates this task on the way to the other one.
  expectDefined(container.querySelector<HTMLButtonElement>('.test-open-other')).click();
  expect(store.activeTaskId).toBe('parent');
  parentPrompt.focus();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(document.activeElement).toBe(parentPrompt);
});

it('goes straight to the parent from a background column', () => {
  parentNavigation.setCollapsed(false);
  onTestFinished(() => setActiveTask('other-task'));
  const task: Task = {
    id: 'task',
    name: 'Child',
    projectId: 'project',
    agentIds: [],
    shellAgentIds: [],
    notes: '',
    gitIsolation: 'worktree',
    branchName: 'child',
    worktreePath: '/tmp/child',
    lastPrompt: '',
    coordinatedBy: 'parent',
  };
  const container = document.createElement('div');
  document.body.append(container);
  dispose = render(
    () => <TaskPanel task={task} isActive={store.activeTaskId === 'task'} />,
    container,
  );
  const visited: (string | null)[] = [];
  const stop = createRoot((disposeRoot) => {
    createComputed(() => visited.push(store.activeTaskId));
    return disposeRoot;
  });
  onTestFinished(stop);
  const link = [...container.querySelectorAll('button')].find(
    (button) => button.textContent === 'Parent task: Parent task',
  );
  expectDefined(link).click();
  // Never the child on the way: that would mark it read and seen.
  expect(visited).toEqual(['other-task', 'parent']);
});

it('brings a background task forward on a right-click in its column', () => {
  renderDialogTask();
  // Such as Edit settings on the project badge's menu, which opens a dialog.
  expectDefined(document.querySelector('.test-terminal')).dispatchEvent(
    new MouseEvent('contextmenu', { bubbles: true }),
  );
  expect(store.activeTaskId).toBe('task');
});

it.each([false, true])('labels parent navigation explicitly when collapsed=%s', (collapsed) => {
  parentNavigation.setCollapsed(collapsed);
  vi.mocked(uncollapseTask).mockClear();
  const task: Task = {
    id: 'task',
    name: 'Child',
    projectId: 'project',
    agentIds: [],
    shellAgentIds: [],
    notes: '',
    gitIsolation: 'worktree',
    branchName: 'child',
    worktreePath: '/tmp/child',
    lastPrompt: '',
    coordinatedBy: 'parent',
  };
  const container = document.createElement('div');
  document.body.append(container);
  dispose = render(() => <TaskPanel task={task} isActive />, container);
  const label = collapsed ? 'Resume and open parent: Parent task' : 'Parent task: Parent task';
  const link = [...container.querySelectorAll('button')].find(
    (button) => button.textContent === label,
  );
  expectDefined(link).click();
  expect(store.activeTaskId).toBe('parent');
  // As a thread, so the project page, Plan or Board around the task stays.
  expect(openThread).toHaveBeenLastCalledWith('parent');
  // Activating it already here would leave that page.
  if (collapsed) expect(uncollapseTask).toHaveBeenCalledWith('parent', { activate: false });
  else expect(uncollapseTask).not.toHaveBeenCalled();
});

it('keeps an open Finish as it is when Finish is asked for again', () => {
  const task: Task = {
    id: 'task',
    name: 'Task',
    projectId: 'project',
    agentIds: ['agent'],
    shellAgentIds: [],
    notes: '',
    gitIsolation: 'worktree',
    branchName: 'task/x',
    worktreePath: '/tmp/task',
    lastPrompt: '',
  };
  projectStub.value = { id: 'project', deleteBranchOnClose: false };
  onTestFinished(() => {
    projectStub.value = undefined;
  });
  const container = document.createElement('div');
  document.body.append(container);
  dispose = render(() => <TaskPanel task={task} isActive />, container);
  const cleanup = () => container.querySelector('.test-finish-cleanup')?.textContent;
  pending.set({ type: 'finish', taskId: 'task', closeAfter: true });
  expect(cleanup()).toBe('true');
  // Such as "Open review" on a review notice: the dialog keeps what the user set in it.
  pending.set({ type: 'finish', taskId: 'task' });
  expect(cleanup()).toBe('true');
});

function renderDialogTask() {
  const task: Task = {
    id: 'task',
    name: 'Task',
    projectId: 'project',
    agentIds: ['agent'],
    shellAgentIds: [],
    notes: '',
    gitIsolation: 'none',
    branchName: '',
    worktreePath: '/tmp/task',
    lastPrompt: '',
  };
  onTestFinished(() => setActiveTask('other-task'));
  const container = document.createElement('div');
  document.body.append(container);
  dispose = render(
    () => <TaskPanel task={task} isActive={store.activeTaskId === 'task'} />,
    container,
  );
}
const dialogOverlay = () => expectDefined(document.querySelector<HTMLElement>('.dialog-overlay'));
const closeNote = () =>
  expectDefined(document.querySelector<HTMLTextAreaElement>('.test-close-note'));
const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));

it("hides a task's open dialog while another task is active and restores it on return", async () => {
  setActiveTask('task');
  renderDialogTask();
  pending.set({ type: 'close', taskId: 'task' });
  const start = () => expectDefined(document.querySelector<HTMLButtonElement>('.test-close-start'));
  closeNote().value = 'Typed before the switch';
  start().click();
  closeNote().focus();

  // Such as a notification click: another task becomes active under the dialog.
  setActiveTask('other-task');
  expect(dialogOverlay().hidden).toBe(true);
  expect(dialogOverlay().style.display).toBe('none');
  expect(topDialog()).toBeNull();
  // Escape belongs to the task now shown, not to the hidden dialog.
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await nextFrame();
  expect(document.querySelector('.test-close-note')).not.toBeNull();

  setActiveTask('task');
  expect(dialogOverlay().hidden).toBe(false);
  expect(dialogOverlay().style.display).toBe('flex');
  expect(topDialog()).not.toBeNull();
  expect(closeNote().value).toBe('Typed before the switch');
  expect(start().textContent).toBe('Running');
  // Focus left with the hidden dialog; returning gives it back to the note.
  (document.activeElement as HTMLElement | null)?.blur();
  await nextFrame();
  expect(document.activeElement).toBe(closeNote());
});

it("keeps a background task's dialog hidden when it opens without a click there", () => {
  renderDialogTask();
  // Such as Close offered once a merge lands while the user works elsewhere.
  pending.set({ type: 'close', taskId: 'task' });
  expect(store.activeTaskId).toBe('other-task');
  expect(dialogOverlay().hidden).toBe(true);
});

it("hides a dialog the task's terminal opened while another task is active", () => {
  setActiveTask('task');
  renderDialogTask();
  terminalDialog.open();
  expect(dialogOverlay().hidden).toBe(false);

  setActiveTask('other-task');
  expect(dialogOverlay().hidden).toBe(true);
});

it('shows a dialog opened in a background column by a button that keeps its click', async () => {
  renderDialogTask();
  const opener = expectDefined(document.querySelector<HTMLButtonElement>('.test-terminal-restart'));
  opener.focus();
  opener.click();
  expect(store.activeTaskId).toBe('task');
  expect(dialogOverlay().hidden).toBe(false);
  await nextFrame();
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await nextFrame();
  // Focus goes back to where it was as the dialog opened. A real click lets the
  // task's own focus land first, so there it is the task's terminal or prompt.
  expect(document.activeElement).toBe(opener);
});

it('leaves focus on a menu opened in a background column', async () => {
  // Nothing focused in this task yet: becoming active would focus its prompt.
  focusedPanel.set(undefined);
  onTestFinished(() => {
    focusedPanel.set('prompt');
    document.querySelectorAll('[role="menu"]').forEach((menu) => menu.remove());
  });
  renderDialogTask();
  expectDefined(document.querySelector<HTMLButtonElement>('.test-open-menu')).click();
  expect(store.activeTaskId).toBe('task');
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(document.activeElement?.getAttribute('role')).toBe('menu');
});

it('leaves a background task in the background for a control that opts out', () => {
  renderDialogTask();
  expectDefined(document.querySelector<HTMLButtonElement>('.test-keeps-background')).click();
  expect(store.activeTaskId).toBe('other-task');
});

it('leaves the task switch to whoever asks for Finish on a background task', () => {
  const task: Task = {
    id: 'task',
    name: 'Task',
    projectId: 'project',
    agentIds: ['agent'],
    shellAgentIds: [],
    notes: '',
    gitIsolation: 'worktree',
    branchName: 'task/x',
    worktreePath: '/tmp/task',
    lastPrompt: '',
  };
  onTestFinished(() => setActiveTask('other-task'));
  const container = document.createElement('div');
  document.body.append(container);
  dispose = render(
    () => <TaskPanel task={task} isActive={store.activeTaskId === 'task'} />,
    container,
  );
  // Such as Merge on a board card: the board switches inside its own view transition.
  pending.set({ type: 'finish', taskId: 'task' });
  expect(store.activeTaskId).toBe('other-task');
});

it('keeps focus out of the task left behind when a dialog that opened in the background closes', async () => {
  const otherTaskPrompt = document.createElement('textarea');
  document.body.append(otherTaskPrompt);
  onTestFinished(() => otherTaskPrompt.remove());
  renderDialogTask();
  pending.set({ type: 'close', taskId: 'task' });
  otherTaskPrompt.focus();

  setActiveTask('task');
  await nextFrame();
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(document.querySelector('.test-close-note')).toBeNull();
  await nextFrame();
  expect(document.activeElement).not.toBe(otherTaskPrompt);
});

it.each([
  ['Finish', '.test-finish-open', '.test-finish-cleanup'],
  ['Close', '.test-close-open', '.test-close-note'],
])('brings its task forward when %s is clicked in a background column', (_, opener, field) => {
  const task: Task = {
    id: 'task',
    name: 'Task',
    projectId: 'project',
    agentIds: ['agent'],
    shellAgentIds: [],
    notes: '',
    gitIsolation: 'worktree',
    branchName: 'task/x',
    worktreePath: '/tmp/task',
    lastPrompt: '',
  };
  onTestFinished(() => setActiveTask('other-task'));
  const container = document.createElement('div');
  document.body.append(container);
  dispose = render(
    () => <TaskPanel task={task} isActive={store.activeTaskId === 'task'} />,
    container,
  );
  // The real button stops the click before the column would activate the task.
  expectDefined(container.querySelector<HTMLButtonElement>(opener)).click();
  expect(store.activeTaskId).toBe('task');
  const shown = document.querySelector(field);
  expect(shown).not.toBeNull();
  expect(shown?.closest('[hidden]')).toBeNull();
});

it('marks the column of a task that needs the user, so that it is never dimmed', () => {
  vi.useFakeTimers();
  const { container, task } = mountEmptyTask();
  const column = expectDefined(container.querySelector('.task-column'));
  const marked = () => column.classList.contains('needs-user');
  expect(marked()).toBe(false);

  onTestFinished(() => setCoreStore('tasks', { task: undefined }));
  setCoreStore('tasks', { task: { ...task } });
  setCoreStore('tasks', 'task', 'needsReview', true);
  expect(marked()).toBe(true);

  // Calm for a moment only: it would flicker if it dimmed and brightened again.
  setCoreStore('tasks', 'task', 'needsReview', false);
  vi.advanceTimersByTime(NEEDS_USER_HOLD_MS - 1);
  expect(marked()).toBe(true);
  vi.advanceTimersByTime(1);
  expect(marked()).toBe(false);
});
