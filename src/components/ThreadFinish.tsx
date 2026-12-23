// Lands a finished task from its row on the project page's Threads view, with the Finish
// card's own button, so the user merges without opening task after task.

import './TaskSuggestionCards.css';
import { Show } from 'solid-js';
import { hasFinished } from '../store/finished-tasks';
import { isLandedTaskState } from '../store/landing';
import { isWorking, type ThreadUpdate } from '../store/project-catch-up';
import { createFinishStep } from './finish-step';
import { FinishNote } from './FinishRequestCard';
import { subtaskWaitLabel } from './task-board-lanes';

/** Whether landing the task is up to the user now, rather than to its agent, subtasks or PR. */
function isFinishable(update: ThreadUpdate, asked: boolean): boolean {
  const { task, group, done } = update;
  if (done || isLandedTaskState(task.landingState)) return false;
  // A working agent is still changing what would be merged.
  if (isWorking(update)) return false;
  // A question comes first, unless it only ends the message of finished work.
  if (group === 'Decisions') return hasFinished(task);
  // One that only left uncommitted changes is not up for review, but finished all the same.
  return asked || hasFinished(task) || (group === 'Ready for review' && !subtaskWaitLabel(task));
}

export function ThreadFinish(props: { update: ThreadUpdate }) {
  const step = createFinishStep(() => props.update.task);
  const { action } = step;
  const asked = () => action.request() !== undefined;
  const label = () => (isFinishable(props.update, asked()) ? step.label() : '');
  const status = () => `${action.heading()} · ${action.status()}`;
  return (
    <Show when={label()}>
      {(text) => (
        <div class="thread-finish">
          <div class="thread-finish-step">
            <button
              type="button"
              classList={{ 'thread-finish-asked': asked() }}
              aria-label={`${text()}: ${props.update.task.name}`}
              disabled={step.busy()}
              onClick={() => void step.run()}
            >
              {text()}
            </button>
            <Show when={asked()}>
              <small
                class="thread-finish-status"
                classList={{ 'finish-request-conflict': action.view()?.conflicts === true }}
                title={status()}
              >
                <Show when={action.working()}>
                  <span class="inline-spinner finish-request-spinner" aria-hidden="true" />
                </Show>
                {status()}
              </small>
            </Show>
          </div>
          <FinishNote action={action} />
        </div>
      )}
    </Show>
  );
}
