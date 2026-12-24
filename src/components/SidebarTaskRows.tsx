// The task rows of the sidebar's tree: tasks, coordinators with their sub-tasks, and the
// snoozed, minimized and archived ones behind a fold.
import { For, Show, createMemo } from 'solid-js';
import type { JSX } from 'solid-js';
import { theme } from '../lib/theme';
import { sf } from '../lib/fontScale';
import { prefersMotion } from '../lib/reducedMotion';
import { isTaskBackgrounded } from '../store/background-tasks';
import { getCiGlyphState } from '../store/pr-checks-state';
import { projectPageOpen } from '../store/project-pages';
import { projectThreadId } from '../store/project-thread-view';
import { hasTrayEntry } from '../store/sidebar-attention';
import { getCoordinatorChildren } from '../store/sidebar-order';
import {
  focusSidebar,
  getTaskAttentionState,
  getTaskDotStatus,
  getTaskViewportVisibility,
  isTaskUnread,
  setActiveTask,
  store,
  uncollapseTask,
} from '../store/store';
import type { TaskAttentionState } from '../store/store';
import { taskLeadWatchId } from '../store/task-prs';
import { ArchivedChildrenGroup } from './ArchivedChildrenGroup';
import { BotIcon, ClockIcon } from './icons';
import { StatusDot, getDotTooltip } from './StatusDot';
import { createTaskContextMenu } from './task-context-menu';

export const taskRowId = (taskId: string) => `sidebar-task-${taskId}`;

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

/** Task name on one line, so every row is the same height. The row's tooltip starts with the
 *  full name, so the name sets none that would hide the status. Bold, not badged, when an agent
 *  finished while the task was off screen. */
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

/** Whether the task is on screen: a project page covers the workspace, except the task beside it. */
function isCurrentTask(taskId: string): boolean {
  if (store.activeTaskId !== taskId) return false;
  return !projectPageOpen() || projectThreadId() === taskId;
}

