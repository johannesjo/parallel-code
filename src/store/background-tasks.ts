import { matchesTaskProjectFilter } from './task-project-filter';
import { info as logInfo } from '../lib/log';
import { batch, createEffect, createRoot, createSignal, onCleanup, untrack } from 'solid-js';
import { store, setStore } from './core';
import { AGENT_HOOK_STALE_MS, getAgentHookStatus, type AgentHookStatus } from './agentHookStatus';
import { scrollTaskIntoView } from './focused-panel';
import { selectBehindPage, setActiveTask } from './navigation';
import { projectThreadId } from './project-thread-view';
import { collapseTask, uncollapseTask } from './tasks';
import { closeVizSidePanel } from './visualizations';
import { getPrChecks } from './pr-checks-state';
import { getCoordinatorChildren, sortByProjectGroup } from './sidebar-order';
import { getTaskOpenQuestions, isAgentIdle, type TaskOpenQuestion } from './taskStatus';
import { isWaitedTaskDone, snoozeUntilTaskTargets } from './snooze-until-task';

// Activity baselines are session-only. Timed snoozes are also saved on the task.
const [backgroundTasks, setBackgroundTasks] = createSignal<ReadonlyMap<string, BackgroundTask>>(
  new Map(),
);

interface BackgroundTask extends ActivitySnapshot {
  snoozedUntil?: number;
  /** Returns once the PR's checks stop pending, ignoring agent activity. */
  untilCi?: boolean;
  /** Checks were observed this session, so their removal means the PR went away
   * rather than that the watcher has not reported yet after a restart. */
  ciSeen?: boolean;
  /** Returns once this other task is merged or closed, ignoring agent activity. */
  untilTaskId?: string;
}

export function getTaskSnoozedUntil(taskId: string): number | undefined {
  const owner = backgroundOwner(taskId);
  return owner ? backgroundTasks().get(owner)?.snoozedUntil : undefined;
}

export function isTaskSnoozedUntilCi(taskId: string): boolean {
  const owner = backgroundOwner(taskId);
  return owner ? backgroundTasks().get(owner)?.untilCi === true : false;
}

/** The task a snoozed task waits on to be done, if it was snoozed that way. */
export function getTaskSnoozedUntilTaskId(taskId: string): string | undefined {
  const owner = backgroundOwner(taskId);
  return owner ? backgroundTasks().get(owner)?.untilTaskId : undefined;
}

/** Only pending checks have an outcome to wait for; a finished run would wake at once. */
export function canSnoozeTaskUntilCi(taskId: string): boolean {
  return getPrChecks(backgroundOwner(taskId) ?? taskId)?.overall === 'pending';
}

export function isTaskBackgrounded(taskId: string): boolean {
  return backgroundOwner(taskId) !== undefined;
}

/**
 * Whether the tiles leave a task out. Its tile stays mounted, so a running agent keeps its
 * terminal; hiding it means no click into a snoozed one can end its snooze.
 * The task beside Project chat shows whichever project the filter names.
 */
export function isTileHidden(taskId: string): boolean {
  return (
    projectThreadId() !== taskId &&
    (!matchesTaskProjectFilter(taskId) || isTaskBackgrounded(taskId))
  );
}

function backgroundOwner(taskId: string): string | undefined {
  if (backgroundTasks().has(taskId)) return taskId;
  const parentId = store.tasks[taskId]?.coordinatedBy;
  return parentId && backgroundTasks().has(parentId) ? parentId : undefined;
}

function taskBlock(taskId: string): string[] {
  return [taskId, ...getCoordinatorChildren(taskId).active];
}

interface AgentActivity {
  /** Process facts; any change is new activity. */
  process: string;
  /** Facts derived from the hook status or, once it is gone, from output heuristics. */
  activity: string;
  hooked: boolean;
  /** When the working claim was reported; only such claims expire. */
  claimAt?: number;
}

interface ActivitySnapshot {
  task: string;
  mergedPrTasks: readonly string[];
  agents: ReadonlyMap<string, AgentActivity>;
}

