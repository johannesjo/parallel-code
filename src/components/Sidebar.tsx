import { taskProjectFilter } from '../store/task-project-filter';
import { TaskProjectFilter } from './TaskProjectFilter';
import { createProjectFilterTransition } from '../lib/projectFilterTransition';
import {
  createSignal,
  createEffect,
  createMemo,
  onMount,
  onCleanup,
  untrack,
  For,
  Show,
} from 'solid-js';
import type { JSX } from 'solid-js';
import {
  BotIcon,
  ChevronDownAltIcon,
  ClockIcon,
  FolderIcon,
  KebabIcon,
  PlusLargeIcon,
  StarIcon,
} from './icons';
import { createTaskContextMenu } from './task-context-menu';
import { topDialog } from '../lib/dialog-stack';
import { errMessage } from '../lib/log';
import {
  store,
  pickAndAddProject,
  toggleNewTaskPanel,
  setActiveTask,
  reorderTaskVisually,
  getTaskDotStatus,
  getTaskAttentionState,
  getTaskViewportVisibility,
  registerFocusFn,
  unregisterFocusFn,
  focusSidebar,
  unfocusSidebar,
  leaveSidebar,
  clearSidebarRow,
  navigateRow,
  setTaskFocusedPanel,
  getTaskFocusedPanel,
  getPanelUserSize,
  setPanelUserSize,
  setProjectTasksCollapsed,
  setProjectsCollapsed,
  uncollapseTask,
  isProjectMissing,
  showNotification,
  isTaskUnread,
} from '../store/store';
import type { Project } from '../store/types';
import type { TaskAttentionState } from '../store/store';
import {
  computeSidebarDraggableTaskOrder,
  computeSidebarTaskOrder,
  computeGroupedTasks,
  getCoordinatorChildren,
} from '../store/sidebar-order';
import { AttentionTray } from './AttentionTray';
import { ConnectPhoneModal } from './ConnectPhoneModal';
import { RemoveProjectConfirm } from './RemoveProjectConfirm';
import { menuPointFor, ProjectMenu } from './project-menu';
import { EditProjectDialog } from './EditProjectDialog';
import { codeProjects, sidebarProjects } from '../store/projects';
import { openLibrary } from '../store/library-page';
import { ImportWorktreesDialog } from './ImportWorktreesDialog';
import { SidebarDocuments } from './SidebarDocuments';
import { SidebarFooter } from './SidebarFooter';
import { ArchivedChildrenGroup } from './ArchivedChildrenGroup';
import { IconButton } from './IconButton';
import { StatusDot, getDotTooltip } from './StatusDot';
import { ProjectSwatch } from './ProjectSwatch';
import { theme } from '../lib/theme';
import { sf } from '../lib/fontScale';
import { abbreviateHomePath } from '../lib/path';
import { invoke } from '../lib/ipc';
import { IPC } from '../../electron/ipc/channels';
import type { ImportableWorktree } from '../ipc/types';
import { prefersMotion } from '../lib/reducedMotion';
import { withViewTransitionOffBoard } from '../store/project-pages';
import { isTaskBackgrounded } from '../store/background-tasks';
import { hasTrayEntry } from '../store/sidebar-attention';
import { getCiGlyphState } from '../store/pr-checks-state';
import { taskLeadWatchId } from '../store/task-prs';

const DRAG_THRESHOLD = 5;
const TYPING_PAUSE_MS = 1000;
const SIDEBAR_DEFAULT_WIDTH = 240;
const SIDEBAR_MIN_WIDTH = 160;
const SIDEBAR_MAX_WIDTH = 480;
const SIDEBAR_SIZE_KEY = 'sidebar:width';

/** The task list is the primary navigation surface. When both lists are dense,
 *  cap projects after a few visible rows so tasks keep most of the sidebar. */
const TASKS_LIST_MIN_HEIGHT = '180px';
const PROJECTS_LIST_DEFAULT_MAX_HEIGHT = '40vh';
const PROJECTS_LIST_DENSE_MAX_HEIGHT = 'min(24vh, 180px)';
const DENSE_SIDEBAR_LIST_THRESHOLD = 4;

const taskRowId = (taskId: string) => `sidebar-task-${taskId}`;
const projectRowId = (projectId: string) => `sidebar-project-${projectId}`;

function getAttentionColor(attention: TaskAttentionState): string | null {
  if (attention === 'needs_input') return theme.warning;
  if (attention === 'error') return theme.error;
  if (attention === 'review') return theme.review;
  return null;
}

interface OffscreenAttentionInfo {
  attention: TaskAttentionState;
  color: string;
  arrow: string;
  label: string | null;
}

function getOffscreenAttentionInfo(taskId: string): OffscreenAttentionInfo | null {
  // The badge points along the tile strip, which the board covers; a hidden
  // strip measures every tile as off to the left.
  if (store.boardView) return null;
  const visibility = getTaskViewportVisibility(taskId);
  if (!visibility || visibility === 'visible') return null;
  const attention = getTaskAttentionState(taskId);
  // `active` and `shell_busy` join the quiet states: an agent or terminal working
  // off-screen is normal progress, not a reason to pull the eye back to it.
  if (
    attention === 'idle' ||
    attention === 'ready' ||
    attention === 'active' ||
    attention === 'shell_busy'
  ) {
    return null;
  }
  const color = getAttentionColor(attention) ?? theme.accent;
  const side = visibility === 'offscreen-left' ? 'left' : 'right';
  const arrow = visibility === 'offscreen-left' ? '←' : '→';
  let label: string | null = null;
  if (attention === 'needs_input') label = `Needs input, off-screen to the ${side}`;
  if (attention === 'error') label = `Error, off-screen to the ${side}`;
  return { attention, color, arrow, label };
}

function createOffscreenAttentionState(taskId: () => string) {
  const info = createMemo(() => getOffscreenAttentionInfo(taskId()));
  return {
    hasAttention: () => info() !== null,
    attention: () => info()?.attention,
    color: () => info()?.color ?? theme.accent,
    arrow: () => info()?.arrow,
    label: () => info()?.label ?? null,
  };
}

