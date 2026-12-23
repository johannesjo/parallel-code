import { createProjectFilterTransition } from '../lib/projectFilterTransition';
import { matchesTaskProjectFilter, taskProjectFilter } from '../store/task-project-filter';
import {
  batch,
  Show,
  For,
  createMemo,
  createEffect,
  createSignal,
  on,
  onMount,
  onCleanup,
  untrack,
  ErrorBoundary,
  type JSX,
} from 'solid-js';
import {
  store,
  pickAndAddProject,
  closeTerminal,
  setTaskViewportVisibility,
  taskNeedsAttention,
  getPanelUserSize,
  setPanelUserSize,
  deletePanelUserSize,
  scrollTaskElementIntoView,
  toggleNewTaskPanel,
} from '../store/store';
import { DocumentWorkspaceColumn } from '../documents/DocumentWorkspaceColumn';
import { documentAgentTaskId } from '../documents/task-id';
import { scrollTaskIntoView } from '../store/focused-panel';
import { boardSidePanelOpen, withViewTransitionOffBoard } from '../store/project-pages';
import { projectThreadId, threadBeside } from '../store/project-thread-view';
import { vizSidePanelOpen } from '../store/visualizations';
import { isTaskBackgrounded } from '../store/background-tasks';
import { codeProjects } from '../store/projects';
import { readCloseLosses } from '../store/task-close-losses';
import { closeStartsNotice } from '../store/task-suggestions';
import { autoTaskColumnWidth } from '../store/task-column';
import { computeTileOrder } from '../store/sidebar-order';
import type { Task } from '../store/types';
import { closeTaskNow } from './CloseTaskDialog';
import { TaskPanel } from './TaskPanel';
import { TerminalPanel } from './TerminalPanel';
import { NewTaskPanel } from './NewTaskPanel';
import { NewTaskPlaceholder } from './NewTaskPlaceholder';
import { CrashBoundary } from './CrashBoundary';
import { PanelCrash } from './PanelCrash';
import { markDirty } from '../lib/terminalFitManager';
import { theme } from '../lib/theme';
import { mod } from '../lib/platform';
import { createCtrlShiftWheelResizeHandler } from '../lib/wheelZoom';
import { prefersMotion } from '../lib/reducedMotion';
import { TASK_TILE_DEFAULT_WIDTH, TASK_TILE_MIN_WIDTH } from '../lib/layout-sizes';
import { FolderIcon } from './icons';

const VIEWPORT_EPSILON_PX = 4;

/** Tiling-layout top-level child. Distinct from `PanelChild` because this
 *  layout owns its own horizontal drag model — fixed placeholders, per-panel
 *  min/max widths, pixel-precise persisted sizes — that doesn't map onto the
 *  flex-first ResizablePanel semantics. */
interface TileChild {
  id: string;
  initialSize?: number;
  minSize?: number;
  maxSize?: number;
  fixed?: boolean;
  content: () => JSX.Element;
}

let askingToClose = false;

/** Asks in the system's dialog, as the app's own may be what crashed. */
async function closeCrashedTask(task: Task): Promise<void> {
  if (askingToClose) return;
  askingToClose = true;
  const losses = await readCloseLosses(task).finally(() => (askingToClose = false));
  const question =
    task.gitIsolation !== 'worktree' || task.externalWorktree
      ? 'Close this task? Running agents and shells will be stopped.'
      : 'Close this task? The worktree and branch will be deleted.';
  const starts = closeStartsNotice(task) ?? [];
  if (window.confirm([question, ...losses].concat(starts).join('\n\n')))
    void closeTaskNow(task.id, 'closed');
}

/** The empty workspace's one action: neutral, as routine actions are. */
const emptyStateButtonStyle = (): JSX.CSSProperties => ({
  background: theme.controlBg,
  border: `1px solid ${theme.border}`,
  'border-radius': 'var(--radius-md)',
  padding: '8px 20px',
  color: theme.fg,
  cursor: 'pointer',
  'font-size': '14px',
  'font-weight': '500',
  display: 'flex',
  'align-items': 'center',
  gap: '6px',
});

