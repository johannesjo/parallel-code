import { For, Show, createMemo } from 'solid-js';
import {
  cancelDocumentRun,
  candidateLogKey,
  documentStore,
  openDocumentCompare,
  runsAwaitingReview,
} from './store';
import { openCandidateOutput } from './workspace-ui';
import { RejectRunButton } from './RejectRunConfirm';
import type { DocumentCandidateRecord, DocumentRunRecord } from './types';
import { DiffIcon } from '../components/icons';

function candidateState(c: DocumentCandidateRecord): string {
  if (c.status === 'running') return 'working…';
  if (c.status === 'done') return c.commitSha ? 'proposal ready' : 'no changes';
  if (c.status === 'failed') return 'failed';
  if (c.status === 'cancelled') return 'cancelled';
  return 'interrupted';
}

/** A run still working, or one that ended without a proposal; each candidate opens its output. */
function RunRow(props: { run: DocumentRunRecord }) {
  return (
    <div class="docws-decision-run">
      <div class="docws-decision">
        <span class="docws-decision-text" title={props.run.instruction}>
          {props.run.instruction}
        </span>
        <Show
          when={props.run.status === 'running'}
          fallback={<RejectRunButton run={props.run} label="Dismiss" />}
        >
          <button
            type="button"
            class="docws-btn docws-btn-sm"
            onClick={() => void cancelDocumentRun(props.run.id)}
          >
            Cancel
          </button>
        </Show>
      </div>
      <For each={props.run.candidates}>
        {(candidate) => {
          const tail = () =>
            (documentStore.logs[candidateLogKey(props.run.id, candidate.id)] ?? []).at(-1);
          return (
            <>
              <button
                type="button"
                class="docws-candidate-main"
                aria-label={`View output for proposal ${candidate.label}`}
                onClick={() =>
                  openCandidateOutput({ runId: props.run.id, candidateId: candidate.id })
                }
              >
                <span class="docws-candidate-head">
                  <span class={`docws-dot docws-dot-${candidate.status}`} />
                  <span class="docws-candidate-label">{candidate.label}</span>
                  <span>{candidate.agentName}</span>
                  <span class="docws-candidate-state">{candidateState(candidate)}</span>
                </span>
                <Show when={candidate.status === 'running' && tail()}>
                  <span class="docws-run-meta">{tail()}</span>
                </Show>
              </button>
              <Show when={candidate.status !== 'running' && candidate.error}>
                <div class="docws-error">{candidate.error}</div>
              </Show>
            </>
          );
        }}
      </For>
    </div>
  );
}

/**
 * What waits for a decision (finished proposals), ended without one (kept,
 * with why, until dismissed) or is still working, at the top of History.
 * Runs that were accepted or rejected are not listed: an accepted one is a
 * version below.
 */
export function WaitingRuns() {
  const pending = createMemo(() => runsAwaitingReview());
  const runs = () => documentStore.runOrder.map((id) => documentStore.runs[id]).filter(Boolean);
  const running = createMemo(() => runs().filter((r) => r.status === 'running'));
  const withoutProposals = createMemo(() =>
    runs().filter(
      (r) =>
        (r.status === 'finished' || r.status === 'stale') && !r.candidates.some((c) => c.commitSha),
    ),
  );
  return (
    <Show when={pending().length > 0 || withoutProposals().length > 0 || running().length > 0}>
      <div class="docws-decisions" role="region" aria-label="Waiting for you">
        <div class="docws-decisions-title">Waiting for you</div>
        <For each={pending()}>
          {(run) => {
            const proposals = () => run.candidates.filter((c) => c.commitSha).length;
            return (
              <div class="docws-decision">
                <span class="docws-decision-text" title={run.instruction}>
                  {run.instruction}
                </span>
                <button
                  type="button"
                  class="docws-btn docws-btn-sm"
                  onClick={() => openDocumentCompare(run.id)}
                >
                  <DiffIcon size={12} />
                  {proposals() > 1 ? `Compare ${proposals()}` : 'Review'}
                </button>
                <RejectRunButton run={run} label="Reject" />
              </div>
            );
          }}
        </For>
        <For each={withoutProposals()}>{(run) => <RunRow run={run} />}</For>
        <For each={running()}>{(run) => <RunRow run={run} />}</For>
      </div>
    </Show>
  );
}