/** Small bot/coordinator icon (16x16 SVG). */
function CoordinatorIcon() {
  return <BotIcon size={12} style={{ 'flex-shrink': '0', opacity: '0.7' }} />;
}

function DirectBranchBadge(props: { branchName: string }) {
  return (
    <span
      title={`Works directly on ${props.branchName}`}
      style={{
        // Plain label: working on a branch is routine; the cards flag what needs attention.
        'font-size': sf(10),
        color: theme.fgSubtle,
        'flex-shrink': '0',
        'max-width': '45%',
        overflow: 'hidden',
        'text-overflow': 'ellipsis',
        'white-space': 'nowrap',
      }}
    >
      {props.branchName}
    </span>
  );
}

/** Task name on one line, so every row is the same height. The row's tooltip
 *  starts with the full name, so the name sets none that would hide the status. Bold, not badged, when an agent finished while the
 *  task was off screen. */
function TaskName(props: {
  name: string;
  unread?: boolean;
  backgrounded?: boolean;
  reviewing?: boolean;
}) {
  return (
    <>
      <span class="task-item-name" style={{ 'font-weight': props.unread ? '700' : undefined }}>
        {props.name}
      </span>
      <Show when={props.backgrounded}>
        {/* Same clock as the Later menu's snooze actions. */}
        <ClockIcon
          size={11}
          title="Snoozed"
          style={{ color: theme.fgSubtle, 'flex-shrink': '0' }}
        />
      </Show>
      <Show when={props.reviewing}>
        {/* Muted, not a badge: the review is routine work the user can leave running. */}
        <span
          class="inline-spinner"
          role="img"
          aria-label="Reviewing"
          title="Reviewing"
          style={{ color: theme.fgSubtle, 'flex-shrink': '0', width: '10px', height: '10px' }}
        />
      </Show>
    </>
  );
}

export function ProjectTaskGroupToggle(props: {
  project: Project;
  taskCount: number;
  collapsed: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      class="projects-toggle"
      onClick={() => props.onToggle()}
      aria-expanded={!props.collapsed}
      aria-controls={`sidebar-project-tasks-${props.project.id}`}
      title={
        props.collapsed
          ? `Expand ${props.project.name} tasks`
          : `Collapse ${props.project.name} tasks`
      }
      style={{
        width: '100%',
        background: 'transparent',
        border: 'none',
        color: theme.fgMuted,
        cursor: 'pointer',
        'font-size': sf(12),
        'font-weight': '600',
        'font-family': 'inherit',
        'margin-top': '8px',
        'margin-bottom': '4px',
        padding: '2px 2px',
        display: 'flex',
        'align-items': 'center',
        gap: '5px',
      }}
    >
      <ChevronDownAltIcon
        size={12}
        style={{
          'flex-shrink': '0',
          transform: props.collapsed ? 'rotate(-90deg)' : 'none',
          transition: 'transform var(--motion-fast) var(--ease-out)',
        }}
      />
      <ProjectSwatch color={props.project.color} icon={props.project.icon} size={6} />
      <span
        style={{
          overflow: 'hidden',
          'text-overflow': 'ellipsis',
          'white-space': 'nowrap',
          'min-width': '0',
        }}
      >
        {props.project.name}
      </span>
      <span style={{ 'flex-shrink': '0', color: theme.fgSubtle, 'font-weight': '400' }}>
        ({props.taskCount})
      </span>
    </button>
  );
}

function taskAttentionStyles(
  taskId: string,
  offscreenAttention: ReturnType<typeof createOffscreenAttentionState>,
): Pick<JSX.CSSProperties, 'background' | 'border' | 'color' | 'font-weight'> {
  const activeOrAttention = store.activeTaskId === taskId || offscreenAttention.hasAttention();
  return {
    background: offscreenAttention.hasAttention()
      ? `color-mix(in srgb, ${offscreenAttention.color()} 10%, transparent)`
      : 'transparent',
    color: activeOrAttention ? theme.fg : theme.fgMuted,
    'font-weight': activeOrAttention ? '500' : '400',
    border:
      store.sidebarFocused && store.sidebarFocusedTaskId === taskId
        ? `1.5px solid var(--border-focus)`
        : offscreenAttention.hasAttention()
          ? `1.5px solid var(--tint-border, color-mix(in srgb, ${offscreenAttention.color()} 38%, transparent))`
          : '1.5px solid transparent',
  };
}

/** Nothing on this row is the user's move: an agent is working, only a shell is
 *  printing, or the task sits idle. Quieting these lets rows that need a
 *  decision (questions, errors, failed CI, reviews, ready to land, unread
 *  output) stand out in a long list without reordering anything. */
function isTaskQuiet(taskId: string): boolean {
  const task = store.tasks[taskId];
  if (!task || task.signalDoneReceived || task.landingState === 'landed_pending_review') {
    return false;
  }
  const attention = getTaskAttentionState(taskId);
  if (attention !== 'active' && attention !== 'shell_busy' && attention !== 'idle') return false;
  // Failed CI and tray entries (failed landings, launches, deliveries) leave the
  // attention state at idle, yet the glyph or the tray already flags them.
  // A check failing mid-run already turns the glyph red, so it counts too.
  const ci = getCiGlyphState(taskLeadWatchId(taskId));
  if (ci && (ci.state === 'failed' || ci.failing > 0)) return false;
  if (hasTrayEntry(taskId) || isTaskUnread(taskId)) return false;
  return true;
}

