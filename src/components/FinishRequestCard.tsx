import './TaskSuggestionCards.css';
import { Show } from 'solid-js';
import { store } from '../store/core';
import { finishRequest, finishRuntime, finishView } from '../store/finish-request-state';
import { cancelFinishAutoMerge, dismissFinishRequest } from '../store/finish-requests';
import { setPendingAction } from '../store/focus';
import type { Task } from '../store/types';
import { mergeFinishRequest } from './finish-request-merge';

const issues = (numbers: readonly number[]) => numbers.map((n) => `#${n}`).join(', ');

/**
 * The agent's `request_finish` for this task: Merge once its checks pass, or
 * the Finish dialog when something needs a decision. Dismiss merges nothing.
 */
export function FinishRequestCard(props: { task: Task }) {
  const request = () => finishRequest(props.task.id);
  const view = () => finishView(props.task.id);
  const runtime = () => finishRuntime(props.task.id);
  const agentName = () => {
    const agentId = props.task.agentIds[0];
    return (agentId && store.agents[agentId]?.def.name) || 'Its agent';
  };
  const route = () =>
    view()?.prNumber
      ? `through PR #${view()?.prNumber}`
      : `into ${props.task.baseBranch ?? 'the base branch'}`;
  // Blocked, stale and failed requests need the dialog; the button keeps its place.
  const needsDialog = () => ['blocked', 'stale', 'failed'].includes(view()?.kind ?? '');
  const primary = () => {
    if (needsDialog()) setPendingAction({ type: 'finish', taskId: props.task.id });
    else void mergeFinishRequest(props.task.id);
  };

  return (
    <Show when={request()}>
      {(req) => (
        <section class="task-suggestions" aria-label="Finish request">
          <article class="task-suggestion" aria-label={`Ready to finish: ${props.task.branchName}`}>
            <div class="task-suggestion-label">Ready to finish</div>
            <div class="task-suggestion-title">{props.task.branchName}</div>
            <p class="task-suggestion-tldr">
              {agentName()} says commit {req().headSha.slice(0, 7)} is ready to merge {route()}.
            </p>
            <p class="task-suggestion-tldr" role="status">
              {view()?.text}
              <Show when={req().userApproved}>
                <Show
                  when={view()?.needsClick}
                  fallback={<> · merges by itself once ready, as you asked</>}
                >
                  {' '}
                  · no CI to wait for, so Merge needs your click
                </Show>
              </Show>
              <Show when={runtime().note}>{(note) => <> · {note()}</>}</Show>
            </p>
            <Show when={req().closes.length || req().followUps.length}>
              <p class="task-suggestion-tldr">
                <Show when={req().closes.length}>
                  {view()?.prNumber ? 'Closes ' : 'Close by hand after merging: '}
                  {issues(req().closes)}
                </Show>
                <Show when={req().closes.length && req().followUps.length}> · </Show>
                <Show when={req().followUps.length}>Follow-ups: {issues(req().followUps)}</Show>
              </p>
            </Show>
            <div class="task-suggestion-actions">
              <button
                type="button"
                class="task-suggestion-start"
                disabled={!needsDialog() && view()?.kind !== 'ready'}
                onClick={primary}
              >
                {view()?.kind === 'merging' ? 'Merging…' : needsDialog() ? 'Open Finish' : 'Merge'}
              </button>
              <button
                type="button"
                class="task-suggestion-dismiss"
                disabled={runtime().merging}
                onClick={() => dismissFinishRequest(props.task.id)}
              >
                Dismiss
              </button>
              {/* Last, so the buttons before it stay put when it goes. */}
              <Show when={req().userApproved}>
                <button type="button" onClick={() => cancelFinishAutoMerge(props.task.id)}>
                  Cancel auto-merge
                </button>
              </Show>
            </div>
          </article>
        </section>
      )}
    </Show>
  );
}
