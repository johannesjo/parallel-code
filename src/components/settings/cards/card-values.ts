/** What the card on the editor's stage says: a task's own values, with samples where it has none. */

import { createSignal, untrack } from 'solid-js';
import { unwrap } from 'solid-js/store';
import { readCard, valueFor } from '../../../lib/card-display';
import { sampleValue } from '../../../lib/card-gallery';
import type { SlotDefinition, SlotValue } from '../../../lib/card-slots';
import type { CardDefinition, CardValues } from '../../../lib/cards';
import { formatRelativeAge } from '../../../lib/relativeAge';
import { cardTaskState, store } from '../../../store/store';

/** Stands for the sample values, which no task holds. */
export const SAMPLE = '';
// Samples are a minute old: a ticking clock would only distract while editing.
const SAMPLE_AGE = formatRelativeAge(0, 60_000);

interface TaskValues {
  taskId: string;
  name: string;
  values: CardValues;
}

/** The tasks holding values for the card: the one the user is on, then the newest first. */
function tasksWithValues(cardId: string): TaskValues[] {
  return Object.values(store.tasks)
    .flatMap((task) => {
      const values = cardTaskState(task).cards?.[cardId];
      return values
        ? [{ taskId: task.id, name: task.name, values: structuredClone(unwrap(values)) }]
        : [];
    })
    .sort((a, b) => {
      const active = (entry: TaskValues) => (entry.taskId === store.activeTaskId ? 1 : 0);
      return active(b) - active(a) || b.values.at - a.values.at;
    });
}

/**
 * Read once as the editor opens, so an agent at work does not change the card under the user's hand.
 * `sampled` holds while a layout is only proposed: no task has values for it, whatever its slot ids.
 */
export function createStageValues(cardId: string, sampled: () => boolean) {
  const openedAt = Date.now();
  const tasks = untrack(() => tasksWithValues(cardId));
  const [taskId, setTaskId] = createSignal(tasks[0]?.taskId ?? SAMPLE);
  const own = () =>
    sampled() ? undefined : tasks.find((entry) => entry.taskId === taskId())?.values;
  return {
    tasks,
    taskId,
    setTaskId,
    /** Whether the task has nothing for the slot, so a sample stands in. */
    isSample: (slot: SlotDefinition) => !!own() && !valueFor(slot, own()),
    value: (slot: SlotDefinition): SlotValue => valueFor(slot, own()) ?? sampleValue(slot),
    /** Who filled it, as a task names them. */
    source: (card: CardDefinition) => {
      const values = own();
      return readCard(card, values ? { cards: { [cardId]: values } } : {}, store.briefModel).source;
    },
    age: () => {
      const at = own()?.at;
      return at === undefined ? SAMPLE_AGE : formatRelativeAge(at, openedAt);
    },
  };
}