export function TaskRowShell(props: {
  taskId: string;
  class: string;
  taskIndex?: number;
  tabIndex?: number;
  title?: string;
  onClick: () => void;
  onKeyDown?: (event: KeyboardEvent) => void;
  paddingLeft?: string;
  fontSize: string;
  cursor: string;
  opacity: string;
  style?: JSX.CSSProperties;
  children: JSX.Element;
}) {
  const className = () =>
    prefersMotion()
      ? props.class
      : props.class
          .split(/\s+/)
          .filter((className) => className !== 'task-item-appearing')
          .join(' ');
  // Finish needs the task's panel, so it opens the task the way a click on this row does.
  const menu = createTaskContextMenu({
    task: () => store.tasks[props.taskId],
    open: () => props.onClick(),
  });

  return (
    <div
      id={taskRowId(props.taskId)}
      class={className()}
      role="button"
      tabIndex={props.tabIndex}
      aria-current={store.activeTaskId === props.taskId ? 'true' : undefined}
      data-attention={getTaskAttentionState(props.taskId)}
      data-quiet={isTaskQuiet(props.taskId) ? 'true' : undefined}
      data-kbd-focused={
        store.sidebarFocused && store.sidebarFocusedTaskId === props.taskId ? 'true' : undefined
      }
      data-task-index={props.taskIndex}
      title={props.title}
      onClick={() => props.onClick()}
      onKeyDown={(event) => props.onKeyDown?.(event)}
      onContextMenu={(event) => menu.onContextMenu(event)}
      style={{
        padding: '2px 10px',
        'padding-left': props.paddingLeft ?? '10px',
        'border-radius': 'var(--radius-sm)',
        'font-size': props.fontSize,
        cursor: props.cursor,
        'white-space': 'nowrap',
        overflow: 'hidden',
        'text-overflow': 'ellipsis',
        opacity: props.opacity,
        display: 'flex',
        'flex-direction': 'column',
        // The list is a scrolling flex column; without this, rows whose name
        // wraps to two lines get shrunk and the second line is clipped.
        'flex-shrink': '0',
        gap: '1px',
        ...props.style,
      }}
    >
      {props.children}
      <Show when={store.tasks[props.taskId]}>
        <menu.Menu />
      </Show>
    </div>
  );
}

