import './TaskSuggestionCards.css';
import { Show } from 'solid-js';
import { store } from '../store/core';
import { approveMergeRequest, dismissMergeRequest, mergeRequest } from '../store/merge-requests';
import type { Task } from '../store/types';

/**
 * A merge this task's agent asked for through `request_merge`. Merge does what the
 * Finish dialog's Merge does; Dismiss merges nothing. A failure stays on the card.
 */
export function MergeRequestCard(props: { task: Task }) {
  const request = () => mergeRequest(props.task.id);
  const agentName = () => {
    const agentId = props.task.agentIds[0];
    return (agentId && store.agents[agentId]?.def.name) || 'Its agent';
  };

  return (
    <Show when={request()}>
      {(req) => (
        <section class="task-suggestions" aria-label="Merge request">
          <article class="task-suggestion" aria-label={`Merge requested: ${props.task.branchName}`}>
            <div class="task-suggestion-label">Merge request</div>
            <div class="task-suggestion-title">{props.task.branchName}</div>
            <p class="task-suggestion-tldr">
              {agentName()} asks to merge commit {req().headSha.slice(0, 7)} into{' '}
              {props.task.baseBranch ?? 'the base branch'}.
              <Show when={req().phase === 'verifying'}>
                {' '}
                Merges automatically once the verify command passes.
              </Show>
              <Show when={req().note}>{(note) => <> {note()}</>}</Show>
            </p>
            <div class="task-suggestion-actions">
              {/* Shown while verifying too, so the row does not move when verify fails. */}
              <button
                type="button"
                class="task-suggestion-start"
                disabled={req().phase !== 'waiting'}
                onClick={() => void approveMergeRequest(props.task.id)}
              >
                {req().phase === 'merging' ? 'Merging…' : 'Merge'}
              </button>
              <button
                type="button"
                class="task-suggestion-dismiss"
                disabled={req().phase === 'merging'}
                onClick={() => dismissMergeRequest(props.task.id)}
              >
                Dismiss
              </button>
            </div>
          </article>
        </section>
      )}
    </Show>
  );
}
