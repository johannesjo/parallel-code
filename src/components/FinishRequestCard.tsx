import './TaskSuggestionCards.css';
import { createSignal, Show } from 'solid-js';
import { store } from '../store/core';
import {
  finishClock,
  finishRequest,
  finishRuntime,
  finishView,
  type FinishView,
} from '../store/finish-request-state';
import { dismissFinishRequest, setFinishAutoMerge } from '../store/finish-requests';
import { setPendingAction } from '../store/focus';
import { isLandedTaskState } from '../store/landing';
import { showNotification } from '../store/notification';
import { reviewHold } from '../store/pr-landing';
import { taskPrUrl, taskPrs } from '../store/task-prs';
import { isTaskWorking } from '../store/taskStatus';
import { sendPrompt } from '../store/tasks';
import type { Task } from '../store/types';
import { buildMergeConflictPrompt } from '../lib/github-prompts';
import { errMessage } from '../lib/log';
import { canSetAside } from '../lib/merge-target';
import { ago } from '../lib/readiness-line';
import { keepTimesSentence } from '../lib/rebase-prompt';
import { parseGitHubUrl } from '../lib/github-url';
import { LinkBadge } from './board/TaskStatus';
import { mergeFinishRequest } from './finish-request-merge';
import { AlertIcon } from './icons';
import { oneClickPrStep } from './one-click-pr';
import { openProjectFolder } from './open-folder';

/** Asks the agent to clear the conflicts that stop the merge, then to ask again. */
async function conflictPrompt(
  task: Task,
  note: string | undefined,
  prUrl: string | undefined,
): Promise<string> {
  const again = 'Then call request_finish again.';
  const number = Number(prUrl && parseGitHubUrl(prUrl)?.number);
  // A pushed branch takes the base in by a merge commit; a rebase would need a force push.
  if (prUrl && number) return `${buildMergeConflictPrompt({ number, url: prUrl })}\n${again}`;
  // The agent needs the conflict, not how the merge was started.
  const why = note?.replace(/^Automatic merge stopped: /, '') ?? 'The merge stopped on conflicts.';
  // The card's status line has no full stop; a merge's note does.
  const sentence = /[.!?]$/.test(why) ? why : `${why}.`;
  const base = task.baseBranch ?? 'the base branch';
  const rebase = `Rebase this branch on ${base}, resolve the conflicts, run the checks, and commit.`;
  const keepTimes = await keepTimesSentence(task.worktreePath, task.baseBranch);
  return [sentence, rebase, keepTimes, again].filter(Boolean).join(' ');
}

/** Why an approved merge whose checks passed still waits, beside the status. */
const REVIEW_NOTES: Record<NonNullable<ReturnType<typeof reviewHold>>, string> = {
  open: ' · waiting until review comments are settled',
  'gave-up': ' · reviews open, so Merge needs your click',
  unread: ' · checking for open review comments first',
};

/** The card's heading: where the request stands, so a blocked one never reads as ready. */
const HEADINGS: Record<FinishView['kind'], string> = {
  ready: 'Ready to merge',
  waiting: 'Waiting to merge',
  blocked: 'Needs your decision',
  failed: 'Checks failed',
  stale: 'Out of date',
  merging: 'Merging',
  merged: 'Merged',
};

const issues = (numbers: readonly number[]) => numbers.map((n) => `#${n}`).join(', ');