function WorkspaceMessage(props: { title: string; hint: string }) {
  return (
    <div style={{ 'text-align': 'center' }}>
      <div
        style={{
          'font-size': '16px',
          color: theme.fgMuted,
          'font-weight': '500',
          'margin-bottom': '6px',
        }}
      >
        {props.title}
      </div>
      <div style={{ 'font-size': '13px', color: theme.fgSubtle }}>{props.hint}</div>
    </div>
  );
}

export function TilingLayout() {
  const documentTaskId = () =>
    store.activeDocumentProjectId ? documentAgentTaskId(store.activeDocumentProjectId) : null;
  // Snoozed tiles stay mounted, like filtered-out ones, so running agents keep
  // their terminals; hiding them means no click into one can end its snooze.
  // The task beside Project chat shows whichever project the filter names.
  const isHiddenTask = (id: string) =>
    projectThreadId() !== id && (!matchesTaskProjectFilter(id) || isTaskBackgrounded(id));
  const hasPanels = () => store.taskOrder.some((id) => !isHiddenTask(id)) || !!documentTaskId();
  const hasSnoozedTasks = () =>
    [...store.taskOrder, ...store.collapsedTaskOrder].some(
      (id) => matchesTaskProjectFilter(id) && isTaskBackgrounded(id),
    );
  // Focus mode and the board's side panel show one item, the draft while there is one.
  // The Visualizations view shows the task picked on its page, even over a draft.
  // Beside Project chat, the task it opened shows; a draft hides it until sent or cancelled.
  const focusMode = () =>
    vizSidePanelOpen() ||
    boardSidePanelOpen() ||
    threadBeside() ||
    (store.focusMode && (hasPanels() || store.showNewTaskPanel));
  const shownId = () =>
    threadBeside()
      ? projectThreadId()
      : store.showNewTaskPanel && !vizSidePanelOpen()
        ? '__new-task'
        : store.activeTaskId;
  let containerRef: HTMLDivElement | undefined;
  createProjectFilterTransition(taskProjectFilter, () => containerRef);
  let previousProjectFilter = taskProjectFilter();
  const [hasOverflowLeft, setHasOverflowLeft] = createSignal(false);
  const [hasOverflowRight, setHasOverflowRight] = createSignal(false);
  const [dragging, setDragging] = createSignal<number | null>(null);
  // Transient per-drag width overrides. Written on mousemove, committed to
  // store.panelSizes on mouseup. Keeps autosave's snapshot stable mid-drag.
  const [dragPreview, setDragPreview] = createSignal<Record<string, number>>({});
  let cancelDrag: (() => void) | undefined;
  onCleanup(() => cancelDrag?.());
  let isFirstActiveTaskScroll = true;
  let wasNewTaskPanelOpen = store.showNewTaskPanel;

  function sizeFor(child: TileChild): number {
    const size =
      dragPreview()[child.id] ?? getPanelUserSize(`tiling:${child.id}`) ?? child.initialSize ?? 200;
    return Math.min(child.maxSize ?? Infinity, Math.max(child.minSize ?? 0, size));
  }

  const syncTaskViewportVisibility = (
    entries: Record<string, 'visible' | 'offscreen-left' | 'offscreen-right'>,
  ) => {
    const current = store.taskViewportVisibility;
    const currentKeys = Object.keys(current);
    const nextKeys = Object.keys(entries);
    if (currentKeys.length === nextKeys.length) {
      let changed = false;
      for (const key of nextKeys) {
        if (current[key] !== entries[key]) {
          changed = true;
          break;
        }
      }
      if (!changed) return;
    }
    setTaskViewportVisibility(entries);
  };

  const updateViewportState = () => {
    if (!containerRef || focusMode()) {
      setHasOverflowLeft(false);
      setHasOverflowRight(false);
      syncTaskViewportVisibility({});
      return;
    }

    const maxScrollLeft = containerRef.scrollWidth - containerRef.clientWidth;
    const isOverflowing = maxScrollLeft > 1;
    setHasOverflowLeft(isOverflowing && containerRef.scrollLeft > 1);
    setHasOverflowRight(isOverflowing && containerRef.scrollLeft < maxScrollLeft - 1);

    const containerRect = containerRef.getBoundingClientRect();
    const nextVisibility: Record<string, 'visible' | 'offscreen-left' | 'offscreen-right'> = {};
    const taskEls = containerRef.querySelectorAll<HTMLElement>('[data-task-id]');
    for (const el of taskEls) {
      const taskId = el.dataset.taskId;
      if (!taskId || (!store.tasks[taskId] && taskId !== documentTaskId())) continue;
      if (store.tasks[taskId] && isHiddenTask(taskId)) continue;
      const rect = el.getBoundingClientRect();
      if (rect.right <= containerRect.left + VIEWPORT_EPSILON_PX) {
        nextVisibility[taskId] = 'offscreen-left';
      } else if (rect.left >= containerRect.right - VIEWPORT_EPSILON_PX) {
        nextVisibility[taskId] = 'offscreen-right';
      } else {
        nextVisibility[taskId] = 'visible';
      }
    }
    syncTaskViewportVisibility(nextVisibility);
  };

  const offscreenAttention = createMemo(() => {
    let left = false;
    let right = false;
    for (const taskId of store.taskOrder) {
      if (!store.tasks[taskId]) continue;
      const visibility = store.taskViewportVisibility[taskId];
      if (!visibility || visibility === 'visible') continue;
      if (!taskNeedsAttention(taskId)) continue;
      if (visibility === 'offscreen-left') left = true;
      if (visibility === 'offscreen-right') right = true;
      if (left && right) break;
    }
    return { left, right };
  });

  onMount(() => {
    if (!containerRef) return;
    const handleWheel = createCtrlShiftWheelResizeHandler((deltaPx) => {
      if (focusMode()) return;
      // Single batch so every consumer of `panelUserSize` (each panel wrapper)
      // re-runs once per wheel tick instead of once per modified key.
      batch(() => {
        for (const child of panelChildren()) {
          if (child.fixed) continue;
          const current = sizeFor(child);
          const min = child.minSize ?? 30;
          const max = child.maxSize ?? Infinity;
          setPanelUserSize(`tiling:${child.id}`, Math.min(max, Math.max(min, current + deltaPx)));
        }
      });
      requestAnimationFrame(() => updateViewportState());
    });
    let scrollRafPending = false;
    const handleScroll = () => {
      if (scrollRafPending) return;
      scrollRafPending = true;
      requestAnimationFrame(() => {
        scrollRafPending = false;
        updateViewportState();
      });
    };
    let resizeObserver: ResizeObserver | undefined;
    const observeStrip = () => {
      resizeObserver?.disconnect();
      if (!containerRef) return;
      resizeObserver = new ResizeObserver(() => updateViewportState());
      resizeObserver.observe(containerRef);
      const content = containerRef.firstElementChild;
      if (content instanceof HTMLElement) resizeObserver.observe(content);
      updateViewportState();
    };
    const mutationObserver = new MutationObserver(() => observeStrip());

    containerRef.addEventListener('wheel', handleWheel, { passive: false });
    containerRef.addEventListener('scroll', handleScroll, { passive: true });
    mutationObserver.observe(containerRef, { childList: true });
    observeStrip();

    onCleanup(() => {
      containerRef?.removeEventListener('wheel', handleWheel);
      containerRef?.removeEventListener('scroll', handleScroll);
      mutationObserver.disconnect();
      resizeObserver?.disconnect();
      setTaskViewportVisibility({});
    });
  });

  // Recompute viewport state when panel order/structure changes.
  createEffect(() => {
    // The tile order, not the raw one: reordering projects moves tiles too.
    void computeTileOrder().join('|');
    void store.taskOrder.filter(isTaskBackgrounded).join('|');
    void taskProjectFilter();
    void documentTaskId();
    requestAnimationFrame(() => updateViewportState());
  });

  // Scroll the active task panel into view when selection changes.
  // No-op in focus mode: panels are absolute-positioned, scrolling is meaningless.
  createEffect(() => {
    const activeId = store.activeTaskId;
    const projectFilter = taskProjectFilter();
    const filterChanged = projectFilter !== previousProjectFilter;
    previousProjectFilter = projectFilter;
    const newTaskPanelOpen = store.showNewTaskPanel;
    const returningFromNewTask = wasNewTaskPanelOpen && !newTaskPanelOpen;
    const openingNewTask = !wasNewTaskPanelOpen && newTaskPanelOpen;
    wasNewTaskPanelOpen = newTaskPanelOpen;
    if (!containerRef) return;
    if (focusMode()) return;
    // The draft scrolls itself into view. Don't rely on the draft's focus to
    // cancel this scroll: an unfocused window (a link dropped from another app)
    // fires no focus events, and the active task would pull the strip back.
    if (newTaskPanelOpen && (!activeId || openingNewTask)) return;
    if (!activeId) {
      updateViewportState();
      return;
    }

    const el = containerRef.querySelector<HTMLElement>(`[data-task-id="${CSS.escape(activeId)}"]`);
    if (el) {
      // The draft is opened at the far end of the strip. Returning across a
      // long task list must not turn a synchronous Cancel into a long pan.
      const behavior: ScrollBehavior =
        isFirstActiveTaskScroll || returningFromNewTask || filterChanged ? 'instant' : 'smooth';
      isFirstActiveTaskScroll = false;
      scrollTaskIntoView(activeId, behavior);
    }
    requestAnimationFrame(() => updateViewportState());
  });

  createEffect(() => {
    if (!store.showNewTaskPanel) return;
    const frame = requestAnimationFrame(() => {
      const draft = containerRef?.querySelector<HTMLElement>('[data-new-task-panel]');
      if (containerRef && draft) scrollTaskElementIntoView(containerRef, draft, 'instant');
      updateViewportState();
    });
    onCleanup(() => cancelAnimationFrame(frame));
  });

  // In focus mode: re-fit terminals of the newly active task so xterm picks up
  // the full-width container dimensions (visibility:hidden doesn't trigger
  // ResizeObserver).
  createEffect(() => {
    const activeId = store.activeTaskId;
    if (!focusMode() || !activeId) return;
    const task = store.tasks[activeId];
    if (task) {
      for (const agentId of task.agentIds) markDirty(agentId);
      for (const shellId of task.shellAgentIds) markDirty(shellId);
    }
    const terminal = store.terminals[activeId];
    if (terminal) markDirty(terminal.agentId);
  });

  // Cache TileChild objects by ID so <For> sees stable references
  // and doesn't unmount/remount panels when taskOrder changes.
  const panelCache = new Map<string, TileChild>();

  // Solid re-inserts a kept panel when every neighbour changes at once (the
  // first task arriving beside an open draft), and a moved node loses focus.
  let focusBeforePanelUpdate: HTMLElement | null = null;
  // Tasks start and close by themselves, so columns off screen come and go while the user reads.
  let placeBeforePanelUpdate: { column: HTMLElement; left: number } | null = null;

  /** The column to hold in place: the active one if it is on screen, else the first that is. */
  function placeToHold(leaving: string[]): typeof placeBeforePanelUpdate {
    const seen = store.taskViewportVisibility;
    // One that closes on screen leaves its place to the next.
    if (leaving.some((id) => !seen[id]?.startsWith('offscreen'))) return null;
    const columns = containerRef?.querySelectorAll<HTMLElement>('[data-task-id]') ?? [];
    const shown = [...columns].filter((el) => seen[el.dataset.taskId ?? ''] === 'visible');
    const column = shown.find((el) => el.dataset.taskId === store.activeTaskId) ?? shown[0];
    return column ? { column, left: column.getBoundingClientRect().left } : null;
  }

  const panelChildren = createMemo((): TileChild[] => {
    const focused = document.activeElement;
    focusBeforePanelUpdate =
      focused instanceof HTMLElement && containerRef?.contains(focused) ? focused : null;
    const currentIds = new Set<string>(store.taskOrder);
    if (hasPanels()) currentIds.add('__placeholder');
    if (documentTaskId()) currentIds.add('__document-workspace');
    if (store.showNewTaskPanel) currentIds.add('__new-task');

    // Remove stale entries for deleted tasks
    const leaving = [...panelCache.keys()].filter((key) => !currentIds.has(key));
    const arrives = store.taskOrder.some((id) => !panelCache.has(id));
    placeBeforePanelUpdate =
      leaving.length > 0 || arrives ? untrack(() => placeToHold(leaving)) : null;
    for (const key of leaving) panelCache.delete(key);

    // Grouped visual order first; tasks hidden by the project filter stay
    // mounted (and display:none) so their terminals survive, but trail the
    // visible tiles so drag indices stay aligned with the visible order.
    const visibleIds = computeTileOrder();
    const visibleSet = new Set(visibleIds);
    const hiddenIds = store.taskOrder.filter(
      (id) => !visibleSet.has(id) && (!!store.tasks[id] || !!store.terminals[id]),
    );

    const panels: TileChild[] = [...visibleIds, ...hiddenIds].map((panelId) => {
      let cached = panelCache.get(panelId);
      if (!cached) {
        cached = {
          id: panelId,
          // Reactive, so an undragged column follows its panes and canvas.
          get initialSize() {
            return autoTaskColumnWidth(panelId);
          },
          minSize: TASK_TILE_MIN_WIDTH,
          content: () => {
            const task = store.tasks[panelId];
            const terminal = store.terminals[panelId];
            const appearanceClass = prefersMotion() ? 'task-appearing' : undefined;
            // eslint-disable-next-line solid/components-return-once
            if (!task && !terminal) return <div />;
            return (
              <div
                data-task-id={panelId}
                class={
                  task?.closingStatus === 'removing' || terminal?.closingStatus === 'removing'
                    ? 'task-removing'
                    : appearanceClass
                }
                style={{
                  height: '100%',
                  // The strip owns the vertical gutter, including space for
                  // shadows on themes that use them.
                  padding: store.themePreset.startsWith('islands-')
                    ? focusMode()
                      ? '0'
                      : '0 1px'
                    : '0 3px',
                  'box-sizing': 'border-box',
                }}
                onAnimationEnd={(e) => {
                  if (e.animationName === 'taskAppear')
                    e.currentTarget.classList.remove('task-appearing');
                }}
                onAnimationCancel={(e) => {
                  if (e.animationName === 'taskAppear')
                    e.currentTarget.classList.remove('task-appearing');
                }}
              >
                <ErrorBoundary
                  fallback={(err, reset) => (
                    <PanelCrash
                      err={err}
                      onRetry={reset}
                      closeLabel={store.tasks[panelId] ? 'Close task' : 'Close terminal'}
                      onClose={() => {
                        const task = store.tasks[panelId];
                        if (task) void closeCrashedTask(task);
                        else if (store.terminals[panelId]) closeTerminal(panelId);
                      }}
                    />
                  )}
                >
                  {task ? (
                    <TaskPanel task={task} isActive={store.activeTaskId === panelId} />
                  ) : terminal ? (
                    <TerminalPanel terminal={terminal} isActive={store.activeTaskId === panelId} />
                  ) : null}
                </ErrorBoundary>
              </div>
            );
          },
        };
        panelCache.set(panelId, cached);
      }
      return cached;
    });

    // One document workspace, kept mounted when its project or active task changes.
    if (documentTaskId()) {
      let documentPanel = panelCache.get('__document-workspace');
      if (!documentPanel) {
        documentPanel = {
          id: '__document-workspace',
          // Leave room for the document and agent to open side by side.
          initialSize: 960,
          minSize: TASK_TILE_MIN_WIDTH,
          content: () => (
            <div
              data-task-id={documentTaskId()}
              style={{
                height: '100%',
                padding: store.themePreset.startsWith('islands-')
                  ? focusMode()
                    ? '0'
                    : '0 1px'
                  : '0 3px',
                'box-sizing': 'border-box',
              }}
            >
              <DocumentWorkspaceColumn />
            </div>
          ),
        };
        panelCache.set('__document-workspace', documentPanel);
      }
      panels.push(documentPanel);
    }

    if (store.showNewTaskPanel) {
      let draft = panelCache.get('__new-task');
      if (!draft) {
        draft = {
          id: '__new-task',
          initialSize: TASK_TILE_DEFAULT_WIDTH,
          minSize: TASK_TILE_MIN_WIDTH,
          content: () => {
            const close = () => withViewTransitionOffBoard(() => toggleNewTaskPanel(false));
            return (
              <CrashBoundary name="New task form" onClose={close}>
                <NewTaskPanel open={store.showNewTaskPanel} onClose={close} />
              </CrashBoundary>
            );
          },
        };
        panelCache.set('__new-task', draft);
      }
      panels.push(draft);
    }

    if (hasPanels()) {
      let placeholder = panelCache.get('__placeholder');
      if (!placeholder) {
        placeholder = {
          id: '__placeholder',
          initialSize: 54,
          fixed: true,
          content: () => <NewTaskPlaceholder />,
        };
        panelCache.set('__placeholder', placeholder);
      }
      panels.push(placeholder);
    }

    return panels;
  });

  createEffect(
    on(
      () => [focusMode(), taskProjectFilter(), ...panelChildren().map((child) => child.id)],
      () => cancelDrag?.(),
    ),
  );

  // Runs after the list update: give focus back so typing is not interrupted, and scroll by
  // as much as the column on screen moved.
  createEffect(() => {
    panelChildren();
    const el = focusBeforePanelUpdate;
    focusBeforePanelUpdate = null;
    if (el?.isConnected && document.activeElement === document.body)
      el.focus({ preventScroll: true });
    const place = placeBeforePanelUpdate;
    placeBeforePanelUpdate = null;
    if (!containerRef || !place?.column.isConnected) return;
    const moved = place.column.getBoundingClientRect().left - place.left;
    // Setting the same position again would end a scroll that is still running.
    if (moved !== 0) containerRef.scrollLeft += moved;
  });

  function handleDragStart(index: number, e: MouseEvent) {
    if (e.button !== 0) return;
    cancelDrag?.();
    const panels = panelChildren();
    const child = panels[index];
    if (!child || child.fixed) return;
    e.preventDefault();
    const startX = e.clientX;
    const startSize = sizeFor(child);
    const minSize = child.minSize ?? 30;
    const maxSize = child.maxSize ?? Infinity;
    const key = `tiling:${child.id}`;
    let latest = startSize;
    setDragging(index);

    function onMove(ev: MouseEvent) {
      latest = Math.min(maxSize, Math.max(minSize, startSize + (ev.clientX - startX)));
      setDragPreview({ [child.id]: latest });
    }
    function cleanup() {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', cancel);
      cancelDrag = undefined;
      setDragging(null);
    }
    function cancel() {
      cleanup();
      setDragPreview({});
    }
    function onUp() {
      cleanup();
      batch(() => {
        if (latest !== startSize) setPanelUserSize(key, latest);
        setDragPreview({});
      });
    }
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', cancel);
    cancelDrag = cancel;
  }

  return (
    <div class="tiling-layout-shell">
      <div ref={containerRef} class="tiling-layout-strip" data-tiling-strip>
        <div
          style={{
            display: 'flex',
            'flex-direction': 'row',
            height: '100%',
            position: 'relative',
            ...(focusMode() ? { width: '100%' } : { width: 'fit-content', 'min-width': '100%' }),
          }}
        >
          <Show when={!hasPanels() && !store.showNewTaskPanel}>
            <div
              class="empty-state"
              style={{
                display: 'flex',
                'align-items': 'center',
                'justify-content': 'center',
                flex: '1',
                'min-width': '0',
                padding: '20px',
                'box-sizing': 'border-box',
                height: '100%',
                'flex-direction': 'column',
                gap: '16px',
              }}
            >
              <Show
                when={store.collapsedTaskOrder.length === 0 && !hasSnoozedTasks()}
                fallback={
                  <WorkspaceMessage
                    title={hasSnoozedTasks() ? 'All tasks are snoozed' : 'All tasks are collapsed'}
                    hint="Click a task in the sidebar to restore it"
                  />
                }
              >
                <Show
                  when={codeProjects().length > 0}
                  fallback={
                    <>
                      <div
                        style={{
                          width: '56px',
                          height: '56px',
                          'border-radius': 'var(--radius-lg)',
                          background: theme.islandBg,
                          border: `1px solid ${theme.border}`,
                          display: 'flex',
                          'align-items': 'center',
                          'justify-content': 'center',
                          color: theme.fgSubtle,
                        }}
                      >
                        <FolderIcon size={24} />
                      </div>
                      <div style={{ 'text-align': 'center' }}>
                        <div
                          style={{
                            'font-size': '16px',
                            color: theme.fgMuted,
                            'font-weight': '500',
                            'margin-bottom': '6px',
                          }}
                        >
                          Add your first project to get started
                        </div>
                        <div style={{ 'font-size': '13px', color: theme.fgSubtle }}>
                          A project is a local folder with your code
                        </div>
                      </div>
                      <button
                        class="btn-secondary"
                        type="button"
                        onClick={() => pickAndAddProject()}
                        style={emptyStateButtonStyle()}
                      >
                        <FolderIcon size={14} />
                        Add project
                      </button>
                    </>
                  }
                >
                  <div style={{ 'text-align': 'center' }}>
                    <div
                      style={{
                        'font-size': '16px',
                        color: theme.fgMuted,
                        'font-weight': '500',
                        'margin-bottom': '6px',
                      }}
                    >
                      No tasks yet
                    </div>
                    <button
                      class="btn-secondary"
                      type="button"
                      onClick={() => withViewTransitionOffBoard(() => toggleNewTaskPanel(true))}
                      style={{ ...emptyStateButtonStyle(), margin: '10px auto' }}
                    >
                      New task
                    </button>
                    <div style={{ 'font-size': '13px', color: theme.fgSubtle }}>
                      or press{' '}
                      <kbd
                        style={{
                          background: theme.controlBg,
                          border: `1px solid ${theme.border}`,
                          'border-radius': 'var(--radius-xs)',
                          padding: '2px 6px',
                          'font-family': "'JetBrains Mono', monospace",
                          'font-size': '12px',
                        }}
                      >
                        {mod}+N
                      </kbd>
                    </div>
                  </div>
                </Show>
              </Show>
            </div>
          </Show>
          {/* A snoozed task can return, or an agent start one, with nothing selected. */}
          <Show when={focusMode() && hasPanels() && !shownId()}>
            <div
              class="empty-state"
              style={{ flex: '1', display: 'grid', 'place-content': 'center', height: '100%' }}
            >
              <WorkspaceMessage
                title="No task is open"
                hint="Click a task in the sidebar to open it"
              />
            </div>
          </Show>
          <For each={panelChildren()}>
            {(child, i) => {
              const filteredOut = () =>
                store.taskOrder.includes(child.id) && isHiddenTask(child.id);
              const isShown = () =>
                (child.id === '__document-workspace' ? documentTaskId() : child.id) === shownId();
              const wrapperStyle = createMemo((): JSX.CSSProperties => {
                if (filteredOut()) return { display: 'none' };
                const isPlaceholder = child.id === '__placeholder';
                if (focusMode()) {
                  if (isPlaceholder) return { display: 'none' };
                  const isActive = isShown();
                  return {
                    position: 'absolute',
                    inset: store.themePreset.startsWith('islands-') ? '0 4px 0 0' : '0',
                    width: '100%',
                    height: '100%',
                    visibility: isActive ? 'visible' : 'hidden',
                    // visibility alone still counts as intersecting, so xterm
                    // would keep repainting every hidden streaming pane.
                    // content-visibility makes it report off-screen and pause.
                    'content-visibility': isActive ? 'visible' : 'hidden',
                    'pointer-events': isActive ? 'auto' : 'none',
                    overflow: 'visible',
                  };
                }
                const s = sizeFor(child);
                const min = child.minSize ?? 0;
                return {
                  width: `${s}px`,
                  'min-width': `${min}px`,
                  'flex-shrink': '0',
                  // Panels clip their own content; let their shadows reach
                  // into the gutter between tiles.
                  overflow: isPlaceholder ? 'hidden' : 'visible',
                };
              });
              const showHandle = () =>
                !filteredOut() && !focusMode() && !child.fixed && i() < panelChildren().length - 1;
              return (
                <>
                  <div
                    style={wrapperStyle()}
                    classList={{ 'tiling-panel-shown': isShown() }}
                    inert={focusMode() && !isShown()}
                  >
                    {child.content()}
                  </div>
                  <Show when={showHandle()}>
                    <div
                      class={`resize-handle resize-handle-h tiling-strip-handle ${dragging() === i() ? 'dragging' : ''}`}
                      onMouseDown={(e) => handleDragStart(i(), e)}
                      onDblClick={() => {
                        if (dragging() !== null) return;
                        const panels = panelChildren();
                        const left = panels[i()];
                        const right = panels
                          .slice(i() + 1)
                          .find(
                            (panel) =>
                              !store.taskOrder.includes(panel.id) || !isHiddenTask(panel.id),
                          );
                        if (!left || !right) return;
                        deletePanelUserSize([`tiling:${left.id}`, `tiling:${right.id}`]);
                        requestAnimationFrame(() => updateViewportState());
                      }}
                    />
                  </Show>
                </>
              );
            }}
          </For>
        </div>
      </div>

      <Show when={hasOverflowLeft()}>
        <div
          class={`tiling-layout-scroll-affordance tiling-layout-scroll-affordance-left${offscreenAttention().left ? ' tiling-layout-scroll-affordance-attention' : ''}`}
          onClick={() =>
            containerRef?.scrollTo({ left: 0, behavior: prefersMotion() ? 'smooth' : 'instant' })
          }
          title={
            offscreenAttention().left
              ? 'Tasks need attention off-screen to the left — click to scroll'
              : 'Scroll to start'
          }
        />
      </Show>

      <Show when={hasOverflowRight()}>
        <div
          class={`tiling-layout-scroll-affordance tiling-layout-scroll-affordance-right${offscreenAttention().right ? ' tiling-layout-scroll-affordance-attention' : ''}`}
          onClick={() =>
            containerRef?.scrollTo({
              left: containerRef.scrollWidth - containerRef.clientWidth,
              behavior: prefersMotion() ? 'smooth' : 'instant',
            })
          }
          title={
            offscreenAttention().right
              ? 'Tasks need attention off-screen to the right — click to scroll'
              : 'Scroll to end'
          }
        />
      </Show>
    </div>
  );
}
