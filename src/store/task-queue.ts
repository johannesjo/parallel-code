// The line of tasks Project chat was to start while as many as it may keep open already were
// (Settings > Orchestration). Each waits as a suggestion on Project chat's own task, as its proposals
// do, marked by when it joined. This module knows the line, its places and who is next;
// `task-proposals.ts` adds the tasks and starts them, and `task-queue-runner.ts` starts the
// next one as a place frees up.

import { createSignal } from 'solid-js';
import type { TaskSuggestion } from '../../electron/shared/task-suggestion';
import { store } from './core';
import { isTaskSuggestionInHand } from './task-suggestions';
import type { Task } from './types';

function creatorTask(taskId: string): Task | undefined {
  // Read before the check, which nothing tracks: a Project chat can start later.
  const task = store.tasks[taskId];
  return Object.hasOwn(store.tasks, taskId) ? task : undefined;
}

/** What Project chat asked for that has not started: its proposals and its line, oldest first. */
export function waitingTasks(creatorTaskId: string): TaskSuggestion[] {
  return (
    creatorTask(creatorTaskId)?.taskSuggestions?.filter(
      (s) => s.status === 'pending' && s.requestId !== undefined,
    ) ?? []
  );
}

/** The tasks in line, the next one first. */
export function queuedTasks(creatorTaskId: string): TaskSuggestion[] {
  return waitingTasks(creatorTaskId)
    .filter((s) => s.queuedAt !== undefined)
    .sort((a, b) => (a.queuedAt ?? 0) - (b.queuedAt ?? 0));
}

// Runtime-only: the last turn taken, by creator. Its task may still be checked before it joins.
const lastTurns = new Map<string, number>();

/** A turn in line for a task about to join: after every other, also where the clock went back. */
export function takeTurn(creatorTaskId: string): number {
  const last = Math.max(
    queuedTasks(creatorTaskId).at(-1)?.queuedAt ?? 0,
    lastTurns.get(creatorTaskId) ?? 0,
  );
  const turn = Math.max(Date.now(), last + 1);
  lastTurns.set(creatorTaskId, turn);
  return turn;
}

// Runtime-only: places taken by tasks still being built, by creator. The store does not have
// them yet, and building a worktree takes seconds in which others ask for a place too.
const [building, setBuilding] = createSignal<ReadonlyMap<string, number>>(new Map());

/** Takes a place for a task about to be built, free or not; call the result once it settled. */
export function holdPlace(creatorTaskId: string): () => void {
  const change = (by: number) =>
    setBuilding((prev) => new Map(prev).set(creatorTaskId, (prev.get(creatorTaskId) ?? 0) + by));
  change(1);
  return () => change(-1);
}

/** The places taken: every open task the creator started, however far along, until it closes. */
export function openTaskCount(creatorTaskId: string): number {
  const open = Object.values(store.tasks).filter(
    (task) =>
      task?.createdByTaskId === creatorTaskId &&
      !task.coordinatedBy &&
      task.closingStatus !== 'removing',
  );
  return open.length + (building().get(creatorTaskId) ?? 0);
}

// Runtime-only: why a task in line could not start, by suggestion id. The line goes on without
// it, and it is tried again once the user says so, or after a restart.
const [failures, setFailures] = createSignal<ReadonlyMap<string, string>>(new Map());

export function queueFailure(suggestionId: string): string | undefined {
  return failures().get(suggestionId);
}

export function setQueueFailure(suggestionId: string, reason: string): void {
  setFailures((prev) => new Map(prev).set(suggestionId, reason));
}

/** Lets tasks that could not start take their turn again. */
export function clearQueueFailures(suggestionIds: readonly string[]): void {
  setFailures((prev) => new Map([...prev].filter(([id]) => !suggestionIds.includes(id))));
}

/** The task whose turn it is: one the user is starting or that could not start is passed over. */
function firstInQueue(creatorTaskId: string): TaskSuggestion | undefined {
  return queuedTasks(creatorTaskId).find(
    (s) => !isTaskSuggestionInHand(s.id) && !failures().has(s.id),
  );
}

function hasFreePlace(creatorTaskId: string): boolean {
  return openTaskCount(creatorTaskId) < store.maxIndependentTasksPerCreator;
}

/** Takes a free place for a task to start now, unless others in line are due one first. */
export function takePlace(creatorTaskId: string): (() => void) | undefined {
  if (firstInQueue(creatorTaskId) || !hasFreePlace(creatorTaskId)) return undefined;
  return holdPlace(creatorTaskId);
}

// Runtime-only: the Project chats whose project is being removed.
const [held, setHeld] = createSignal<ReadonlySet<string>>(new Set());

/** Keeps the line from starting anything until the returned function is called. */
export function holdQueue(creatorTaskId: string): () => void {
  setHeld((prev) => new Set(prev).add(creatorTaskId));
  return () => setHeld((prev) => new Set([...prev].filter((id) => id !== creatorTaskId)));
}

/** Whether Project chat may start tasks at all, as the main process checks for its requests. */
export function queueMoves(creatorTaskId: string): boolean {
  const creator = creatorTask(creatorTaskId);
  return (
    !!creator &&
    !creator.closingStatus &&
    !creator.delegationPaused &&
    store.mcpOrchestrationEnabled !== false &&
    !held().has(creatorTaskId) &&
    // Project chat itself goes only after its project.
    store.projects.some((project) => project.id === creator.projectId)
  );
}

/** The task in line to start now, if a place is free for it. */
export function nextQueuedTask(creatorTaskId: string): TaskSuggestion | undefined {
  // Read first: most Project chats have no line, and then nothing else matters.
  const next = firstInQueue(creatorTaskId);
  return next && queueMoves(creatorTaskId) && hasFreePlace(creatorTaskId) ? next : undefined;
}