/** Every waiting event is a new ask. A done one is not: Claude's `idle_prompt`
 * re-reports a finished turn, and a new turn already shows as leaving idle. */
function hookMarker(hook: AgentHookStatus | null): unknown {
  if (!hook || hook.state === 'working') return null;
  return hook.state === 'waiting' ? [hook.event, hook.updatedAt] : 'done';
}

function agentActivity(agentId: string, questions: readonly TaskOpenQuestion[]): AgentActivity {
  const agent = store.agents[agentId];
  const hook = getAgentHookStatus(agentId);
  return {
    process: JSON.stringify([agent?.status, agent?.chatState?.error]),
    activity: JSON.stringify([
      isAgentIdle(agentId),
      questions.find((question) => question.agentId === agentId)?.since,
      hookMarker(hook),
    ]),
    hooked: hook !== null,
    claimAt: hook?.state === 'working' ? hook.updatedAt : undefined,
  };
}

/** Ignore ordinary output and working hook heartbeats, but notice individual
 * agents finishing/resuming even when another agent masks the task's status. */
function activitySnapshot(taskId: string): ActivitySnapshot {
  const agents = new Map<string, AgentActivity>();
  const block = taskBlock(taskId);
  const mergedPrTasks = block.filter((id) => getPrChecks(id)?.merged === true);
  const tasks = block.map((id) => {
    const task = store.tasks[id];
    const agentIds = task?.agentIds ?? [];
    const questions = getTaskOpenQuestions(id);
    for (const agentId of agentIds) agents.set(agentId, agentActivity(agentId, questions));
    return {
      // Git-derived readiness can disappear during a refresh without any
      // agent activity. Only explicit review requests belong in this baseline.
      review: Boolean(task?.needsReview),
      // Agent questions are compared per agent; this covers shell terminals.
      question: questions.find((question) => !agentIds.includes(question.agentId)) ?? null,
      done: task?.signalDoneAt,
      notification: task?.stagedNotification?.batchId,
      agentIds,
    };
  });
  return { task: JSON.stringify(tasks), mergedPrTasks, agents };
}

/** Expired hooks and cleared merge state reset the baseline without new activity. */
function activityChange(
  baseline: ActivitySnapshot,
  current: ActivitySnapshot,
): 'same' | 'rebaseline' | 'new' {
  if (current.task !== baseline.task) return 'new';
  if (current.mergedPrTasks.some((id) => !baseline.mergedPrTasks.includes(id))) return 'new';
  let change: 'same' | 'rebaseline' =
    current.mergedPrTasks.length !== baseline.mergedPrTasks.length ? 'rebaseline' : 'same';
  for (const [agentId, now] of current.agents) {
    const then = baseline.agents.get(agentId);
    if (!then || now.process !== then.process) return 'new';
    const expired =
      !now.hooked && then.claimAt !== undefined && Date.now() - then.claimAt >= AGENT_HOOK_STALE_MS;
    // Rebaseline hook expiry even when both sources still report the agent busy.
    if (expired) change = 'rebaseline';
    else if (now.activity !== then.activity) return 'new';
  }
  return change;
}

/** Nearest foreground task, preferring the left neighbor as closing a task does. */
function foregroundNeighbor(taskId: string, block: readonly string[]): string | undefined {
  const order = sortByProjectGroup(store.taskOrder);
  const index = order.indexOf(taskId);
  const candidates = [...order.slice(0, index).reverse(), ...order.slice(index + 1)];
  return candidates.find(
    (id) => !block.includes(id) && !isTaskBackgrounded(id) && matchesTaskProjectFilter(id),
  );
}

/** Moving a tile re-inserts its DOM nodes, which drops focus inside it, e.g. in
 * the terminal whose focus just selected this task. Restore it once the DOM settles. */
function keepFocusAcrossReorder(): void {
  if (typeof document === 'undefined') return;
  const focused = document.activeElement;
  if (!(focused instanceof HTMLElement) || focused === document.body) return;
  queueMicrotask(() => {
    const lost = !document.activeElement || document.activeElement === document.body;
    if (lost && focused.isConnected) focused.focus({ preventScroll: true });
  });
}

