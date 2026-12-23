// The finished tasks above Project chat's prompt box: what each came to and the step that
// lands it, so the user merges from the chat instead of opening task after task. Merge is
// the Finish card's own (`finish-request-action.ts`); nothing here merges by itself.

import './TaskSuggestionCards.css';
import './project-chat.css';
import { createMemo, createSignal, For, onCleanup, Show, untrack, type Accessor } from 'solid-js';
import { openThread } from '../store/agent-threads';
import { store } from '../store/core';
import { finishedTasks } from '../store/finished-tasks';
import { setPendingAction } from '../store/focus';
import { hasOwnPrs, taskLeadPr } from '../store/task-prs';
import { taskPrBoardStatus } from '../store/taskStatus';
import { hideFinishedTurn } from '../store/tasks';
import type { Task } from '../store/types';
import { CANCEL_MERGE_TITLE, createFinishAction } from './finish-request-action';
import { FinishNote } from './FinishRequestCard';
import { StableLabel } from './StableLabel';
import { boardCheck, boardTaskState } from './task-board-lanes';
import { stateLabel } from './board/task-state';

export interface FinishedRows {
  /** The tasks that wait for the user now. */
  listed: Accessor<Task[]>;
  /** The rows shown, which stand still while held. */
  rows: Accessor<Task[]>;
  hold: (on: boolean) => void;
}

/**
 * The list and its rows. Under the pointer the rows stand still, so a task that lands or
 * finishes just then never puts another task's Merge in the click's way.
 */
export function createFinishedRows(projectId: string): FinishedRows {
  const [held, setHeld] = createSignal(false);
  const listed = createMemo(() => finishedTasks(projectId), [], {
    equals: (a, b) => a.length === b.length && a.every((task, i) => task === b[i]),
  });
  const rows = createMemo<Task[]>((shown) => (held() ? shown : listed()), []);
  return { listed, rows, hold: setHeld };
}

/** Whether Finish has something to do for the task: changes, or a pull request of its own. */
function canFinish(task: Task): boolean {
  const git = store.taskGitStatus[task.id];
  return (
    task.gitIsolation === 'worktree' &&
    (hasOwnPrs(task) || !!git?.has_committed_changes || !!git?.has_uncommitted_changes)
  );
}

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
  const openFinish = () => {
    // The dialog opens in the task's panel.
    openThread(id);
    setPendingAction({ type: 'finish', taskId: id });
  };
  const action = createFinishAction(() => props.task, openFinish);
  const run = async () => {
    if (!action.request()) return openFinish();
    await action.run();
    // A merged pull request whose task could not close asks about it in the task's panel.
    if (store.pendingAction?.taskId === id) openThread(id);
  };
  // What the row said while the task still waited, for a row that only keeps its place.
  const last = createMemo<{ merging: boolean; step: string; busy: boolean }>(
    (before) =>
      props.waits
        ? {
            merging: action.runtime().merging === true,
            step: action.request() ? action.label() : canFinish(props.task) ? 'Open Finish' : '',
            busy: action.request() !== undefined && !action.enabled(),
          }
        : before,
    { merging: false, step: '', busy: false },
  );
  /** Where the task stands, in a few words. */
  const standing = () => {
    if (!props.waits) {
      if (last().merging) return 'Merged';
      return id in store.tasks ? stateLabel(props.task, boardTaskState(props.task)) : 'Closed';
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
          {(step) => (
            <button
              type="button"
              class="task-suggestion-start finish-request-primary"
              aria-label={`${step()}: ${props.task.name}`}
              disabled={!props.waits || last().busy}
              onClick={() => void run()}
            >
              {step()}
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

export function FinishedTasks(props: { list: FinishedRows }) {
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
