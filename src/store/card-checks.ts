/**
 * Running check cards: on demand, when Finish opens, or after each turn. Values land in the task's cards like any
 * other card's; the run's state (queued, running, its error, whether the code changed
 * under it, the output tail) is transient and never saved.
 */

import { createStore, produce } from 'solid-js/store';
import { IPC } from '../../electron/ipc/channels';
import { CARD_PUBLISH_MAX_BYTES } from '../../electron/shared/card-publish';
import { checkCardOutcome, codeChangedDuringRun } from '../lib/check-card';
import { diffFingerprint } from '../lib/diff-excerpt';
import { Channel, invoke } from '../lib/ipc';
import { errMessage } from '../lib/log';
import type { ProjectCheck } from '../../electron/shared/checks';
import type { CardDefinition, CheckTrigger } from '../lib/cards';
import type { CardCheckResult } from '../ipc/types';
import { getTaskChecks } from './check-suite-state';
import { storeCardRun } from './card-values';
import { enabledCards } from './cards';
import { store } from './core';
import { runsInDocker } from './docker-task';
import { isLiveTask, noteCodeFingerprint, readTaskDiff } from './task-diff';
import { areTaskAgentsSettled } from './taskStatus';
import type { Task } from './types';

/** Enough of a run's output to see why it failed; the card keeps no more. */
const OUTPUT_TAIL_CHARS = 4_000;

interface CheckCardRun {
  /** From the click until the result, the wait for a slot included. */
  running?: boolean;
  /** Set while `running` until the runner reports the check got its slot. */
  queued?: boolean;
  /** Why the last run left the previous values, shown on the card's top line. */
  error?: string;
  /** The code changed while the last run went, so its result covers neither. */
  changed?: boolean;
  outputTail?: string;
}

const [runs, setRuns] = createStore<Record<string, CheckCardRun>>({});
// A newer run supersedes an older one, whose late result must not land.
const generations = new Map<string, number>();
// What each stored result ran, so pointing a card at another check, or editing the check's
// command, never passes off the old result as current. Memory only: after a restart an
// automatic run repeats once. shortcut: per session — store it with the values if that costs.
const ranCommand = new Map<string, string>();

const runKey = (taskId: string, cardId: string) => `${taskId}\n${cardId}`;

// Replaced, not merged: a store setter would keep `running` or an old error.
function setRun(key: string, next: CheckCardRun): void {
  setRuns(
    produce((all) => {
      all[key] = next;
    }),
  );
}

export function getCheckCardRun(taskId: string, cardId: string): CheckCardRun {
  return runs[runKey(taskId, cardId)] ?? {};
}

/** For a task that is gone. A run still going is superseded, so its result lands nowhere. */
export function forgetCheckCardRuns(taskId: string): void {
  const prefix = runKey(taskId, '');
  for (const key of generations.keys()) {
    if (!key.startsWith(prefix)) continue;
    generations.delete(key);
    ranCommand.delete(key);
    setRuns(produce((all) => void delete all[key]));
  }
}

/** The project check a card runs on this task, if its project has it. */
export function cardCheck(taskId: string, cardId: string) {
  const card = store.cardDefinitions.find((entry) => entry.id === cardId);
  if (card?.source.kind !== 'check') return undefined;
  const { checkId } = card.source;
  return getTaskChecks(taskId).find((check) => check.id === checkId);
}

function previousJson(taskId: string, cardId: string): string | undefined {
  const values = store.tasks[taskId]?.cards?.[cardId]?.values;
  const json = values && JSON.stringify(values);
  return json && json.length <= CARD_PUBLISH_MAX_BYTES ? json : undefined;
}

function invokedMode(card: CardDefinition) {
  return card.source.kind === 'check' ? card.source.mode : 'exit-code';
}

/**
 * Runs a project check for a card in the task's worktree, through the card
 * runner. `askedByUser` says the user started this run: in a folder a Docker
 * agent writes, the main process runs no other. `onStart` is called once the
 * check gets its slot.
 */
export async function invokeCheck(
  task: Task,
  card: CardDefinition,
  check: ProjectCheck,
  options: { diff: string; askedByUser: boolean; onStart?: () => void },
): Promise<CardCheckResult> {
  const start = new Channel<string>();
  start.onmessage = () => options.onStart?.();
  try {
    return await invoke<CardCheckResult>(IPC.RunCardCheck, {
      taskId: task.id,
      cardId: card.id,
      worktreePath: task.worktreePath,
      command: check.command,
      mode: invokedMode(card),
      branchName: task.branchName,
      baseBranch: task.baseBranch,
      taskName: task.name,
      previous: previousJson(task.id, card.id),
      diff: options.diff,
      askedByUser: options.askedByUser,
      onStart: start,
    });
  } finally {
    start.dispose();
  }
}

/** Runs a card's check because the user asked for it; see `runCheck`. */
export function runCheckCard(taskId: string, cardId: string): Promise<void> {
  return runCheck(taskId, cardId, { askedByUser: true });
}

/**
 * Runs a card's check in the task's worktree and shows the result. The code
 * fingerprint is read before the run, so a change during it makes the values
 * outdated once the tracker sees it; the run's own git snapshot marks it now.
 */