function validSnoozeHours(hours: number): boolean {
  return Number.isFinite(hours) && hours >= 0.01 && hours <= 168;
}

export async function snoozeTask(taskId: string, hours: number, keepRunning = true): Promise<void> {
  if (!validSnoozeHours(hours)) return;
  taskId = backgroundOwner(taskId) ?? taskId;
  const task = store.tasks[taskId];
  if (!task || task.collapsed || task.closingStatus || !store.taskOrder.includes(taskId)) return;
  if (keepRunning) {
    sendTaskToBack(taskId, hours);
    return;
  }
  // The coordinator registry owns its agents; collapse cannot safely replace them.
  if (task.coordinatorMode || task.delegationParent || task.coordinatedBy) return;
  const snoozedUntil = Date.now() + hours * 3_600_000;
  await collapseTask(taskId, snoozedUntil);
  if (!store.tasks[taskId]?.collapsed) return;
  batch(() => {
    setStore('tasks', taskId, 'snoozedUntil', snoozedUntil);
    setBackgroundTasks((previous) =>
      new Map(previous).set(taskId, { ...activitySnapshot(taskId), snoozedUntil }),
    );
  });
}

export function sendTaskToBack(taskId: string, snoozeHours?: number): void {
  if (snoozeHours !== undefined && !validSnoozeHours(snoozeHours)) return;
  moveTaskToBack(taskId, {
    snoozedUntil: snoozeHours === undefined ? undefined : Date.now() + snoozeHours * 3_600_000,
  });
}

/** Keeps agents running and returns the task when its PR checks pass or fail. */
export function snoozeTaskUntilCi(taskId: string): void {
  if (!canSnoozeTaskUntilCi(taskId)) return;
  moveTaskToBack(taskId, { untilCi: true, ciSeen: true });
}

/** Keeps agents running and returns the task once `waitedId` is merged or closed. */
export function snoozeTaskUntilTaskDone(taskId: string, waitedId: string): void {
  if (!snoozeUntilTaskTargets(taskId).some((target) => target.id === waitedId)) return;
  moveTaskToBack(taskId, { untilTaskId: waitedId });
}

function moveTaskToBack(
  taskId: string,
  mode: Pick<BackgroundTask, 'snoozedUntil' | 'untilCi' | 'ciSeen' | 'untilTaskId'>,
): void {
  taskId = backgroundOwner(taskId) ?? taskId;
  const task = store.tasks[taskId];
  if (!task || task.collapsed || task.closingStatus || !store.taskOrder.includes(taskId)) return;
  const block = taskBlock(taskId);
  const remaining = store.taskOrder.filter((id) => !block.includes(id));
  const snapshot: BackgroundTask = { ...activitySnapshot(taskId), ...mode };
  const neighbor = foregroundNeighbor(taskId, block);
  // Snoozed from beside Project chat, only its panel closes, not the page.
  const thread = projectThreadId();
  const besidePage = thread !== null && block.includes(thread);
  batch(() => {
    for (const id of block) {
      setStore('tasks', id, 'snoozedUntil', undefined);
      setStore('tasks', id, 'snoozedUntilCi', undefined);
      setStore('tasks', id, 'snoozedUntilTaskId', undefined);
    }
    setBackgroundTasks((previous) => {
      const next = new Map(previous);
      for (const id of block) next.delete(id);
      return next.set(taskId, snapshot);
    });
    setStore('tasks', taskId, 'snoozedUntil', snapshot.snoozedUntil);
    setStore('tasks', taskId, 'snoozedUntilCi', snapshot.untilCi);
    setStore('tasks', taskId, 'snoozedUntilTaskId', snapshot.untilTaskId);
    // Shown beside Project chat again, it would count as opened and wake.
    setStore(
      'projects',
      (p) => !!p.projectChatThreadTaskId && block.includes(p.projectChatThreadTaskId),
      'projectChatThreadTaskId',
      undefined,
    );
    setStore('taskOrder', [...remaining, ...block]);
    if (store.activeTaskId && block.includes(store.activeTaskId)) {
      // As on close: the neighbour is not what the user put beside the page.
      closeVizSidePanel();
      if (neighbor && !besidePage) setActiveTask(neighbor, { behindBoard: true });
      else selectBehindPage(neighbor ?? null);
    }
  });
}