export function Sidebar() {
  const [confirmRemove, setConfirmRemove] = createSignal<string | null>(null);
  const [editingProject, setEditingProject] = createSignal<Project | null>(null);
  const [projectMenu, setProjectMenu] = createSignal<{
    project: Project;
    at: { x: number; y: number };
  } | null>(null);
  const [showConnectPhone, setShowConnectPhone] = createSignal(false);
  const [importProject, setImportProject] = createSignal<Project | null>(null);
  const [initialImportCandidates, setInitialImportCandidates] = createSignal<
    ImportableWorktree[] | null
  >(null);
  const [dragFromIndex, setDragFromIndex] = createSignal<number | null>(null);
  const [dragFromTaskId, setDragFromTaskId] = createSignal<string | null>(null);
  const [dropTargetIndex, setDropTargetIndex] = createSignal<number | null>(null);
  const [resizing, setResizing] = createSignal(false);
  const [nowMs, setNowMs] = createSignal(Date.now());
  let taskListRef: HTMLDivElement | undefined;
  createProjectFilterTransition(taskProjectFilter, () => taskListRef);

  const sidebarWidth = () => getPanelUserSize(SIDEBAR_SIZE_KEY) ?? SIDEBAR_DEFAULT_WIDTH;

  // Maps each visible draggable task ID to its visual position (0-based, excluding coordinated children).
  // This keeps drag signals, drop indicators, and data-task-index in the same coordinate space.
  const taskIndexById = createMemo(() => {
    const map = new Map<string, number>();
    let visIdx = 0;
    for (const taskId of computeSidebarDraggableTaskOrder()) {
      map.set(taskId, visIdx++);
    }
    return map;
  });

  // Number of visible draggable items (used for the end-of-list drop indicator).
  const draggableTaskCount = createMemo(() => taskIndexById().size);

  const groupedTasks = createMemo(() => computeGroupedTasks());
  const sidebarTaskCount = createMemo(
    () => store.taskOrder.length + store.collapsedTaskOrder.length,
  );
  const projectListMaxHeight = () =>
    codeProjects().length >= DENSE_SIDEBAR_LIST_THRESHOLD &&
    sidebarTaskCount() >= DENSE_SIDEBAR_LIST_THRESHOLD
      ? PROJECTS_LIST_DENSE_MAX_HEIGHT
      : PROJECTS_LIST_DEFAULT_MAX_HEIGHT;

  function handleResizeMouseDown(e: MouseEvent) {
    e.preventDefault();
    setResizing(true);
    const startX = e.clientX;
    const startWidth = sidebarWidth();

    function onMove(ev: MouseEvent) {
      const newWidth = Math.max(
        SIDEBAR_MIN_WIDTH,
        Math.min(SIDEBAR_MAX_WIDTH, startWidth + ev.clientX - startX),
      );
      setPanelUserSize(SIDEBAR_SIZE_KEY, newWidth);
    }

    function onUp() {
      setResizing(false);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    }

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  onMount(() => {
    const freshnessTimer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    onCleanup(() => clearInterval(freshnessTimer));

    const el = taskListRef;
    if (el) {
      const handler = (e: MouseEvent) => {
        const target = (e.target as HTMLElement).closest<HTMLElement>('[data-task-index]');
        if (!target) return;
        const visibleIndex = Number(target.dataset.taskIndex);
        // data-task-index is now the visible draggable index; look up the task ID from the visible order
        const draggableOrder = computeSidebarDraggableTaskOrder();
        const taskId = draggableOrder[visibleIndex];
        if (taskId === undefined || taskId === null) return;
        handleTaskMouseDown(e, taskId, visibleIndex);
      };
      el.addEventListener('mousedown', handler);
      onCleanup(() => el.removeEventListener('mousedown', handler));
    }

    registerFocusFn('sidebar', () => taskListRef?.focus());
    document.addEventListener('focusin', followKeyboard);
    onCleanup(() => {
      unregisterFocusFn('sidebar');
      document.removeEventListener('focusin', followKeyboard);
      leaveSidebar(sidebarRef);
    });
  });

  createEffect(() => {
    if (store.sidebarFocused) {
      taskListRef?.focus();
    }
  });

  /** Element id of the row with the ring. The DOM focus itself stays on the list. */
  const focusedRowId = () => {
    if (!store.sidebarFocused) return undefined;
    if (store.sidebarFocusedProjectId) return projectRowId(store.sidebarFocusedProjectId);
    return store.sidebarFocusedTaskId ? taskRowId(store.sidebarFocusedTaskId) : undefined;
  };

  let lastTypedAt = -Infinity;

  /** A click leaves the keyboard on the list, so text meant for the task can end up here.
   *  A space in it must not open the task: the rest would answer what the agent asks. */
  function isTypedText(e: KeyboardEvent): boolean {
    if (e.key.length !== 1) return false;
    const typed = e.key !== ' ' || e.timeStamp - lastTypedAt < TYPING_PAUSE_MS;
    if (typed) lastTypedAt = e.timeStamp;
    return typed;
  }

  /** Keeps the ring where the keyboard is, however it got there: the pane shortcuts
   *  mark a row in the store, while Tab and clicks only move the DOM focus. */
  function followKeyboard(e: FocusEvent): void {
    const target = e.target;
    if (!(target instanceof Element)) return;
    // focus() also runs inside effects, which must not depend on what is read here.
    untrack(() => {
      if (target === taskListRef) {
        // A press on the list's empty space gives it focus too, but marks no row.
        if (!focusedRowId() && target.matches(':focus-visible')) focusSidebar();
        return;
      }
      // A menu or dialog hands the keyboard back when it closes.
      if (!store.sidebarFocused || target.closest('[role="menu"], [role="dialog"]')) return;
      if (sidebarRef.contains(target)) clearSidebarRow();
      else unfocusSidebar();
    });
  }

  // Scroll the active task into view when it changes
  createEffect(() => {
    const activeId = store.activeTaskId;
    if (!activeId || !taskListRef) return;
    const idx = taskIndexById().get(activeId);
    if (idx === undefined) return;
    const el = taskListRef.querySelector<HTMLElement>(
      `[data-task-index="${CSS.escape(String(idx))}"]`,
    );
    el?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  });

  createEffect(() => {
    const focusedId = store.sidebarFocusedTaskId;
    // Read so that a row which moves is followed.
    taskIndexById();
    if (!focusedId) return;
    document
      .getElementById(taskRowId(focusedId))
      ?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  });

  createEffect(() => {
    const projectId = store.sidebarFocusedProjectId;
    if (!projectId) return;
    requestAnimationFrame(() => {
      document
        .getElementById(projectRowId(projectId))
        ?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    });
  });

  /** A project navigates to its page; one whose folder is missing offers its menu. */
  function openProjectRow(project: Project, event?: MouseEvent): void {
    if (isProjectMissing(project.id)) openProjectMenu(project, event);
    else openLibrary(project.id, 'threads');
  }

  /** Opens at the pointer, or below the row when the keyboard opened it. */
  function openProjectMenu(project: Project, event?: MouseEvent): void {
    const row = document.getElementById(projectRowId(project.id));
    setProjectMenu({ project, at: menuPointFor(event, row) });
  }

  async function addCodeProject() {
    const projectId = await pickAndAddProject();
    if (projectId) await offerExistingWorktrees(projectId);
  }

  async function offerExistingWorktrees(projectId: string) {
    const project = store.projects.find((entry) => entry.id === projectId) ?? null;
    if (!project) return;
    if (project.isGitRepo === false) return;

    try {
      const candidates = await invoke<ImportableWorktree[]>(IPC.ListImportableWorktrees, {
        projectRoot: project.path,
      });
      if (candidates.length > 0) {
        setInitialImportCandidates(candidates);
        setImportProject(project);
      }
    } catch (err) {
      console.error('Failed to scan importable worktrees:', err);
      showNotification(`Couldn't scan existing worktrees: ${errMessage(err)}`, { tone: 'error' });
    }
  }

  function computeDropIndex(clientY: number, fromIdx: number): number {
    if (!taskListRef) return fromIdx;
    const items = taskListRef.querySelectorAll<HTMLElement>('[data-task-index]');
    for (let i = 0; i < items.length; i++) {
      const rect = items[i].getBoundingClientRect();
      const midY = rect.top + rect.height / 2;
      if (clientY < midY) return i;
    }
    return items.length;
  }

  function handleTaskMouseDown(e: MouseEvent, taskId: string, visibleIndex: number) {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    let dragging = false;

    function onMove(ev: MouseEvent) {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!dragging && Math.abs(dx) + Math.abs(dy) < DRAG_THRESHOLD) return;

      if (!dragging) {
        dragging = true;
        setDragFromIndex(visibleIndex);
        setDragFromTaskId(taskId);
        document.body.classList.add('dragging-task');
      }

      setDropTargetIndex(computeDropIndex(ev.clientY, visibleIndex));
    }

    function onUp() {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);

      if (dragging) {
        document.body.classList.remove('dragging-task');
        const from = dragFromIndex();
        const to = dropTargetIndex();
        const fromTaskId = dragFromTaskId();
        setDragFromIndex(null);
        setDragFromTaskId(null);
        setDropTargetIndex(null);

        if (from !== null && to !== null && from !== to && fromTaskId !== null) {
          const adjustedTo = to > from ? to - 1 : to;
          reorderTaskVisually(fromTaskId, adjustedTo);
        }
      } else {
        setActiveTask(taskId);
        focusSidebar();
      }
    }

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  function globalIndex(taskId: string): number {
    return taskIndexById().get(taskId) ?? -1;
  }

  let sidebarRef!: HTMLDivElement;

  return (
    <div
      ref={sidebarRef}
      class="sidebar-shell"
      style={{
        width: `${sidebarWidth()}px`,
        'min-width': `${SIDEBAR_MIN_WIDTH}px`,
        'max-width': `${SIDEBAR_MAX_WIDTH}px`,
        display: 'flex',
        'flex-shrink': '0',
        'user-select': resizing() ? 'none' : undefined,
      }}
    >
      <div
        class="sidebar-panel"
        style={{
          flex: '1',
          'min-width': '0',
          display: 'flex',
          'flex-direction': 'column',
          padding: '16px',
          gap: '16px',
          'user-select': 'none',
        }}
      >
        {/* Projects section */}
        <div
          style={{
            display: 'flex',
            'flex-direction': 'column',
            gap: '6px',
            flex: '0 1 auto',
            // Gives way first in a low window, but not below its first two rows.
            'min-height': 'calc-size(min-content, min(size, 80px))',
          }}
        >
          <div
            class="sidebar-projects-header"
            style={{
              display: 'flex',
              'align-items': 'center',
              'justify-content': 'space-between',
              padding: '0 2px',
            }}
          >
            <button
              type="button"
              class="projects-toggle"
              onClick={() => setProjectsCollapsed(!store.projectsCollapsed)}
              aria-expanded={!store.projectsCollapsed}
              aria-controls="sidebar-projects-list"
              title={store.projectsCollapsed ? 'Expand projects' : 'Collapse projects'}
              style={{
                display: 'flex',
                'align-items': 'center',
                gap: '4px',
                flex: '1',
                'min-width': '0',
                background: 'transparent',
                border: 'none',
                padding: '2px 4px',
                margin: '0',
                cursor: 'pointer',
                color: theme.fgMuted,
              }}
            >
              <ChevronDownAltIcon
                size={16}
                style={{
                  'flex-shrink': '0',
                  transform: store.projectsCollapsed ? 'rotate(-90deg)' : 'none',
                  transition: 'transform var(--motion-fast) var(--ease-out)',
                }}
              />
              <span
                style={{
                  'font-size': sf(12),
                  'text-transform': 'var(--label-case, uppercase)',
                  'letter-spacing': 'var(--label-tracking, 0.05em)',
                }}
              >
                Projects
              </span>
            </button>
            <IconButton
              icon={<PlusLargeIcon />}
              onClick={() => void addCodeProject()}
              title="Add project"
              size="sm"
            />
          </div>

          {/* Scrollable project list — outer grid-rows wrapper animates the
              collapse smoothly without needing a measured height. */}
          <div
            class="projects-collapser"
            classList={{ 'is-collapsed': store.projectsCollapsed }}
            aria-hidden={store.projectsCollapsed}
          >
            <div class="projects-clip">
              <div
                id="sidebar-projects-list"
                style={{
                  display: 'flex',
                  'flex-direction': 'column',
                  gap: '2px',
                  'min-height': '0',
                  'max-height': projectListMaxHeight(),
                  'overflow-y': 'auto',
                }}
              >
                <For each={sidebarProjects()}>
                  {(project) => (
                    <div
                      class="project-row-item"
                      onContextMenu={(e) => {
                        e.preventDefault();
                        openProjectMenu(project, e);
                      }}
                    >
                      <div
                        role="button"
                        tabIndex={0}
                        id={projectRowId(project.id)}
                        class="project-row"
                        aria-haspopup={isProjectMissing(project.id) ? 'menu' : undefined}
                        onClick={(e) => openProjectRow(project, e)}
                        onKeyDown={(e) => {
                          if (e.key !== 'Enter' && e.key !== ' ') return;
                          e.preventDefault();
                          openProjectRow(project);
                        }}
                        title={
                          isProjectMissing(project.id)
                            ? `Folder not found: ${abbreviateHomePath(project.path)}`
                            : abbreviateHomePath(project.path)
                        }
                        style={{
                          display: 'flex',
                          'align-items': 'center',
                          gap: '8px',
                          padding: '3px 4px',
                          'border-radius': 'var(--radius-sm)',
                          'font-size': sf(12),
                          cursor: 'pointer',
                          border:
                            store.sidebarFocused && store.sidebarFocusedProjectId === project.id
                              ? `1.5px solid var(--border-focus)`
                              : '1.5px solid transparent',
                        }}
                      >
                        <ProjectSwatch color={project.color} icon={project.icon} size={8} />
                        <span
                          style={{
                            flex: '1',
                            'min-width': '0',
                            color: theme.fg,
                            'font-weight': '500',
                            'white-space': 'nowrap',
                            overflow: 'hidden',
                            'text-overflow': 'ellipsis',
                          }}
                        >
                          {project.name}
                        </span>
                        <Show when={isProjectMissing(project.id)}>
                          <span
                            style={{
                              color: theme.warning,
                              'font-size': sf(11),
                              'flex-shrink': '0',
                            }}
                          >
                            Folder not found
                          </span>
                        </Show>
                        {/* Last, so it gives way to the menu button lying over the row's end. */}
                        <Show when={project.favorite}>
                          <span
                            role="img"
                            aria-label="Favorite"
                            style={{
                              display: 'inline-flex',
                              color: theme.fgSubtle,
                              'flex-shrink': '0',
                            }}
                          >
                            <StarIcon size={12} />
                          </span>
                        </Show>
                      </div>
                      {/* Beside the row, not inside it: a button cannot hold another one. */}
                      <IconButton
                        icon={<KebabIcon size={14} />}
                        onClick={(e) => openProjectMenu(project, e)}
                        title={`${project.name} · Project actions`}
                        size="sm"
                        menuOpen={projectMenu()?.project.id === project.id}
                      />
                    </div>
                  )}
                </For>

                <Show when={codeProjects().length === 0}>
                  <span style={{ 'font-size': sf(11), color: theme.fgSubtle, padding: '0 2px' }}>
                    No projects yet.
                  </span>
                </Show>
              </div>
            </div>
          </div>
        </div>

        <div
          class="sidebar-divider"
          style={{ height: '1px', 'flex-shrink': '0', background: theme.border }}
        />

        {/* New task / Add project button */}
        <Show
          when={codeProjects().length > 0}
          fallback={
            <button
              class="icon-btn sidebar-create-btn"
              onClick={() => void addCodeProject()}
              style={{
                background: 'transparent',
                border: `1px solid ${theme.border}`,
                'border-radius': 'var(--radius-md)',
                padding: '8px 14px',
                color: theme.fgMuted,
                cursor: 'pointer',
                'font-size': sf(13),
                'font-weight': '500',
                display: 'flex',
                'align-items': 'center',
                'justify-content': 'center',
                gap: '6px',
                width: '100%',
              }}
            >
              <FolderIcon size={14} />
              Add project
            </button>
          }
        >
          <button
            class="icon-btn sidebar-create-btn"
            onClick={() => withViewTransitionOffBoard(() => toggleNewTaskPanel(true))}
            style={{
              background: 'transparent',
              border: `1px solid ${theme.border}`,
              'border-radius': 'var(--radius-md)',
              padding: '8px 14px',
              color: theme.fgMuted,
              cursor: 'pointer',
              'font-size': sf(13),
              'font-weight': '500',
              display: 'flex',
              'align-items': 'center',
              'justify-content': 'center',
              gap: '6px',
              width: '100%',
            }}
          >
            <PlusLargeIcon size={14} />
            New task
          </button>
        </Show>

        <TaskProjectFilter />

        {/* Tasks waiting on an answer — pinned here so they never scroll away */}
        <AttentionTray nowMs={nowMs()} />

        {/* Tasks grouped by project */}
        <div
          ref={taskListRef}
          role="group"
          aria-label="Tasks"
          aria-activedescendant={focusedRowId()}
          // Without a row there is nothing to put the ring on.
          tabIndex={computeSidebarTaskOrder().length > 0 ? 0 : -1}
          onFocusOut={(e) => {
            // Solid also calls this for a dialog that a row opened.
            if (e.target !== e.currentTarget || e.relatedTarget) return;
            // A press beside every control, or a question about the row, which keeps its ring:
            // the dialog is only opening now. A window losing focus keeps its active element.
            queueMicrotask(() => {
              if (document.activeElement === document.body && !topDialog()) clearSidebarRow();
            });
          }}
          onContextMenu={(e) => {
            // The menu key asks the list, which has the keyboard; the row with the ring answers.
            // A press beside the rows comes here too, but with a mouse button.
            if (e.target !== e.currentTarget || e.button >= 0) return;
            const row = document.getElementById(focusedRowId() ?? '');
            if (!row) return;
            e.preventDefault();
            const { left: clientX, bottom: clientY } = row.getBoundingClientRect();
            const init = { bubbles: true, cancelable: true, clientX, clientY };
            row.dispatchEvent(new MouseEvent('contextmenu', init));
          }}
          onKeyDown={(e) => {
            // Buttons in the list keep their keys, the pane shortcuts add a modifier.
            if (e.target !== e.currentTarget) return;
            if (e.altKey || e.ctrlKey || e.metaKey) return;
            if (isTypedText(e) || e.shiftKey) return;
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault();
              if (store.sidebarFocused) navigateRow(e.key === 'ArrowUp' ? 'up' : 'down');
              else focusSidebar();
            } else if (store.sidebarFocused && (e.key === 'Enter' || e.key === ' ')) {
              e.preventDefault();
              const focusedProjectId = store.sidebarFocusedProjectId;
              if (focusedProjectId) {
                const project = store.projects.find((p) => p.id === focusedProjectId);
                if (project) openProjectRow(project);
                return;
              }
              const taskId = store.sidebarFocusedTaskId;
              if (taskId) {
                if (store.tasks[taskId]?.collapsed) {
                  uncollapseTask(taskId);
                } else {
                  setActiveTask(taskId);
                  unfocusSidebar();
                  setTaskFocusedPanel(taskId, getTaskFocusedPanel(taskId));
                }
              }
            }
          }}
          style={{
            display: 'flex',
            'flex-direction': 'column',
            gap: '3px',
            flex: '1',
            'min-height': TASKS_LIST_MIN_HEIGHT,
            overflow: 'auto',
            outline: 'none',
          }}
        >
          <For each={store.projects}>
            {(project) => {
              const group = () => groupedTasks().grouped[project.id];
              const activeTasks = () => group()?.active ?? [];
              const collapsedTasks = () => group()?.collapsed ?? [];
              const totalCount = () => activeTasks().length + collapsedTasks().length;
              return (
                <Show when={totalCount() > 0}>
                  <ProjectTaskGroupToggle
                    project={project}
                    taskCount={totalCount()}
                    collapsed={project.tasksCollapsed === true}
                    onToggle={() =>
                      setProjectTasksCollapsed(project.id, project.tasksCollapsed !== true)
                    }
                  />
                  <div
                    id={`sidebar-project-tasks-${project.id}`}
                    aria-hidden={project.tasksCollapsed === true}
                    style={{
                      display: project.tasksCollapsed ? 'none' : 'flex',
                      'flex-direction': 'column',
                      gap: '3px',
                    }}
                  >
                    <Show when={!project.tasksCollapsed}>
                      <For each={activeTasks()}>
                        {(taskId) => (
                          <TaskEntry
                            taskId={taskId}
                            globalIndex={globalIndex}
                            dragFromIndex={dragFromIndex}
                            dropTargetIndex={dropTargetIndex}
                          />
                        )}
                      </For>
                      <For each={collapsedTasks()}>
                        {(taskId) => <CollapsedTaskEntry taskId={taskId} />}
                      </For>
                    </Show>
                  </div>
                </Show>
              );
            }}
          </For>

          {/* Orphaned tasks (no matching project) */}
          <Show
            when={
              groupedTasks().orphanedActive.length + groupedTasks().orphanedCollapsed.length > 0
            }
          >
            <span
              style={{
                'font-size': sf(12),
                'font-weight': '600',
                color: theme.fgMuted,
                'margin-top': '8px',
                'margin-bottom': '4px',
                padding: '2px 2px',
              }}
            >
              Other (
              {groupedTasks().orphanedActive.length + groupedTasks().orphanedCollapsed.length})
            </span>
            <For each={groupedTasks().orphanedActive}>
              {(taskId) => (
                <TaskEntry
                  taskId={taskId}
                  globalIndex={globalIndex}
                  dragFromIndex={dragFromIndex}
                  dropTargetIndex={dropTargetIndex}
                />
              )}
            </For>
            <For each={groupedTasks().orphanedCollapsed}>
              {(taskId) => <CollapsedTaskEntry taskId={taskId} />}
            </For>
          </Show>

          <Show when={dropTargetIndex() === draggableTaskCount()}>
            <div class="drop-indicator" />
          </Show>
        </div>

        <SidebarDocuments />

        <SidebarFooter onConnectPhone={() => setShowConnectPhone(true)} />

        <ConnectPhoneModal open={showConnectPhone()} onClose={() => setShowConnectPhone(false)} />

        <Show when={projectMenu()}>
          {(menu) => (
            <ProjectMenu
              project={menu().project}
              at={menu().at}
              dialogs={{ editSettings: setEditingProject, remove: setConfirmRemove }}
              onClose={() => setProjectMenu(null)}
            />
          )}
        </Show>
        <EditProjectDialog project={editingProject()} onClose={() => setEditingProject(null)} />
        <ImportWorktreesDialog
          open={importProject() !== null}
          project={importProject()}
          initialCandidates={initialImportCandidates()}
          onClose={() => {
            setImportProject(null);
            setInitialImportCandidates(null);
          }}
        />

        {/* Confirm remove project dialog */}
        <RemoveProjectConfirm projectId={confirmRemove()} onDone={() => setConfirmRemove(null)} />
      </div>
      {/* Resize handle */}
      <div
        class={`resize-handle resize-handle-h${resizing() ? ' dragging' : ''}`}
        onMouseDown={handleResizeMouseDown}
      />
    </div>
  );
}

