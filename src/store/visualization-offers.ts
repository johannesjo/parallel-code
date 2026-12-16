/**
 * The renderer side of `visualization_save`: a page an agent offers waits on
 * its task until the user adds it to Visualizations or dismisses it. See
 * docs/visualizations.md.
 */

import { createSignal } from 'solid-js';
import {
  parseVisualizationOffer,
  VISUALIZATION_LIMITS,
  type VisualizationOffer,
  type VisualizationOfferResult,
} from '../../electron/shared/visualization';
import { isHiddenAgentTaskId } from '../documents/task-id';
import { isBuiltInName } from '../viz/built-in';
import { store } from './core';
import { saveVisualization } from './visualizations';

export interface WaitingVisualization extends VisualizationOffer {
  taskId: string;
}

// Kept out of the store: the store is saved whole on every change, and a page can be 250 KB.
const [offers, setOffers] = createSignal<readonly WaitingVisualization[]>([]);

/** The page a task's agent offers, if one waits for the user. */
export function visualizationOffer(taskId: string): WaitingVisualization | undefined {
  return offers().find((offer) => offer.taskId === taskId);
}

/** Handles an agent's `visualization_save` call for its own task: one offer per task. */
export function offerVisualization(taskId: string, input: unknown): VisualizationOfferResult {
  const { name, html } = parseVisualizationOffer(input);
  const task = Object.hasOwn(store.tasks, taskId) ? store.tasks[taskId] : undefined;
  if (!task || task.closingStatus || isHiddenAgentTaskId(taskId))
    throw new Error('Task not available.');
  // The name is all the question about acting on agents shows of a page.
  if (isBuiltInName(name))
    throw new Error(`"${name}" is the name of a built-in visualization. Choose another name.`);
  if (!offerReplaces({ name, html }) && store.visualizations.length >= VISUALIZATION_LIMITS.pages)
    throw new Error(
      `The user already keeps ${VISUALIZATION_LIMITS.pages} visualizations. Ask them to remove one, or save under the name of one to replace it.`,
    );
  // A closed task's offer goes with the next one, so no more wait than there are tasks.
  setOffers((list) => [
    ...list.filter((offer) => offer.taskId !== taskId && Object.hasOwn(store.tasks, offer.taskId)),
    { taskId, name, html },
  ]);
  return {
    status: 'waiting',
    name,
    message:
      'Nothing was added yet. The user sees the page on this task and adds it to Visualizations, or dismisses it; you are not told which. ' +
      'Calling again replaces the waiting page with the new version. A restart of the app drops it.',
  };
}

/** Whether adding the offer would replace a page of the user's, as of now. */
export function offerReplaces(offer: VisualizationOffer): boolean {
  return store.visualizations.some((page) => page.name === offer.name);
}

/**
 * Adds the page a task offers, or drops it. Returns the added page's id;
 * throws a message meant for the user when it cannot be kept, and keeps the
 * offer then, so the user can make room and add it after all.
 */
export function answerVisualizationOffer(taskId: string, add: boolean): string | undefined {
  const offer = visualizationOffer(taskId);
  const id = offer && add ? saveVisualization(offer.name, offer.html) : undefined;
  setOffers((list) => list.filter((entry) => entry.taskId !== taskId));
  return id;
}