export function bringTaskToFront(taskId: string): void {
  const owner = backgroundOwner(taskId);
  if (!owner) return;
  // Both must be timed: minimizing clears the task's deadline, and stopping agents
  // for a new timed snooze sets it before that snooze replaces the ending one.
  const restorePaused =
    backgroundTasks().get(owner)?.snoozedUntil !== undefined &&
    store.tasks[owner]?.snoozedUntil !== undefined &&
    !store.tasks[owner]?.closingStatus &&
    store.collapsedTaskOrder.includes(owner);
  batch(() => {
    if (store.tasks[owner]) {
      setStore('tasks', owner, 'snoozedUntil', undefined);
      setStore('tasks', owner, 'snoozedUntilCi', undefined);
      setStore('tasks', owner, 'snoozedUntilTaskId', undefined);
    }
    setBackgroundTasks((previous) => {
      const next = new Map(previous);
      next.delete(owner);
      return next;
    });
    if (restorePaused && store.tasks[owner]?.collapsed) uncollapseTask(owner, { activate: false });
    if (!store.taskOrder.includes(owner)) return;
    const block = taskBlock(owner);
    keepFocusAcrossReorder();
    setStore('taskOrder', [...block, ...store.taskOrder.filter((id) => !block.includes(id))]);
    // Reordering can push the active tile offscreen without changing selection.
    // The helper waits for the DOM update and respects draft focus and focus mode.
    if (store.activeTaskId) scrollTaskIntoView(store.activeTaskId, 'instant');
  });
}

/** Why a backgrounded task must come back, or undefined while it keeps waiting. */
function returnReason(
  taskId: string,
  baseline: BackgroundTask,
  newActivity: boolean,
  ciDone: boolean,
): string | undefined {
  const task = store.tasks[taskId];
  if (!task) return 'removed';
  if (task.closingStatus) return 'closing';
  const placed = task.collapsed
    ? baseline.snoozedUntil !== undefined && store.collapsedTaskOrder.includes(taskId)
    : store.taskOrder.includes(taskId);
  if (!placed) return 'moved';
  if (baseline.snoozedUntil !== undefined && task.snoozedUntil === undefined) return 'unsnoozed';
  if (baseline.untilCi === true && !task.snoozedUntilCi) return 'unsnoozed';
  if (baseline.untilTaskId !== undefined && task.snoozedUntilTaskId !== baseline.untilTaskId) {
    return 'unsnoozed';
  }
  if (taskBlock(taskId).includes(store.activeTaskId ?? '')) return 'activated';
  if (newActivity) return 'activity';
  if (baseline.untilTaskId !== undefined && isWaitedTaskDone(baseline.untilTaskId)) {
    return 'waited task done';
  }
  if (!ciDone) return undefined;
  // Checks only vanish once the PR closes or the task loses its PR link.
  return getPrChecks(taskId) ? 'ci finished' : 'checks gone';
}

/** Independent of OS notification preferences and window focus. Auto-return
 * changes order only; it never takes focus from the task the user is working on. */