async function runCheck(
  taskId: string,
  cardId: string,
  run: {
    askedByUser: boolean;
    /** The diff already read for this run; read here when absent. */
    diff?: string;
  },
): Promise<void> {
  const task = store.tasks[taskId];
  const card = store.cardDefinitions.find((entry) => entry.id === cardId);
  const check = cardCheck(taskId, cardId);
  if (!isLiveTask(task) || !card || !check) return;
  const key = runKey(taskId, cardId);
  const generation = (generations.get(key) ?? 0) + 1;
  generations.set(key, generation);
  const current = () => generations.get(key) === generation;
  setRun(key, { ...runs[key], running: true, queued: true });
  const at = Date.now();
  const diff = run.diff ?? (await readTaskDiff(task));
  // Closing the task stops its runs, so one that started now would go on unseen.
  if (!isLiveTask(store.tasks[taskId])) {
    if (current()) setRun(key, { ...runs[key], running: undefined, queued: undefined });
    return;
  }
  const result = await invokeCheck(task, card, check, {
    diff: diff ?? '',
    askedByUser: run.askedByUser,
    onStart: () => {
      if (current()) setRun(key, { ...runs[key], queued: false });
    },
  }).catch((error: unknown) => {
    if (current()) setRun(key, { error: errMessage(error) });
    return undefined;
  });
  if (!result || !current()) return;
  // Saving the card replaces its definition; the result was made for a layout that may be gone.
  const saved = store.cardDefinitions.find((entry) => entry.id === cardId) !== card;
  if (saved) return void setRun(key, {});
  const outcome = checkCardOutcome(card, result);
  const outputTail = result.run.outputTail.slice(-OUTPUT_TAIL_CHARS);
  if ('error' in outcome) return void setRun(key, { error: outcome.error, outputTail });
  const fingerprint = diff === undefined ? undefined : diffFingerprint(diff);
  storeCardRun(taskId, card, { values: outcome.values, at, ...(fingerprint && { fingerprint }) });
  ranCommand.set(key, `${invokedMode(card)}\n${check.command}`);
  // Stamped with its start, as the fingerprint tracker stamps its reads, so a newer read wins.
  const afterAt = Date.now();
  // HEAD and the dirty flag miss an edit to a tree that was dirty already, so compare the diff too.
  const after = await readTaskDiff(task);
  const edited = diff !== undefined && after !== undefined && after !== diff;
  // Tell the tracker now, not after the next turn, so pins and summaries read this result as
  // outdated too. The edit came after the run started, even within the same millisecond.
  if (edited) noteCodeFingerprint(taskId, diffFingerprint(after), Math.max(afterAt, at + 1));
  if (!current()) return;
  setRun(key, { changed: edited || codeChangedDuringRun(result.run), outputTail });
}

/**
 * Runs a card's check unless a run is going or its last result was made from
 * this diff and nothing changed under it: checks can take minutes, so an
 * automatic run repeats none of that work. Never in a Docker task: the check
 * runs on this computer, on files the task's agent wrote, so it runs there
 * only when asked, as the check suite's checks do.
 */
async function runUnlessCurrent(
  taskId: string,
  cardId: string,
  trigger: 'finish' | 'after-turn',
  rawDiff?: string,
): Promise<void> {
  const task = store.tasks[taskId];
  const card = store.cardDefinitions.find((entry) => entry.id === cardId);
  const check = cardCheck(taskId, cardId);
  if (!isLiveTask(task) || runsInDocker(task) || !card || !check) return;
  if (getCheckCardRun(taskId, cardId).running) return;
  const diff = rawDiff ?? (await readTaskDiff(task));
  if (diff === undefined || (trigger === 'after-turn' && !areTaskAgentsSettled(taskId))) return;
  const run = getCheckCardRun(taskId, cardId);
  // Only a worktree's branch diff shows every edit: without git it reads as '', and in a
  // direct task it holds only uncommitted changes, so a committed edit would not show.
  const dated = task.gitIsolation === 'worktree';
  const covered =
    dated &&
    ranCommand.get(runKey(taskId, cardId)) === `${invokedMode(card)}\n${check.command}` &&
    task.cards?.[cardId]?.fingerprint === diffFingerprint(diff) &&
    !run.changed &&
    !run.error;
  if (covered || run.running) return;
  await runCheck(taskId, cardId, { askedByUser: false, diff });
}

function checkCardsFor(taskId: string, triggers: readonly CheckTrigger[]): string[] {
  const task = store.tasks[taskId];
  if (!task) return [];
  return enabledCards(task.projectId).flatMap((card) =>
    card.source.kind === 'check' && triggers.includes(card.source.trigger) ? [card.id] : [],
  );
}

/** When Finish opens: cards set to run then, and those that run after each turn as well. */
export async function runFinishCheckCards(taskId: string): Promise<void> {
  const ids = checkCardsFor(taskId, ['finish', 'after-turn']);
  await Promise.all(ids.map((cardId) => runUnlessCurrent(taskId, cardId, 'finish')));
}

/** After a settled turn, from the diff the fingerprint tracker read for it. */
export async function runAfterTurnCheckCards(taskId: string, rawDiff?: string): Promise<void> {
  const ids = checkCardsFor(taskId, ['after-turn']);
  await Promise.all(ids.map((cardId) => runUnlessCurrent(taskId, cardId, 'after-turn', rawDiff)));
}