function taskAttentionStyles(
  taskId: string,
  offscreenAttention: ReturnType<typeof createOffscreenAttentionState>,
): Pick<JSX.CSSProperties, 'background' | 'border-color' | 'color' | 'font-weight'> {
  const activeOrAttention = isCurrentTask(taskId) || offscreenAttention.hasAttention();
  const color = offscreenAttention.color();
  return {
    background: offscreenAttention.hasAttention()
      ? `color-mix(in srgb, ${color} 10%, transparent)`
      : 'transparent',
    color: activeOrAttention ? theme.fg : theme.fgMuted,
    'font-weight': activeOrAttention ? '500' : '400',
    'border-color': offscreenAttention.hasAttention()
      ? `var(--tint-border, color-mix(in srgb, ${color} 38%, transparent))`
      : 'transparent',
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

/** One task's row: what it shows for the state it is in, and its right-click menu. */
export function TaskRowShell(props: {
  taskId: string;
  class: string;
  taskIndex?: number;
  tabIndex?: number;
  title?: string;
  /** Beneath its coordinator. */
  indented?: boolean;
  onClick: () => void;
  onKeyDown?: (event: KeyboardEvent) => void;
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
      class={`${className()} sidebar-task${props.indented ? ' indented' : ''}`}
      role="button"
      tabIndex={props.tabIndex}
      aria-current={isCurrentTask(props.taskId) ? 'true' : undefined}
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
      style={props.style}
    >
      {props.children}
      <Show when={store.tasks[props.taskId]}>
        <menu.Menu />
      </Show>
    </div>
  );
}

/** The drag in progress, as the rows show it. */
export interface TaskDrag {
  /** A task's place among the rows that can be dragged. */
  indexOf: (taskId: string) => number;
  /** How many rows can be dragged. */
  count: () => number;
  from: () => number | null;
  target: () => number | null;
}

const isCoordinatorTask = (taskId: string) =>
  Boolean(store.tasks[taskId]?.coordinatorMode || store.tasks[taskId]?.delegationParent);

const subTasksOf = (taskId: string) =>
  isCoordinatorTask(taskId) ? getCoordinatorChildren(taskId) : { active: [], collapsed: [] };

/**
 * A task at hand or snoozed, with a coordinator's sub-tasks below it. They always follow their
 * coordinator, so only top-level rows drag: moving the coordinator moves them along.
 */
export function TaskEntry(props: { taskId: string; drag?: TaskDrag }) {
  const index = () => props.drag?.indexOf(props.taskId);
  const subTasks = createMemo(() => subTasksOf(props.taskId));
  const dropsAfter = () =>
    props.drag !== undefined &&
    index() === props.drag.count() - 1 &&
    props.drag.target() === props.drag.count();
  return (
    <Show when={store.tasks[props.taskId]}>
      <Show when={props.drag && props.drag.target() === index()}>
        <div class="drop-indicator" />
      </Show>
      <TaskRow taskId={props.taskId} drag={props.drag} />
      <For each={subTasks().active}>{(childId) => <TaskRow taskId={childId} indented />}</For>
      {/* Collapsed sub-tasks are the ones the coordinator archived. */}
      <ArchivedChildrenGroup coordinatorId={props.taskId} count={subTasks().collapsed.length}>
        <For each={subTasks().collapsed}>
          {(childId) => <MinimizedTaskRow taskId={childId} indented />}
        </For>
      </ArchivedChildrenGroup>
      <Show when={dropsAfter()}>
        <div class="drop-indicator" />
      </Show>
    </Show>
  );
}

/** A minimized task; a coordinator still shows its sub-tasks, which come back with it. */
export function MinimizedTaskEntry(props: { taskId: string }) {
  const subTasks = createMemo(() => subTasksOf(props.taskId));
  const row = (childId: string) => (
    <MinimizedTaskRow taskId={childId} indented coordinatorId={props.taskId} />
  );
  return (
    <Show when={store.tasks[props.taskId]}>
      <MinimizedTaskRow taskId={props.taskId} />
      <For each={subTasks().active}>{row}</For>
      <ArchivedChildrenGroup coordinatorId={props.taskId} count={subTasks().collapsed.length}>
        <For each={subTasks().collapsed}>{row}</For>
      </ArchivedChildrenGroup>
    </Show>
  );
}

/** Behind a coordinator's name: that it is one, and how many sub-tasks it has at hand. */
function CoordinatorMark(props: { taskId: string }) {
  // Archived sub-tasks are counted by their own folded row.
  const count = () => subTasksOf(props.taskId).active.length;
  return (
    <Show when={isCoordinatorTask(props.taskId)}>
      <span class="sidebar-task-mark" title="Coordinates sub-tasks">
        <BotIcon size={12} />
        <Show when={count() > 0}>{count()}</Show>
      </span>
    </Show>
  );
}

function TaskGlyph(props: { taskId: string }) {
  return (
    <StatusDot
      status={getTaskDotStatus(props.taskId)}
      taskId={props.taskId}
      size="sm"
      attention={getTaskAttentionState(props.taskId)}
    />
  );
}

function TaskRow(props: { taskId: string; indented?: boolean; drag?: TaskDrag }) {
  const index = () => props.drag?.indexOf(props.taskId);
  const offscreenAttention = createOffscreenAttentionState(() => props.taskId);
  return (
    <Show when={store.tasks[props.taskId]}>
      {(task) => (
        <TaskRowShell
          taskId={props.taskId}
          class={`task-item${task().closingStatus === 'removing' ? ' task-item-removing' : ' task-item-appearing'}`}
          indented={props.indented}
          taskIndex={index()}
          title={`${task().name} — ${getDotTooltip(
            getTaskDotStatus(props.taskId),
            getTaskAttentionState(props.taskId),
            props.taskId,
          )}`}
          onClick={() => {
            setActiveTask(props.taskId);
            focusSidebar();
          }}
          style={{
            ...taskAttentionStyles(props.taskId, offscreenAttention),
            cursor: props.drag && props.drag.from() !== null ? 'grabbing' : undefined,
            opacity: props.drag && props.drag.from() === index() ? '0.4' : undefined,
          }}
        >
          <TaskGlyph taskId={props.taskId} />
          <TaskName
            name={task().name}
            unread={isTaskUnread(props.taskId)}
            backgrounded={isTaskBackgrounded(props.taskId)}
            reviewing={task().reviewStatus?.state === 'running'}
          />
          <Show when={task().gitIsolation === 'direct'}>
            <DirectBranchBadge branchName={task().branchName} />
          </Show>
          <CoordinatorMark taskId={props.taskId} />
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
        </TaskRowShell>
      )}
    </Show>
  );
}

function MinimizedTaskRow(props: {
  taskId: string;
  indented?: boolean;
  /** Its minimized coordinator, which is restored along with it. */
  coordinatorId?: string;
}) {
  const restore = () => {
    if (props.coordinatorId) uncollapseTask(props.coordinatorId);
    // An archived child is minimized itself too.
    uncollapseTask(props.taskId);
    setActiveTask(props.taskId);
  };
  return (
    <Show when={store.tasks[props.taskId]}>
      {(task) => (
        <TaskRowShell
          taskId={props.taskId}
          class="task-item task-item-minimized task-item-appearing"
          indented={props.indented}
          tabIndex={0}
          onClick={restore}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            e.preventDefault();
            restore();
          }}
          title={`${task().name}${task().closeSuggestion ? ` — Archived: ${task().closeSuggestion?.reason}` : ''} — Click to restore`}
        >
          <TaskGlyph taskId={props.taskId} />
          <TaskName name={task().name} reviewing={task().reviewStatus?.state === 'running'} />
          <Show when={task().gitIsolation === 'direct'}>
            <DirectBranchBadge branchName={task().branchName} />
          </Show>
          <Show when={!props.indented}>
            <CoordinatorMark taskId={props.taskId} />
          </Show>
        </TaskRowShell>
      )}
    </Show>
  );
}
