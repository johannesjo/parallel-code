import './TaskSuggestionCards.css';
import { createSignal, Show } from 'solid-js';
import { finishClock } from '../store/finish-request-state';
import { dismissFinishRequest, setFinishAutoMerge } from '../store/finish-requests';
import { setPendingAction } from '../store/focus';
import { isLandedTaskState } from '../store/landing';
import { showNotification } from '../store/notification';
import { taskPrUrl, taskPrs } from '../store/task-prs';
import { sendPrompt } from '../store/tasks';
import type { Task } from '../store/types';
import { buildMergeConflictPrompt } from '../lib/github-prompts';
import { errMessage } from '../lib/log';
import { ago } from '../lib/readiness-line';
import { keepTimesSentence } from '../lib/rebase-prompt';
import { parseGitHubUrl } from '../lib/github-url';
import { LinkBadge } from './board/TaskStatus';
import {
  CANCEL_MERGE_TITLE,
  createFinishAction,
  finishAgentName,
  type FinishAction,
} from './finish-request-action';
import { AlertIcon } from './icons';
import { oneClickPrStep } from './one-click-pr';
import { openProjectFolder } from './open-folder';
import { StableLabel } from './StableLabel';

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

const issues = (numbers: readonly number[]) => numbers.map((n) => `#${n}`).join(', ');

/** Why the last merge stopped, or that GitHub only queued it; a failed one is tinted. */
export function FinishNote(props: { action: FinishAction }) {
  return (
    <Show when={props.action.runtime().note}>
      {(note) => (
        <p
          class="task-suggestion-tldr"
          classList={{
            'finish-request-failure': props.action.alarming(),
            'finish-request-conflict':
              props.action.runtime().conflicts === true && !props.action.reworking(),
          }}
          role={props.action.alarming() ? 'alert' : 'status'}
        >
          <Show when={props.action.alarming()}>
            <AlertIcon size={13} />
          </Show>
          {note()}
        </p>
      )}
    </Show>
  );
}

/**
 * The agent's `request_finish` for this task: Merge once its checks pass,
 * "Merge when ready" while they run, or the Finish dialog when something needs
 * a decision, with "Merge anyway" beside it when only a check stands in the way.
 * Dismiss merges nothing; while a local merge runs, Cancel stops it.
 */
export function FinishRequestCard(props: { task: Task }) {
  const action = createFinishAction(
    () => props.task,
    () => setPendingAction({ type: 'finish', taskId: props.task.id }),
  );
  const { request, view, runtime, conflicted, reworking, needsDialog, working, target } = action;
  const agentName = () => finishAgentName(props.task);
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
  // A local merge waits only on verify, so only then does the status name what started.
  const verifyAge = () =>
    working() && action.waiting() && !view()?.prNumber
      ? ago(props.task.verificationRun?.startedAt, finishClock())
      : '';
  // Says what the Open Finish button leads to; a conflict's note and button already do.
  const next = () => (needsDialog() && !conflicted() && !reworking() ? (view()?.next ?? '') : '');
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
      showNotification(`Could not ask ${agentName()}: ${errMessage(err)}`, { tone: 'error' });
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

  return (
    <Show when={request()}>
      {(req) => (
        <section class="task-suggestions finish-requests" aria-label="Finish request">
          <article
            class="task-suggestion finish-request"
            aria-label={`${action.heading()}: ${props.task.branchName}`}
          >
            {/* Only the status sits beside the buttons; what follows has the card's full width. */}
            <div class="finish-request-head">
              <div class="task-suggestion-label">{action.heading()}</div>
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
                  {action.status()}
                </span>
                {/* Outside the live region, or it is re-announced every minute. */}
                <Show when={verifyAge()}>
                  {(age) => <span class="finish-request-age"> · started {age()}</span>}
                </Show>
              </div>
            </div>
            <div class="finish-request-details">
              {/* Right under the status: a failed merge is what the user needs to read next. */}
              <FinishNote action={action} />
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
                disabled={!action.enabled()}
                onClick={() => void action.run()}
              >
                {action.label()}
              </button>
              <Show when={action.offersAnyway()}>
                <button
                  type="button"
                  title="Merge now, although the checks have not passed on this commit"
                  disabled={!action.mergesAnyway()}
                  onClick={() => void action.merge()}
                >
                  {action.anywayLabel()}
                </button>
              </Show>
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
                  disabled={creatingPr() || view()?.kind === 'merging'}
                  // Through the task panel, which opens Finish instead if it holds a PR being written.
                  onClick={createPr}
                >
                  {creatingPr() ? 'Creating PR…' : 'Create PR'}
                </button>
              </Show>
              <button
                type="button"
                class="task-suggestion-dismiss"
                disabled={runtime().merging && !action.cancellable()}
                title={action.cancellable() ? CANCEL_MERGE_TITLE : undefined}
                onClick={() =>
                  action.cancellable() ? action.cancel() : dismissFinishRequest(props.task.id)
                }
              >
                <StableLabel text={action.cancellable() ? 'Cancel' : 'Dismiss'} reserve="Dismiss" />
              </button>
              {/* Last, so the buttons before it stay put when it goes. A merge that runs is
                  past approving; Cancel stops it and takes the approval back. */}
              <Show when={req().userApproved && !action.cancellable()}>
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
