import { createMemo, createRoot } from 'solid-js';
import { isServer } from 'solid-js/web';
import { isHiddenAgentTaskId } from '../documents/task-id';
import { store } from './core';
import { isTaskBackgrounded } from './background-tasks';
import { isPrBabysat } from './pr-babysit';
import { pullRequestsLane } from './pr-checks-state';
import { awaitsOpenPr, hasOwnPrs, taskPrsChecks } from './task-prs';
import { isTaskReadyToMergeLocally } from './local-merge';
import { getProject } from './projects';
import { sortByProjectGroup } from './sidebar-order';
import { matchesTaskProjectFilter } from './task-project-filter';
import { taskWrapUp } from './task-wrap-up';
import { getTaskOpenQuestion, worktreeDiffersFromPr } from './taskStatus';
import type { Task } from './types';
import { cardTaskState, finishCheck, type CardTaskState, type FinishCheck } from './task-state';
import { holdWorking } from './task-board-hold';

export type BoardLaneId = 'needs' | 'working' | 'stopped' | 'pr' | 'ready' | 'done' | 'snoozed';

export interface BoardLane {
  id: BoardLaneId;
  title: string;
  tasks: Task[];
}

// Left to right. Stopped sits next to Needs you so everything waiting on you
// is together; Working and In pull request need nothing from you yet. Ready to
// merge follows the pull requests it graduates from, and also holds tasks
// without one whose review and checks passed on their current code. Done comes
// last: merged with nothing left to keep, so the task only waits to be closed.
const LANE_TITLES: Record<BoardLaneId, string> = {
  needs: 'Needs you',
  stopped: 'Stopped',
  working: 'Working',
  pr: 'In pull request',
  ready: 'Ready to merge',
  done: 'Done',
  snoozed: 'Snoozed & minimized',
};

export function boardLaneTitle(id: BoardLaneId): string {
  return LANE_TITLES[id];
}

/** A task's state as the board shows it, with short pauses in work smoothed over.
 *  A closing task's agents are stopped on purpose, so their exit is no failure. */
export function boardTaskState(task: Task): CardTaskState {
  if (task.closingStatus) return 'idle';
  return holdWorking(task.id, cardTaskState(task));
}

/** The Finish check the card names, while no agent works or asks; undefined otherwise.
 *  A closing task's checks end with it, so they are no work in progress. */
export function boardCheck(task: Task): FinishCheck | undefined {
  if (task.closingStatus) return undefined;
  const state = boardTaskState(task);
  if (state === 'active' || state === 'needs_input' || state === 'error') return undefined;
  return finishCheck(task);
}

/** Whether a task, or a subtask under it, is at work: an agent or a Finish check runs. */
function isFamilyWorking(task: Task, seen: Set<string>): boolean {
  if (task.closingStatus) return false;
  if (boardTaskState(task) === 'active' || boardCheck(task)) return true;
  return workingSubtaskCount(task, seen) > 0;
}

// The board, each card and the phone read this separately. Index only the family
// relationships so that activity in one task doesn't rebuild the index.
function indexChildren(): Map<string, Task[]> {
  const children = new Map<string, Task[]>();
  for (const child of Object.values(store.tasks)) {
    const parent = child?.coordinatedBy;
    if (!parent || isHiddenAgentTaskId(child.id)) continue;
    const siblings = children.get(parent);
    if (siblings) siblings.push(child);
    else children.set(parent, [child]);
  }
  return children;
}

const childrenByParent = createRoot(() => {
  // Solid's server build only evaluates a memo once, even as the store changes.
  if (isServer) return indexChildren;
  const index = createMemo(indexChildren);
  return index;
});

/** How many of a coordinator's open subtasks are at work. `seen` stops a
 *  `coordinatedBy` cycle from bad persisted data recursing forever. */
function workingSubtaskCount(task: Task, seen?: Set<string>): number {
  const children = childrenByParent().get(task.id);
  if (!children) return 0;
  const visited = seen ?? new Set<string>();
  visited.add(task.id);
  return children.filter((child) => !visited.has(child.id) && isFamilyWorking(child, visited))
    .length;
}

/**
 * "Waiting on 2 subtasks" while a coordinator has nothing of its own going on
 * but its subtasks work; '' otherwise. The app prompts the coordinator again
 * with their results, so it waits on them, not on you.
 */
export function subtaskWaitLabel(task: Task): string {
  if (task.closingStatus) return '';
  const state = boardTaskState(task);
  if (state !== 'idle' && state !== 'ready') return '';
  if (boardCheck(task)) return '';
  const count = workingSubtaskCount(task);
  if (count === 0) return '';
  return `Waiting on ${count} subtask${count === 1 ? '' : 's'}`;
}

// Not reactive: written while lanes are read, like the working holds.
const lastLanes = new Map<string, BoardLaneId>();

/**
 * Where a task sits on the board. A closing task stays where it was until it
 * leaves: closing stops its agents and checks, which would otherwise move its
 * card to another lane just before it fades out.
 */
export function boardLaneOf(task: Task): BoardLaneId {
  if (task.closingStatus === 'closing' || task.closingStatus === 'removing') {
    const last = lastLanes.get(task.id);
    if (last) return last;
  }
  const lane = liveLaneOf(task);
  lastLanes.set(task.id, lane);
  return lane;
}