// Coordinator children always render inline under their coordinator regardless of
// their position in taskOrder (they're filtered out of computeGroupedTasks).
// So moving the coordinator itself is sufficient — children follow visually.

// --- Task entry: renders a task row OR a coordinator folder with nested children ---

interface TaskEntryProps {
  taskId: string;
  globalIndex: (taskId: string) => number;
  dragFromIndex: () => number | null;
  dropTargetIndex: () => number | null;
}

function TaskEntry(props: TaskEntryProps) {
  const task = () => store.tasks[props.taskId];
  const isCoordinator = () => Boolean(task()?.coordinatorMode || task()?.delegationParent);

  return (
    <Show when={task()}>
      <Show
        when={isCoordinator()}
        fallback={
          <TaskRow
            taskId={props.taskId}
            globalIndex={props.globalIndex}
            dragFromIndex={props.dragFromIndex}
            dropTargetIndex={props.dropTargetIndex}
            indented={false}
          />
        }
      >
        <CoordinatorFolder
          taskId={props.taskId}
          globalIndex={props.globalIndex}
          dragFromIndex={props.dragFromIndex}
          dropTargetIndex={props.dropTargetIndex}
        />
      </Show>
    </Show>
  );
}

// --- Coordinator folder: coordinator row + indented children ---