/**
 * The agent's `request_finish` for this task: Merge once its checks pass,
 * "Merge when ready" while they run, or the Finish dialog when something needs
 * a decision. Dismiss merges nothing.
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
  /** The pull request the merge goes through; undefined merges locally. */
  const mergePr = () => {
    const number = view()?.prNumber;
    const url = number && taskPrUrl(props.task);
    return url ? { number, url } : undefined;
  };
  // Found before merging, or by a merge that stopped on them: merging again would stop
  // on the same conflicts until the branch takes the base in.
  const conflicted = () => runtime().conflicts === true || view()?.conflicts === true;
  // Prompted after it asked (e.g. Ask to fix) and at work again: the request
  // describes code it is changing. Its own turn, still running when it asked,
  // predates the request and does not count.
  const reworking = () => {
    const inputAt = Date.parse(props.task.lastInputAt ?? '');
    const requestedAt = request()?.requestedAt ?? Infinity;
    return inputAt > requestedAt && isTaskWorking(props.task.id);
  };
  // Blocked, stale, failed and conflicted requests need the dialog; the button keeps its place.
  // So does one whose agent works again: no one-click merge, yet a stuck agent can't block it.
  const needsDialog = () =>
    reworking() || conflicted() || ['blocked', 'stale', 'failed'].includes(view()?.kind ?? '');
  // While checks run, the click approves merging once they pass, as GitHub's auto-merge does.
  const waiting = () => view()?.kind === 'waiting';
  // Without motion, checks that take minutes look stuck.
  const working = () =>
    !reworking() &&
    !view()?.queued &&
    (waiting() || view()?.kind === 'merging' || view()?.confirming === true);
  // A local merge waits only on verify, so only then does the status name what started.
  const verifyAge = () =>
    working() && waiting() && !view()?.prNumber
      ? ago(props.task.verificationRun?.startedAt, finishClock())
      : '';
  // A running merge stays unclickable even when its agent works again.
  const enabled = () =>
    view()?.kind !== 'merging' &&
    (needsDialog() || view()?.kind === 'ready' || (waiting() && !request()?.userApproved));
  // Uncommitted changes that stopped a local merge; a request in any other state has its own next step.
  const target = () =>
    ['ready', 'merging'].includes(view()?.kind ?? '') && !needsDialog() && !view()?.prNumber
      ? runtime().target
      : undefined;
  const setsAside = () => {
    const changes = target();
    return changes !== undefined && canSetAside(changes);
  };
  const label = () => {
    if (view()?.kind === 'merging') return 'Merging…';
    if (needsDialog()) return 'Open Finish';
    if (target()) return setsAside() ? 'Set aside and merge' : 'Try again';
    return waiting() ? 'Merge when ready' : 'Merge';
  };
  /** What reviewers hold an approved merge for; a click on Merge goes ahead regardless. */
  const heldFor = () =>
    request()?.userApproved && view()?.kind === 'ready' && !view()?.needsClick
      ? reviewHold(props.task)
      : undefined;
  // Close in length to each other, so the status line keeps its height as they swap.
  const approvalNote = () => {
    if (view()?.needsClick) return ' · no CI to wait for, so Merge needs your click';
    const held = heldFor();
    if (held) return REVIEW_NOTES[held];
    if (view()?.confirming) return ' · confirming before merging, as you asked';
    return ' · merges by itself once ready, as you asked';
  };
  // A stopped or queued merge leaves a note (which says which); the request's own state would read as ready.
  const heading = () => {
    if (reworking()) return 'Working again';
    if (runtime().note) return 'Not merged yet';
    return HEADINGS[heldFor() === 'open' ? 'waiting' : (view()?.kind ?? 'ready')];
  };
  // Says what the Open Finish button leads to; a conflict's note and button already do.
  const next = () => (needsDialog() && !conflicted() && !reworking() ? (view()?.next ?? '') : '');
  // A merge stopped on conflicts failed too; a queued one did not.
  const mergeFailed = () => runtime().failed === true || runtime().conflicts === true;
  // Once its agent works on it again, a stopped merge is history, not an alarm.
  const alarming = () => mergeFailed() && !reworking();
  const [asking, setAsking] = createSignal(false);
  // The agent rebases and asks again; its new commit turns this request stale.
  const askAgent = async () => {
    const agentId = props.task.agentIds[0];
    if (!agentId) return;
    // The conflict's own words: a note from a merge that failed for another reason misleads.
    const why = runtime().conflicts ? runtime().note : view()?.text;
    setAsking(true);
    try {
      const prompt = await conflictPrompt(props.task, why, mergePr()?.url);
      await sendPrompt(props.task.id, agentId, prompt);
      showNotification(`Asked ${agentName()} to resolve the conflicts.`);
    } catch (err) {
      showNotification(`Could not ask ${agentName()}: ${errMessage(err)}`);
    } finally {
      setAsking(false);
    }
  };
  // A review route besides merging; gone once the task has a PR, which the merge then goes through.
  const canCreatePr = () =>
    props.task.gitIsolation === 'worktree' &&
    !isLandedTaskState(props.task.landingState) &&
    taskPrs(props.task).length === 0;
  const creatingPr = () => !!oneClickPrStep(props.task.id);
  // A PR asks for review first, so an earlier "Merge when ready" must not merge it once green.
  const createPr = () => {
    if (request()?.userApproved) setFinishAutoMerge(props.task.id, false);
    setPendingAction({ type: 'create-pr', taskId: props.task.id });
  };
  const primary = () => {
    if (needsDialog()) setPendingAction({ type: 'finish', taskId: props.task.id });
    else if (waiting()) setFinishAutoMerge(props.task.id, true);
    else if (setsAside()) void mergeFinishRequest(props.task.id, { setAside: true });
    else void mergeFinishRequest(props.task.id);
  };

  return (
    <Show when={request()}>
      {(req) => (
        <section class="task-suggestions finish-requests" aria-label="Finish request">
          <article
            class="task-suggestion finish-request"
            aria-label={`${heading()}: ${props.task.branchName}`}
          >
            {/* Only the status sits beside the buttons; what follows has the card's full width. */}
            <div class="finish-request-head">
              <div class="task-suggestion-label">{heading()}</div>
              <Show when={mergePr()}>
                {(pr) => <LinkBadge url={pr().url} kind="pr" text={`PR #${pr().number}`} />}
              </Show>
              <div
                class="task-suggestion-title"
                classList={{
                  'finish-request-conflict': view()?.conflicts === true && !reworking(),
                }}
              >
                <span role="status">
                  <Show when={working()}>
                    <span class="inline-spinner finish-request-spinner" aria-hidden="true" />
                  </Show>
                  <Show when={reworking()} fallback={view()?.text}>
                    {agentName()} is working on this task again; it asks to finish again when done
                  </Show>
                  <Show when={req().userApproved}>{approvalNote()}</Show>
                </span>
                {/* Outside the live region, or it is re-announced every minute. */}
                <Show when={verifyAge()}>
                  {(age) => <span class="finish-request-age"> · started {age()}</span>}
                </Show>
              </div>
            </div>
            <div class="finish-request-details">
              {/* Right under the status: a failed merge is what the user needs to read next. */}
              <Show when={runtime().note}>
                {(note) => (
                  <p
                    class="task-suggestion-tldr"
                    classList={{
                      'finish-request-failure': alarming(),
                      'finish-request-conflict': runtime().conflicts === true && !reworking(),
                    }}
                    role={alarming() ? 'alert' : 'status'}
                  >
                    <Show when={alarming()}>
                      <AlertIcon size={13} />
                    </Show>
                    {note()}
                  </p>
                )}
              </Show>
              <p class="task-suggestion-tldr">
                {next()} {agentName()} asked to merge {route()} at commit{' '}
                {req().headSha.slice(0, 7)}.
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
            </div>
            <div class="task-suggestion-actions">
              <button
                type="button"
                class="task-suggestion-start finish-request-primary"
                disabled={!enabled()}
                onClick={primary}
              >
                {label()}
              </button>
              {/* Gone once the agent's new commit turns the request stale. */}
              <Show
                when={conflicted() && view()?.kind !== 'stale' && props.task.agentIds.length > 0}
              >
                <button
                  type="button"
                  class="finish-request-ask"
                  disabled={asking() || reworking()}
                  onClick={() => void askAgent()}
                >
                  Ask {agentName()} to fix
                </button>
              </Show>
              <Show when={target()}>
                {(changes) => (
                  <button
                    type="button"
                    title={`Open ${changes().path}, which has the uncommitted changes`}
                    onClick={() => openProjectFolder(changes().path)}
                  >
                    Open folder
                  </button>
                )}
              </Show>
              <Show when={canCreatePr()}>
                <button
                  type="button"
                  class="finish-request-create-pr"
                  title="Push, draft a description and open a draft pull request instead of merging now"
                  disabled={creatingPr() || runtime().merging}
                  // Through the task panel, which opens Finish instead if it holds a PR being written.
                  onClick={createPr}
                >
                  {creatingPr() ? 'Creating PR…' : 'Create PR'}
                </button>
              </Show>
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
                <button type="button" onClick={() => setFinishAutoMerge(props.task.id, false)}>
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