function forgetRemovedLanes(): void {
  for (const id of lastLanes.keys()) if (!store.tasks[id]) lastLanes.delete(id);
}

/** Where a task's state puts it: the first of these checks that claims it. */
function liveLaneOf(task: Task): BoardLaneId {
  // A close that failed leaves a worktree behind until someone retries.
  if (task.closingStatus === 'error') return 'needs';
  // Snoozed tasks wake on their own when they need attention.
  if (isTaskBackgrounded(task.id)) return 'snoozed';
  const state = boardTaskState(task);
  if (state === 'needs_input' || state === 'error') return 'needs';
  // A review or check started from Finish is still work in progress: the
  // task needs you again once it has a result.
  const checking = boardCheck(task) !== undefined;
  // A subtask that signalled done with a PR open waits on that PR, so the PR
  // checks below decide.
  const babysat = isPrBabysat(task.id);
  if (state === 'review' && !checking && !awaitsOpenPr(task, babysat)) return 'needs';
  // Minimized tasks never wake, so they join the snoozed ones only while
  // nothing needs you; otherwise a question would wait unseen in the rail.
  if (task.collapsed) return 'snoozed';
  if (state === 'active' || checking || subtaskWaitLabel(task)) return 'working';
  // Additional PRs count too, e.g. one in a nested repository with none in the task's own.
  const checks = taskPrsChecks(task);
  if (checks.length && hasOwnPrs(task)) {
    const wrap = taskWrapUp(task);
    if (wrap.done) return 'done';
    // Merged with something left over: nothing waits on GitHub any more, only on
    // you. Until git status says what is left, the task stays where it was.
    if (wrap.merged && wrap.looseEnds.length > 0) return 'stopped';
    const lane = pullRequestsLane(checks, babysat);
    return lane === 'ready' && worktreeDiffersFromPr(task.id) ? 'needs' : lane;
  }
  // Finished work the app's review and checks vouch for can merge without a
  // look; a new commit takes it back out, since the review no longer covers it.
  if (isTaskReadyToMergeLocally(task)) return 'ready';
  // Ready vs idle hinges on whether the agent committed, not on what you do
  // next, so they share a lane and the card's label tells them apart.
  return 'stopped';
}

function matchesQuery(task: Task, query: string): boolean {
  if (!query) return true;
  const haystack = [task.name, task.branchName, getProject(task.projectId)?.name]
    .join(' ')
    .toLowerCase();
  return haystack.includes(query);
}

/** Open tasks in sidebar order (grouped by project), honouring the sidebar's project filter. */
function openTasks(): Task[] {
  return sortByProjectGroup([...new Set([...store.taskOrder, ...store.collapsedTaskOrder])])
    .filter((id) => !isHiddenAgentTaskId(id) && matchesTaskProjectFilter(id))
    .map((id) => store.tasks[id])
    .filter((task): task is Task => task !== undefined);
}

/** The board's tasks, minimized ones included, matching the filter. */
export function boardTasks(query: string): Task[] {
  const needle = query.trim().toLowerCase();
  return openTasks().filter((task) => matchesQuery(task, needle));
}

/** The longest-waiting question first; failures and reviews follow in sidebar order. */
function byLongestWait(tasks: Task[]): Task[] {
  const since = (task: Task) => getTaskOpenQuestion(task.id)?.since ?? Number.MAX_SAFE_INTEGER;
  return [...tasks].sort((a, b) => since(a) - since(b));
}

/** Committed, clean work first; the rest keeps sidebar order. */
function readyFirst(tasks: Task[]): Task[] {
  const rank = (task: Task) => (boardTaskState(task) === 'ready' ? 0 : 1);
  return [...tasks].sort((a, b) => rank(a) - rank(b));
}

/**
 * Keeps each coordinator's subtasks together, right after it when it shares
 * the lane. A family sits where its first member did, so an urgent subtask
 * still lifts it to the top of Needs you.
 */
export function groupSubtasks(tasks: Task[]): Task[] {
  const families = new Map<string, Task[]>();
  for (const task of tasks) {
    const key = task.coordinatedBy ?? task.id;
    const family = families.get(key) ?? [];
    if (task.id === key) family.unshift(task);
    else family.push(task);
    families.set(key, family);
  }
  return [...families.values()].flat();
}

/**
 * The coordinator to name above a lane's `index`th task: set where a block of
 * its subtasks starts without it directly above, so each block names it once.
 */
export function headingParentAt(tasks: Task[], index: number): string | undefined {
  const parentId = tasks[index]?.coordinatedBy;
  const above = tasks[index - 1];
  if (!parentId || above?.id === parentId || above?.coordinatedBy === parentId) return undefined;
  return parentId;
}

export function boardLanes(tasks: Task[]): BoardLane[] {
  forgetRemovedLanes();
  const lanes = (Object.keys(LANE_TITLES) as BoardLaneId[]).map((id) => ({
    id,
    title: LANE_TITLES[id],
    tasks: [] as Task[],
  }));
  for (const task of tasks) lanes.find((lane) => lane.id === boardLaneOf(task))?.tasks.push(task);
  const needs = lanes[0];
  if (needs) needs.tasks = byLongestWait(needs.tasks);
  const stopped = lanes.find((lane) => lane.id === 'stopped');
  if (stopped) stopped.tasks = readyFirst(stopped.tasks);
  for (const lane of lanes) lane.tasks = groupSubtasks(lane.tasks);
  return lanes;
}