function CoordinatorFolder(props: TaskEntryProps) {
  const task = () => store.tasks[props.taskId];
  const children = createMemo(() => getCoordinatorChildren(props.taskId));
  // Archived children are counted by their own folded group row.
  const childCount = () => children().active.length;
  const idx = () => props.globalIndex(props.taskId);
  const offscreenAttention = createOffscreenAttentionState(() => props.taskId);

  return (
    <Show when={task()}>
      {(t) => (
        <>
          <Show when={props.dropTargetIndex() === idx()}>
            <div class="drop-indicator" />
          </Show>
          {/* Coordinator row */}
          <TaskRowShell
            taskId={props.taskId}
            class={`task-item task-item-coordinator${t().closingStatus === 'removing' ? ' task-item-removing' : ' task-item-appearing'}`}
            taskIndex={idx()}
            title={`${t().name} — ${getDotTooltip(
              getTaskDotStatus(props.taskId),
              getTaskAttentionState(props.taskId),
              props.taskId,
            )}`}
            onClick={() => {
              setActiveTask(props.taskId);
              focusSidebar();
            }}
            fontSize={sf(13)}
            cursor={props.dragFromIndex() !== null ? 'grabbing' : 'pointer'}
            opacity={props.dragFromIndex() === idx() ? '0.4' : '1'}
            style={taskAttentionStyles(props.taskId, offscreenAttention)}
          >
            <div class="task-item-head">
              <CoordinatorIcon />
              <StatusDot
                status={getTaskDotStatus(props.taskId)}
                taskId={props.taskId}
                size="sm"
                attention={getTaskAttentionState(props.taskId)}
              />
              <TaskName
                name={t().name}
                unread={isTaskUnread(props.taskId)}
                backgrounded={isTaskBackgrounded(props.taskId)}
                reviewing={t().reviewStatus?.state === 'running'}
              />
              <Show when={childCount() > 0}>
                <span
                  style={{
                    'font-size': sf(11),
                    color: theme.fgSubtle,
                    'flex-shrink': '0',
                  }}
                >
                  {childCount()}
                </span>
              </Show>
            </div>
          </TaskRowShell>

          {/* Indented active children */}
          <For each={children().active}>
            {(childId) => (
              <TaskRow
                taskId={childId}
                globalIndex={props.globalIndex}
                dragFromIndex={props.dragFromIndex}
                dropTargetIndex={props.dropTargetIndex}
                indented
              />
            )}
          </For>

          {/* Collapsed children are the ones the coordinator archived. */}
          <ArchivedChildrenGroup coordinatorId={props.taskId} count={children().collapsed.length}>
            <For each={children().collapsed}>
              {(childId) => <CollapsedTaskEntry taskId={childId} indented />}
            </For>
          </ArchivedChildrenGroup>
        </>
      )}
    </Show>
  );
}