export function startBackgroundTaskWatcher(): () => void {
  return createRoot((dispose) => {
    // loadState restores task/agent sessions first. Rebuild only timed and CI
    // snoozes; activity baselines belong to the previous run.
    batch(() => {
      const restored = new Map(backgroundTasks());
      for (const taskId of [...store.taskOrder, ...store.collapsedTaskOrder]) {
        const task = store.tasks[taskId];
        if (task?.snoozedUntil !== undefined) {
          restored.set(taskId, { ...activitySnapshot(taskId), snoozedUntil: task.snoozedUntil });
        } else if (task?.snoozedUntilCi) {
          // Without a PR no checks update will ever arrive to end the wait.
          if (!task.collapsed && (task.prUrl || task.githubUrl)) {
            restored.set(taskId, { ...activitySnapshot(taskId), untilCi: true });
          } else setStore('tasks', taskId, 'snoozedUntilCi', undefined);
        } else if (task?.snoozedUntilTaskId) {
          // Restored even when the waited task closed while the app was shut:
          // it then counts as done and the watcher below returns this one.
          if (!task.collapsed) {
            restored.set(taskId, {
              ...activitySnapshot(taskId),
              untilTaskId: task.snoozedUntilTaskId,
            });
          } else setStore('tasks', taskId, 'snoozedUntilTaskId', undefined);
        }
      }
      setBackgroundTasks(restored);
      // A saved/fallback selection must not immediately cancel a restored snooze.
      if (store.activeTaskId && isTaskBackgrounded(store.activeTaskId)) {
        const foreground = store.taskOrder.find(
          (id) => !isTaskBackgrounded(id) && matchesTaskProjectFilter(id),
        );
        if (foreground) setActiveTask(foreground, { behindBoard: true });
        else {
          setStore('activeTaskId', null);
          setStore('activeAgentId', null);
          setStore('focusMode', !store.tilesEnabled);
        }
      }
    });
    // New, resumed and spawned tasks are appended to the order, which would land
    // them behind waiting tiles. Keep the waiting tiles last instead.
    createEffect(() => {
      const order = store.taskOrder;
      const back = order.filter(isTaskBackgrounded);
      if (order.slice(order.length - back.length).every(isTaskBackgrounded)) return;
      const front = order.filter((id) => !isTaskBackgrounded(id));
      untrack(() => setStore('taskOrder', [...front, ...back]));
    });
    createEffect(() => {
      const deadlines = [...backgroundTasks().values()].flatMap((task) =>
        task.snoozedUntil === undefined ? [] : [task.snoozedUntil],
      );
      if (!deadlines.length) return;
      // Recheck wall time periodically, including after sleep or a clock change.
      const timer = setTimeout(
        () => {
          for (const [taskId, task] of backgroundTasks()) {
            if (task.snoozedUntil !== undefined && task.snoozedUntil <= Date.now()) {
              bringTaskToFront(taskId);
            }
          }
          setBackgroundTasks((tasks) => new Map(tasks));
        },
        Math.max(0, Math.min(60_000, Math.min(...deadlines) - Date.now())),
      );
      onCleanup(() => clearTimeout(timer));
    });
    createEffect(() => {
      for (const [taskId, baseline] of backgroundTasks()) {
        const current =
          baseline.snoozedUntil === undefined && !baseline.untilCi && !baseline.untilTaskId
            ? activitySnapshot(taskId)
            : undefined;
        const change = current ? activityChange(baseline, current) : 'same';
        // 'none' can be transient: GitHub may report a pushed head before its
        // check runs register. Merged or closed (removed) PRs end the wait.
        const checks = baseline.untilCi ? getPrChecks(taskId) : undefined;
        const ciDone =
          baseline.untilCi === true &&
          (checks
            ? checks.merged === true || checks.overall === 'success' || checks.overall === 'failure'
            : baseline.ciSeen === true);
        const reason = returnReason(taskId, baseline, change === 'new', ciDone);
        if (reason) {
          untrack(() => {
            // Says which condition woke the task when a return looks spurious.
            logInfo('background-tasks', 'returning task', {
              taskId,
              reason,
              activeTaskId: store.activeTaskId,
              checks: checks && { overall: checks.overall, merged: checks.merged },
            });
            bringTaskToFront(taskId);
          });
        } else if (change === 'rebaseline' && current) {
          untrack(() => setBackgroundTasks((previous) => new Map(previous).set(taskId, current)));
        } else if (checks && !baseline.ciSeen) {
          untrack(() =>
            setBackgroundTasks((previous) =>
              // An earlier iteration may have just returned this task.
              previous.get(taskId)?.untilCi
                ? new Map(previous).set(taskId, { ...baseline, ciSeen: true })
                : previous,
            ),
          );
        }
      }
    });
    return dispose;
  });
}
