/**
 * Starts the suggested tasks the user set to start when their task is done
 * (`TaskSuggestionCards.tsx`). Lives with the components for the card's notices.
 */

import { createEffect, createRoot, untrack } from 'solid-js';
import { errMessage } from '../lib/log';
import { store } from '../store/core';
import { isTaskDone } from '../store/task-done';
import {
  isTaskSuggestionInHand,
  setStartWhenDone,
  startTaskSuggestion,
  suggestionsStartingWhenDone,
} from '../store/task-suggestions';
import { announceStart } from './TaskSuggestionCards';

/** Starts it; a failure says where the suggestion went, as its card may be gone. */
async function startWaiting(taskId: string, suggestionId: string): Promise<string> {
  try {
    const starting = startTaskSuggestion(taskId, suggestionId);
    // Its one try: a failed one would start again and again, as the task stays done.
    setStartWhenDone(taskId, suggestionId, false);
    return await starting;
  } catch (error) {
    const task = store.tasks[taskId];
    if (task && task.closingStatus !== 'removing') throw error;
    throw new Error(`${errMessage(error)} It is kept as an idea on the board.`);
  }
}

/** Runs until the returned function is called; start it once the saved tasks are restored. */
export function startWhenDoneRunner(): () => void {
  return createRoot((dispose) => {
    createEffect(() => {
      for (const task of Object.values(store.tasks)) {
        if (!task) continue;
        // One the user is starting already is left to them.
        const waiting = suggestionsStartingWhenDone(task).filter(
          (s) => !isTaskSuggestionInHand(s.id),
        );
        if (waiting.length === 0 || !isTaskDone(task)) continue;
        untrack(() => {
          for (const { id, title } of waiting) void announceStart(title, startWaiting(task.id, id));
        });
      }
    });
    return dispose;
  });
}