// --- Collapsed task entry: also handles coordinator folders in collapsed state ---

function CollapsedTaskEntry(props: { taskId: string; indented?: boolean; coordinatorId?: string }) {
  const task = () => store.tasks[props.taskId];
  // Only top-level coordinators render children — indented entries never recurse
  const isCoordinator = () =>
    !props.indented && Boolean(task()?.coordinatorMode || task()?.delegationParent);
  const children = createMemo(() =>
    isCoordinator() ? getCoordinatorChildren(props.taskId) : { active: [], collapsed: [] },
  );
  // Archived children are counted by their own folded group row.
  const childCount = () => children().active.length;

  return (
    <Show when={task()}>
      {(t) => (
        <>
          <TaskRowShell
            taskId={props.taskId}
            class={`task-item task-item-minimized${isCoordinator() ? ' task-item-coordinator' : ''} task-item-appearing`}
            tabIndex={0}
            onClick={() => {
              if (props.coordinatorId) {
                uncollapseTask(props.coordinatorId);
                setActiveTask(props.taskId);
              } else {
                uncollapseTask(props.taskId);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                if (props.coordinatorId) {
                  uncollapseTask(props.coordinatorId);
                  setActiveTask(props.taskId);
                } else {
                  uncollapseTask(props.taskId);
                }
              }
            }}
            title={`${t().name}${t().closeSuggestion ? ` — Archived: ${t().closeSuggestion?.reason}` : ''} — Click to restore`}
            paddingLeft={props.indented ? '22px' : '10px'}
            fontSize={sf(12)}
            cursor="pointer"
            opacity="1"
            style={{
              background: 'transparent',
              color: theme.fgSubtle,
              'font-weight': '400',
              border:
                store.sidebarFocused && store.sidebarFocusedTaskId === props.taskId
                  ? `1.5px solid var(--border-focus)`
                  : '1.5px solid transparent',
            }}
          >
            <div class="task-item-head">
              <Show when={isCoordinator()}>
                <CoordinatorIcon />
              </Show>
              <StatusDot
                status={getTaskDotStatus(props.taskId)}
                taskId={props.taskId}
                size="sm"
                attention={getTaskAttentionState(props.taskId)}
              />
              <TaskName name={t().name} reviewing={t().reviewStatus?.state === 'running'} />
              <Show when={t().gitIsolation === 'direct'}>
                <DirectBranchBadge branchName={t().branchName} />
              </Show>
              <Show when={isCoordinator() && childCount() > 0}>
                <span
                  style={{
                    'font-size': sf(11),
                    color: theme.fgSubtle,
                    'flex-shrink': '0',
                  }}
                >
                  {childCount()}
                </span>
              </Show>
            </div>
          </TaskRowShell>

          {/* If collapsed coordinator, still show children nested */}
          <Show when={isCoordinator()}>
            <For each={children().active}>
              {(childId) => (
                <CollapsedTaskEntry taskId={childId} indented coordinatorId={props.taskId} />
              )}
            </For>
            <ArchivedChildrenGroup coordinatorId={props.taskId} count={children().collapsed.length}>
              <For each={children().collapsed}>
                {(childId) => (
                  <CollapsedTaskEntry taskId={childId} indented coordinatorId={props.taskId} />
                )}
              </For>
            </ArchivedChildrenGroup>
          </Show>
        </>
      )}
    </Show>
  );
}

