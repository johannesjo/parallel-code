// The finished tasks above Project chat's prompt box: what each came to and the step that
// lands it, so the user merges from the chat instead of opening task after task. Merge is
// the Finish card's own (`finish-request-action.ts`); nothing here merges by itself.

import './TaskSuggestionCards.css';
import './project-chat.css';
import { createMemo, For, onCleanup, Show, untrack } from 'solid-js';
import { openThread } from '../store/agent-threads';
import { store } from '../store/core';
import { hasOwnPrs, taskLeadPr } from '../store/task-prs';
import { taskPrBoardStatus } from '../store/taskStatus';
import { hideFinishedTurn } from '../store/tasks';
import type { Task } from '../store/types';
import { CANCEL_MERGE_TITLE } from './finish-request-action';
import { createFinishStep } from './finish-step';
import { FinishNote } from './FinishRequestCard';
import { StableLabel } from './StableLabel';
import { boardCheck, boardTaskState } from './task-board-lanes';
import { stateLabel } from './board/task-state';
import type { HeldRows } from './held-rows';

/** Where a task stands whose agent did not ask to finish. */
function restingStatus(task: Task): string {
  const checking = boardCheck(task)?.label;
  if (checking) return checking;
  const pr = hasOwnPrs(task) ? taskLeadPr(task) : undefined;
  if (pr) return taskPrBoardStatus(task.id, pr.watchId)?.label ?? 'Pull request open';
  const git = store.taskGitStatus[task.id];
  // Not read yet, or no branch of its own to compare.
  if (!git?.refreshedAt || task.gitIsolation !== 'worktree') return '';
  if (git.has_uncommitted_changes) return 'Uncommitted changes';
  return git.has_committed_changes ? 'Ready for review' : 'No changes';
}

function FinishedRow(props: { task: Task; waits: boolean; onHide: () => void }) {
  // A row belongs to one task, which its merge may remove from the store.
  const id = untrack(() => props.task.id);
  const step = createFinishStep(() => props.task);
  const { action } = step;
  // What the row said while the task still waited, for a row that only keeps its place.
  const last = createMemo<{ merging: boolean; step: string; busy: boolean }>(
    (before) =>
      props.waits
        ? {
            merging: action.runtime().merging === true || action.cancellable(),
            step: step.label(),
            busy: step.busy(),
          }
        : before,
    { merging: false, step: '', busy: false },
  );
  /** Where the task stands, in a few words. */
  const standing = () => {
    if (!props.waits) {
      const isOpen = id in store.tasks;
      // A merge that is in has hidden the turn. One that failed leaves the task to its agent,
      // if that works again.
      if (last().merging && (!isOpen || props.task.finishedTurn?.hidden)) return 'Merged';
      return isOpen ? stateLabel(props.task, boardTaskState(props.task)) : 'Closed';
    }
    return action.request() ? action.heading() : restingStatus(props.task);
  };
  /** Why its request stands there; left out where the line has no room to read it. */
  const reason = () =>
    props.waits && action.request() && !last().merging ? ` · ${action.status()}` : '';
  const result = () => props.task.finishedTurn?.result;
  return (
    <li class="finished-task" classList={{ 'finished-task-past': !props.waits }}>
      <div class="finished-task-head">
        <button
          type="button"
          class="project-chat-report-link finished-task-name"
          title={`Open the task ${props.task.name}`}
          disabled={!(id in store.tasks)}
          onClick={() => openThread(id)}
        >
          {props.task.name}
        </button>
        <span
          class="finished-task-status"
          classList={{ 'finish-request-conflict': action.view()?.conflicts === true }}
          title={standing() + reason()}
        >
          <span class="finished-task-standing">
            <Show when={action.working()}>
              <span class="inline-spinner finish-request-spinner" aria-hidden="true" />
            </Show>
            {standing()}
          </span>
          <span class="finished-task-reason">{reason()}</span>
        </span>
      </div>
      <Show when={result()}>
        <p class="task-suggestion-tldr finished-task-result" title={result()}>
          {result()}
        </p>
      </Show>
      <FinishNote action={action} />
      <div class="task-suggestion-actions">
        <Show when={last().step}>
          {(label) => (
            <button
              type="button"
              class="task-suggestion-start finish-request-primary"
              aria-label={`${label()}: ${props.task.name}`}
              disabled={!props.waits || last().busy}
              onClick={() => void step.run()}
            >
              {label()}
            </button>
          )}
        </Show>
        <button
          type="button"
          class="task-suggestion-dismiss"
          aria-label={`${action.cancellable() ? 'Cancel' : 'Hide'}: ${props.task.name}`}
          title={
            action.cancellable() ? CANCEL_MERGE_TITLE : 'Take it off this list; the task stays open'
          }
          disabled={!props.waits || (last().merging && !action.cancellable())}
          onClick={() => (action.cancellable() ? action.cancel() : props.onHide())}
        >
          <StableLabel text={action.cancellable() ? 'Cancel' : 'Hide'} reserve="Cancel" />
        </button>
      </div>
    </li>
  );
}

/** `list`: the tasks that wait for the user now (`finishedTasks`). */
export function FinishedTasks(props: { list: HeldRows<Task> }) {
  // Removing the list from under the pointer, as hiding its last row does, fires no leave.
  onCleanup(() => props.list.hold(false));
  function hide(task: Task): void {
    // Goes at once, also under the pointer; the next move holds the others again.
    props.list.hold(false);
    hideFinishedTurn(task.id);
  }
  return (
    <details class="task-suggestion" aria-label="Finished tasks" open>
      <summary>Finished tasks ({props.list.listed().length})</summary>
      <ul
        class="finished-tasks"
        onPointerMove={() => props.list.hold(true)}
        onPointerLeave={() => props.list.hold(false)}
      >
        <For each={props.list.rows()}>
          {(task) => (
            <FinishedRow
              task={task}
              waits={props.list.listed().includes(task)}
              onHide={() => hide(task)}
            />
          )}
        </For>
      </ul>
    </details>
  );
}
