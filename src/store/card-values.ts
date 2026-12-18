import { produce } from 'solid-js/store';
import { cardItemKey, mergeRunValues, type CardItem } from '../lib/card-slots';
import { CARD_LIMITS, type CardDefinition, type CardValues } from '../lib/cards';
import { setStore, store } from './core';
import type { Task } from './types';

// shortcut: prompt history keeps the newest 100, so tags stop at 100 — a turn counter on the task if long tasks need it
function currentTurn(task: Task): number {
  return Math.max(1, task.promptHistory?.length ?? 0);
}

/**
 * Stores one run's values for a card on a task, whoever filled it: add-up
 * item slots keep the earlier items and gain the run's new ones; every other
 * slot is replaced.
 */
export function storeCardRun(taskId: string, card: CardDefinition, run: CardValues): void {
  const task = store.tasks[taskId];
  if (!task) return;
  const removed = task.cards?.[card.id]?.removed;
  const values = mergeRunValues(
    card.slots,
    task.cards?.[card.id]?.values,
    run.values,
    { turn: currentTurn(task), at: run.at },
    removed,
  );
  setStore(
    produce((s) => {
      const target = s.tasks[taskId];
      if (target)
        target.cards = {
          ...target.cards,
          [card.id]: { ...run, values, ...(removed && { removed }) },
        };
    }),
  );
}

/**
 * Takes one item out of a card's item list, and keeps it out: a later run
 * that names it again, such as re-reading the same reply, skips it.
 */
export function removeCardItem(
  taskId: string,
  cardId: string,
  slotId: string,
  item: CardItem,
): void {
  const stored = store.tasks[taskId]?.cards?.[cardId];
  const value = stored?.values[slotId];
  if (!stored || value?.type !== 'items') return;
  const key = cardItemKey(item);
  const items = value.items.filter((other) => cardItemKey(other) !== key);
  const removed = [...(stored.removed ?? []).filter((k) => k !== key), key].slice(
    -CARD_LIMITS.removed,
  );
  setStore('tasks', taskId, 'cards', cardId, {
    ...stored,
    values: { ...stored.values, [slotId]: { type: 'items', items } },
    removed,
  });
}