// --- Individual task row ---

interface TaskRowProps {
  taskId: string;
  globalIndex: (taskId: string) => number;
  dragFromIndex: () => number | null;
  dropTargetIndex: () => number | null;
  indented: boolean;
}

function TaskRow(props: TaskRowProps) {
  const task = () => store.tasks[props.taskId];
  const idx = () => props.globalIndex(props.taskId);
  const offscreenAttention = createOffscreenAttentionState(() => props.taskId);
  return (
    <Show when={task()}>
      {(t) => (
        <>
          <Show when={!props.indented && props.dropTargetIndex() === idx()}>
            <div class="drop-indicator" />
          </Show>
          <TaskRowShell
            taskId={props.taskId}
            class={`task-item${t().closingStatus === 'removing' ? ' task-item-removing' : ' task-item-appearing'}`}
            taskIndex={props.indented ? undefined : idx()}
            title={`${t().name} — ${getDotTooltip(
              getTaskDotStatus(props.taskId),
              getTaskAttentionState(props.taskId),
              props.taskId,
            )}`}
            onClick={() => {
              setActiveTask(props.taskId);
              focusSidebar();
            }}
            paddingLeft={props.indented ? '22px' : '10px'}
            fontSize={sf(12)}
            cursor={
              props.indented ? 'pointer' : props.dragFromIndex() !== null ? 'grabbing' : 'pointer'
            }
            opacity={!props.indented && props.dragFromIndex() === idx() ? '0.4' : '1'}
            style={taskAttentionStyles(props.taskId, offscreenAttention)}
          >
            <div class="task-item-head">
              <StatusDot
                status={getTaskDotStatus(props.taskId)}
                taskId={props.taskId}
                size="sm"
                attention={getTaskAttentionState(props.taskId)}
              />
              <TaskName
                name={t().name}
                unread={isTaskUnread(props.taskId)}
                backgrounded={isTaskBackgrounded(props.taskId)}
                reviewing={t().reviewStatus?.state === 'running'}
              />
              <Show when={t().gitIsolation === 'direct'}>
                <DirectBranchBadge branchName={t().branchName} />
              </Show>
              <Show when={offscreenAttention.label()}>
                {(label) => (
                  <span
                    // The words stay out of the row, which a narrow sidebar needs for the name.
                    role="img"
                    aria-label={label()}
                    title={label()}
                    style={{
                      'font-size': sf(11),
                      color: offscreenAttention.color(),
                      background: `color-mix(in srgb, ${offscreenAttention.color()} 12%, transparent)`,
                      padding: '1px 5px',
                      'border-radius': 'var(--radius-xs)',
                      'flex-shrink': '0',
                    }}
                  >
                    {offscreenAttention.arrow()}
                  </span>
                )}
              </Show>
            </div>
          </TaskRowShell>
        </>
      )}
    </Show>
  );
}
