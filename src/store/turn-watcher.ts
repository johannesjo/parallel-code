import { createEffect, createRoot, untrack } from 'solid-js';
import { CONFIDENCE_CARD_ID } from '../../electron/shared/card-publish';
import type { CardDefinition } from '../lib/cards';
import { collectTaskLinks, refreshBranchFacts } from './app-facts';
import { runAfterTurnCheckCards } from './card-checks';
import { runAfterTurnCards } from './card-models';
import { enabledCards } from './cards';
import { store } from './core';
import { refreshCodeFingerprint } from './task-diff';
import { areTaskAgentsSettled } from './taskStatus';

/** A turn has to stay finished this long before it is read. */
const TURN_SETTLE_MS = 4_000;
/** Terminal heuristics can flicker between busy and idle; never run more often than this. */
const MIN_RUN_INTERVAL_MS = 45_000;
// Gap between first reads of idle tasks tracked at once (launch, or a card
// switched on), so a dozen tasks don't start their git reads together.
const FIRST_READ_STAGGER_MS = 1_000;

/**
 * Whether a card needs the diff read after a turn. Confidence alone does not:
 * with no rating there is nothing to date. Activity and CI come from live state;
 * Links reads only the agent's reply.
 */
function readsDiff(card: CardDefinition): boolean {
  if (card.builtIn) return false;
  return card.source.kind !== 'app' || !['activity', 'ci', 'links'].includes(card.source.fact);
}

const collectsLinks = (card: CardDefinition) =>
  card.source.kind === 'app' && card.source.fact === 'links';

/** Whether the task's diff is read after a turn: for a card that needs it, or a rating that could go out of date. */
function readsTaskDiff(taskId: string): boolean {
  const task = store.tasks[taskId];
  if (!task) return false;
  return !!task.cards?.[CONFIDENCE_CARD_ID] || enabledCards(task.projectId).some(readsDiff);
}

/** Whether the tracker reads the task after a turn: its diff, or the reply's links. */
function isTracked(taskId: string): boolean {
  const task = store.tasks[taskId];
  if (!task) return false;
  return readsTaskDiff(taskId) || enabledCards(task.projectId).some(collectsLinks);
}

/**
 * Refreshes Git facts once the task's agents have settled. A completed turn
 * also starts after-turn cards. The first read of an idle task only refreshes facts.
 */
export function startTurnWatcher(): () => void {
  return createRoot((dispose) => {
    const settled = new Map<string, boolean>();
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    const lastRun = new Map<string, number>();

    function clearTimer(taskId: string): void {
      const timer = timers.get(taskId);
      if (timer !== undefined) clearTimeout(timer);
      timers.delete(taskId);
    }

    /** `turnEnded` is false for the first read of a task that was idle: no model call then. */
    function schedule(taskId: string, turnEnded: boolean, extraDelay = 0): void {
      clearTimer(taskId);
      const sinceLast = Date.now() - (lastRun.get(taskId) ?? 0);
      const delay = Math.max(TURN_SETTLE_MS, MIN_RUN_INTERVAL_MS - sinceLast) + extraDelay;
      timers.set(
        taskId,
        setTimeout(() => {
          timers.delete(taskId);
          if (!areTaskAgentsSettled(taskId)) return;
          lastRun.set(taskId, Date.now());
          // Also on the first read of an idle task: its last reply may hold links already.
          void collectTaskLinks(taskId);
          // Links alone costs no git read.
          if (!readsTaskDiff(taskId)) return;
          void refreshCodeFingerprint(taskId).then((rawDiff) => {
            if (!turnEnded || !areTaskAgentsSettled(taskId)) return;
            runAfterTurnCards(taskId, rawDiff);
            void runAfterTurnCheckCards(taskId, rawDiff);
          });
          void refreshBranchFacts(taskId);
        }, delay),
      );
    }

    function forget(taskId: string): void {
      settled.delete(taskId);
      clearTimer(taskId);
    }

    createEffect(() => {
      const ids = new Set(store.taskOrder);
      let firstReads = 0;
      for (const taskId of ids) {
        // Forget it, so turning a card on later counts as newly tracked.
        if (!isTracked(taskId)) {
          untrack(() => forget(taskId));
          continue;
        }
        const now = areTaskAgentsSettled(taskId);
        const before = settled.get(taskId);
        settled.set(taskId, now);
        // A task newly tracked while idle is read once, so its cards need not wait for a turn.
        if (!now) clearTimer(taskId);
        else if (before === false) schedule(taskId, true);
        else if (before === undefined)
          schedule(taskId, false, firstReads++ * FIRST_READ_STAGGER_MS);
      }
      for (const taskId of [...settled.keys(), ...timers.keys()]) {
        if (ids.has(taskId)) continue;
        forget(taskId);
        lastRun.delete(taskId);
      }
    });

    return () => {
      for (const taskId of [...timers.keys()]) clearTimer(taskId);
      dispose();
    };
  });
}
