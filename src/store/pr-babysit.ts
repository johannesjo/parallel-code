/** PR babysitting: sends a task's failing PR checks, merge conflicts and what
 *  trusted reviewers ask for to its agent.
 *  One toggle per task covers all its PRs, since they share the task's agent. */
import { reconcile } from 'solid-js/store';
import { errMessage, warn as logWarn } from '../lib/log';
import { buildMergeConflictPrompt } from '../lib/github-prompts';
import { MAX_FEEDBACK_ROUNDS } from '../lib/pr-feedback';
import {
  MAX_BABYSIT_ATTEMPTS,
  babysitCiWaitReason,
  combinedBabysitChecks,
  isAwaitingFixPush,
  nextBabysitStep,
  type BabysitChecks,
  type PrBabysit,
} from '../lib/pr-babysit';
import { setStore, store } from './core';
import { composerInputBlocker } from './delegation';
import { getPullRequestDetails, loadFailedChecksPrompt } from './github';
import { isLandedTaskState } from './landing';
import { showNotification } from './notification';
import { saveState } from './persistence';
import { getPrChecks } from './pr-checks-state';
import { taskPrsKnown } from './pr-checks';
import {
  hasOpenFeedback,
  loadTrustedFeedback,
  recordFeedbackSent,
  setPrFollowUp,
  type TaskFeedback,
} from './pr-follow-up';
import {
  openTaskPrs,
  prRef,
  taskPrHeads,
  taskPrs,
  taskPrsChecks,
  taskPrsReady,
  toldPrsReady,
} from './task-prs';
import { isAgentIdle, isAgentSettled, worktreeDiffersFromPr } from './taskStatus';
import { AgentInputBusyError, sendPrompt } from './tasks';
import type { Task } from './types';

// shortcut: polling store reads is cheap and CI moves in minutes; an effect
// plus timers for typing holds would only matter if latency did.
const BABYSIT_TICK_MS = 5_000;
// An agent starts a turn within a second or two of Enter; fixing CI takes far longer.
const START_CHECK_MS = 10_000;
// An agent's push usually shows within one 30s PR-checks tick, and any push by
// the 2-minute settled refresh; idle past that with no push means it stopped,
// often on a command it could not run.
const STALL_MS = 6 * 60_000;
// shortcut: reads the reviews again at this pace whether or not something was
// written; have the PR checks watcher report new reviews if the calls add up.
const FEEDBACK_LOOK_MS = 2 * 60_000;
// Checks still running may fail, which then goes in the same turn. Not worth more
// than this wait: a check that needs somebody's approval never finishes by itself.
const RUNNING_CHECKS_LOOK_MS = 30 * 60_000;
const STALLED_STATUS = 'Stuck: checks still fail and no fix was pushed';

export function getPrBabysit(taskId: string): PrBabysit | undefined {
  return store.tasks[taskId]?.prBabysit;
}

/** All of the task's PRs as the one state babysitting follows. */
function babysitChecks(taskId: string): BabysitChecks | undefined {
  const task = store.tasks[taskId];
  if (!task) return undefined;
  const checks = combinedBabysitChecks(taskPrsChecks(task));
  // A merge only ends Babysit once no other PR of the task can still be open.
  return checks?.merged && !taskPrsKnown(task) ? undefined : checks;
}

/** URLs of the task's PRs not known to be merged: the ones Babysit covers. */
export function openTaskPrUrls(task: Task): string[] {
  return openTaskPrs(task).map((pr) => pr.url);
}

/** Whether the task has an open PR for Babysit to watch. */
export function hasOpenTaskPr(taskId: string): boolean {
  const task = store.tasks[taskId];
  return !!task && taskPrsChecks(task).some((checks) => checks !== undefined && !checks.merged);
}

// PRs confirmed as the user's while Babysit is on, by task: a PR's author
// never changes, so a later gh hiccup cannot stop Babysit, and each PR costs
// one lookup. Turning Babysit on checks afresh.
const confirmedPrsByTask = new Map<string, Set<string>>();

/** Why the PR's CI logs must not go to the agent unreviewed; null when they may. */
async function babysitRefusal(taskId: string, prUrl: string): Promise<string | null> {
  if (confirmedPrsByTask.get(taskId)?.has(prUrl)) return null;
  const details = await getPullRequestDetails(prUrl);
  if (details.authoredByViewer === true) {
    const confirmed = confirmedPrsByTask.get(taskId) ?? new Set<string>();
    confirmedPrsByTask.set(taskId, confirmed.add(prUrl));
    return null;
  }
  return details.authoredByViewer === false
    ? 'Babysit is only available for pull requests you opened.'
    : 'Could not confirm you opened this pull request. Is gh signed in?';
}

/**
 * Turns babysitting on for the task's open PRs. Only PRs the signed-in GitHub
 * user opened qualify: their CI logs come from the user's own code, which is
 * what makes sending them unreviewed acceptable. PRs found later are checked
 * before their failures are sent. Returns whether it was turned on.
 */
export async function startPrBabysit(taskId: string): Promise<boolean> {
  const task = store.tasks[taskId];
  const urls = task ? openTaskPrUrls(task) : [];
  if (urls.length === 0) return false;
  confirmedPrsByTask.delete(taskId);
  const refusals = await Promise.all(urls.map((url) => babysitRefusal(taskId, url)));
  const refusal = refusals.find((r) => r !== null);
  if (refusal) {
    showNotification(refusal, { tone: 'error' });
    return false;
  }
  if (!store.tasks[taskId]) return false;
  setPrBabysit(taskId, { attempts: 0 });
  // What the agent was sent before stays sent.
  setPrFollowUp(taskId, { rounds: 0, gaveUpHeads: undefined });
  return true;
}

export function stopPrBabysit(taskId: string): void {
  confirmedPrsByTask.delete(taskId);
  if (getPrBabysit(taskId)) setPrBabysit(taskId, undefined);
}

/** Babysit stops by itself and says why. Nobody follows open reviews from here on, so
 *  it notes them: an approved merge must not pass them. */
function giveUp(taskId: string, why: string): void {
  const task = store.tasks[taskId];
  // Before stopping, since feedback counts as open only while Babysit is on.
  if (task && hasOpenFeedback(task)) setPrFollowUp(taskId, { gaveUpHeads: taskPrHeads(task) });
  stopPrBabysit(taskId);
  showNotification(why, { tone: 'error' });
}

function setPrBabysit(taskId: string, next: PrBabysit | undefined): void {
  // Replace rather than merge, so a reset drops `lastSentSha` and `stalled`
  // cleanly; a plain object would be merged into the stored one.
  setStore('tasks', taskId, 'prBabysit', next === undefined ? undefined : reconcile({ ...next }));
  void saveState();
}

/**
 * True when babysitting cannot move on by itself, so the failing PR is the
 * user's: it stalled, or its agent exited. A crash already reads as a failure;
 * a clean exit would otherwise leave the task waiting on nobody.
 */
export function isPrBabysitStuck(taskId: string): boolean {
  const task = store.tasks[taskId];
  if (!task?.prBabysit) return false;
  if (task.prBabysit.stalled) return true;
  const agentId = task.agentIds[0];
  // Closing stops the agents on purpose.
  return !task.closingStatus && !!agentId && store.agents[agentId]?.status === 'exited';
}

/** Babysit is on and can still act, so the task's failing PRs wait on it. */
export function isPrBabysat(taskId: string): boolean {
  return !!getPrBabysit(taskId) && !isPrBabysitStuck(taskId);
}

/** Why the task's first agent cannot take an automatic prompt now; null when it can. */
export function babysitAgentBlocker(taskId: string): string | null {
  const task = store.tasks[taskId];
  const agentId = task?.agentIds[0];
  const agent = agentId ? store.agents[agentId] : undefined;
  if (!task || !agentId || agent?.status !== 'running') return 'The agent is not running';
  // A paused task holds all automatic input, babysit included.
  if (task.delegationPaused) return 'The task is paused';
  if (task.closingStatus === 'closing' || task.closingStatus === 'removing')
    return 'The task is closing';
  if (isLandedTaskState(task.landingState)) return 'The task has landed';
  if (!isAgentIdle(agentId)) return 'The agent is busy';
  if (!isAgentSettled(agentId)) return 'The agent seems to be waiting for an answer';
  return composerInputBlocker(task, true);
}

function isAgentWorking(taskId: string): boolean {
  const agentId = store.tasks[taskId]?.agentIds[0];
  return !!agentId && store.agents[agentId]?.status === 'running' && !isAgentIdle(agentId);
}

function taskName(taskId: string): string {
  return store.tasks[taskId]?.name ?? 'the task';
}

/** The task's first agent when it can take an automatic prompt now. */
function readyAgentId(taskId: string): string | null {
  return babysitAgentBlocker(taskId) === null ? (store.tasks[taskId]?.agentIds[0] ?? null) : null;
}

/** What babysitting is waiting for, shown on its toggle; null when it is off. */
export function prBabysitStatus(taskId: string): string | null {
  const babysit = getPrBabysit(taskId);
  if (!babysit) return null;
  if (babysit.stalled) return STALLED_STATUS;
  const ciReason = babysitCiWaitReason(babysit, babysitChecks(taskId));
  if (ciReason) return ciReason;
  const blocker = babysitAgentBlocker(taskId);
  return blocker
    ? `Checks failed; waiting: ${blocker}`
    : 'Sending CI failures and conflicts to the agent';
}

/** The failure prompts of the task's failing PRs, or why they must not be sent;
 *  an empty list when none has a failing check to send. A PR whose failing head
 *  is in `sentHeads` was sent already, so the agent is not told twice. */
async function loadFailurePrompts(
  taskId: string,
  sentHeads: ReadonlySet<string>,
): Promise<string[] | { refusal: string }> {
  const task = store.tasks[taskId];
  const failing = task
    ? taskPrs(task).filter((pr) => {
        const checks = getPrChecks(pr.watchId);
        if (checks?.overall !== 'failure' || checks.merged) return false;
        return !checks.headSha || !sentHeads.has(checks.headSha);
      })
    : [];
  const prompts: string[] = [];
  for (const pr of failing) {
    const ref = prRef(pr);
    if (!ref) continue;
    // Confirmed already unless found after Babysit was turned on.
    const refusal = await babysitRefusal(taskId, pr.url);
    if (refusal) return { refusal };
    // The conflict is the watcher's own check, so GitHub's failed checks never list it.
    if (getPrChecks(pr.watchId)?.mergeable === 'CONFLICTING')
      prompts.push(buildMergeConflictPrompt(ref));
    const prompt = await loadFailedChecksPrompt(ref);
    if (prompt !== null) prompts.push(prompt);
  }
  return prompts;
}

/** What trusted reviewers ask for; null when it cannot be read now, or must not
 *  be sent because the user did not open one of the PRs. */
async function loadFeedback(taskId: string): Promise<TaskFeedback | null> {
  const task = store.tasks[taskId];
  if (!task) return null;
  try {
    for (const url of openTaskPrUrls(task)) {
      if ((await babysitRefusal(taskId, url)) !== null) return null;
    }
    return await loadTrustedFeedback(task);
  } catch (err) {
    logWarn('pr-babysit', 'Reading review feedback failed', { err: errMessage(err) });
    return null;
  }
}

/** Feedback to send along with failing checks; null when there is none. */
async function loadFeedbackBesideFailures(taskId: string): Promise<TaskFeedback | null> {
  const followUp = store.tasks[taskId]?.prFollowUp;
  // The next look decides what happens to the rest.
  if (!followUp || followUp.rounds >= MAX_FEEDBACK_ROUNDS) return null;
  const feedback = await loadFeedback(taskId);
  return feedback && feedback.prompts.length > 0 ? feedback : null;
}

/** Tells the user when the agent holds a paste instead of submitting it, which
 *  would otherwise fail silently. */
async function warnUnlessStarted(taskId: string, agentId: string, what: string): Promise<void> {
  // shortcut: one late look — a turn that ends inside the window is a false alarm.
  await new Promise((r) => setTimeout(r, START_CHECK_MS));
  if (readyAgentId(taskId) !== agentId) return;
  showNotification(
    `Babysit pasted ${what} into “${taskName(taskId)}”, but the agent did not start. Check its terminal; it may need Enter.`,
    { tone: 'error' },
  );
}

async function deliverFailures(taskId: string, headSha: string): Promise<void> {
  const lastSent = store.tasks[taskId]?.prBabysit?.lastSentSha;
  const sentHeads = new Set(lastSent ? lastSent.split(',') : []);
  const prompts = await loadFailurePrompts(taskId, sentHeads);
  const hasFailures = Array.isArray(prompts) && prompts.length > 0;
  const feedback = hasFailures ? await loadFeedbackBesideFailures(taskId) : null;
  // Collecting logs takes seconds; anything may have changed meanwhile.
  const babysit = store.tasks[taskId]?.prBabysit;
  if (!babysit || babysitChecks(taskId)?.headSha !== headSha) return;
  if (!Array.isArray(prompts)) {
    giveUp(taskId, `Babysit stopped: ${prompts.refusal}`);
    return;
  }
  if (prompts.length === 0 && headSha.split(',').some((head) => sentHeads.has(head))) {
    // The agent still works on failures it was sent; the stall watch covers it.
    setPrBabysit(taskId, { ...babysit, lastSentSha: headSha });
    return;
  }
  if (prompts.length === 0) {
    // Nothing the agent can act on, such as a check without logs; skip this commit.
    setPrBabysit(taskId, { ...babysit, lastSentSha: headSha, stalled: true });
    showNotification(
      'Babysit could not load a failing check to send. It is back with you until the next push.',
      { tone: 'error' },
    );
    return;
  }
  const prompt = [...prompts, ...(feedback?.prompts ?? [])].join('\n\n');
  const agentId = readyAgentId(taskId);
  if (!agentId) return;
  const attempts = babysit.attempts + 1;
  await sendPrompt(taskId, agentId, prompt, { appPrompt: true, stopOnQuestion: true });
  // The agent has it now, even if Babysit was turned off meanwhile.
  if (feedback) recordFeedbackSent(taskId, feedback.ids);
  // The watcher holds inFlight throughout delivery. Count the attempt only after submission.
  if (getPrBabysit(taskId) !== babysit) return;
  setPrBabysit(taskId, { attempts, lastSentSha: headSha });
  const what = `CI failures or conflicts${feedback ? ' and review feedback' : ''}`;
  showNotification(`Babysit sent ${what} to the agent (${attempts}/${MAX_BABYSIT_ATTEMPTS}).`);
  await warnUnlessStarted(taskId, agentId, what);
}

async function deliverFeedback(taskId: string, feedback: TaskFeedback): Promise<void> {
  const agentId = readyAgentId(taskId);
  // Nothing is noted, so the next look tries again.
  if (!agentId) return;
  const prompt = feedback.prompts.join('\n\n');
  await sendPrompt(taskId, agentId, prompt, { appPrompt: true, stopOnQuestion: true });
  recordFeedbackSent(taskId, feedback.ids);
  const round = store.tasks[taskId]?.prFollowUp?.rounds;
  showNotification(`Babysit sent review feedback to the agent (${round}/${MAX_FEEDBACK_ROUNDS}).`);
  await warnUnlessStarted(taskId, agentId, 'review feedback');
}

/** Whether to read the reviews again. A working agent takes no prompt, but the notice
 *  that a task can be merged waits for them once it asked to finish. */
function isLookDue(taskId: string, lookedAt = 0): boolean {
  const checks = babysitChecks(taskId);
  if (!checks || (isAgentWorking(taskId) && !store.tasks[taskId]?.finishRequest)) return false;
  const pause = checks.overall === 'pending' ? RUNNING_CHECKS_LOOK_MS : FEEDBACK_LOOK_MS;
  return Date.now() - lookedAt >= pause;
}

/** Whether all of the task's open PRs are known and can be merged, with nothing left to
 *  push. While Babysit is on, it alone says so, since only it reads the reviews. */
export function canMergePrs(task: Task): boolean {
  return taskPrsKnown(task) && taskPrsReady(task) && !worktreeDiffersFromPr(task.id);
}

/** Notes commits that can be merged, which the user and Project chat then hear. */
function noteReady(task: Task): void {
  if (canMergePrs(task) && !toldPrsReady(task))
    setPrFollowUp(task.id, { readyHeads: taskPrHeads(task) });
}

/** Reads the reviews of the task's open PRs and acts on what is new in them. */
async function lookForFeedback(taskId: string): Promise<void> {
  const before = store.tasks[taskId];
  const heads = before ? taskPrHeads(before) : '';
  const feedback = await loadFeedback(taskId);
  const task = store.tasks[taskId];
  // Reading takes a moment; anything may have changed meanwhile.
  if (!task?.prBabysit || taskPrHeads(task) !== heads) return;
  // Not ready any more; the user and Project chat hear it again once this is settled.
  if (feedback?.open && task.prFollowUp?.readyHeads)
    setPrFollowUp(taskId, { readyHeads: undefined });
  if (!task.prFollowUp) {
    // Babysat before the app could send feedback: what is open by now stays with the user.
    if (feedback) setPrFollowUp(taskId, { sentFeedback: feedback.ids });
  } else if (!feedback) {
    // Unreadable reviews don't hold up a task that asked to finish, unless some were open:
    // at the last reading, or, after a restart, sent and not seen settled since.
    if (task.finishRequest && !hasOpenFeedback(task) && !task.prFollowUp.rounds) noteReady(task);
  } else if (feedback.prompts.length === 0) {
    if (feedback.open) return;
    if (task.prFollowUp.rounds) setPrFollowUp(taskId, { rounds: 0 });
    noteReady(task);
  } else if (task.prFollowUp.rounds < MAX_FEEDBACK_ROUNDS) {
    await deliverFeedback(taskId, feedback);
  } else {
    giveUp(
      taskId,
      `Babysit stopped on “${taskName(taskId)}”: reviewers still ask for changes after ${MAX_FEEDBACK_ROUNDS} rounds.`,
    );
  }
}

/**
 * Flags a babysat task whose agent sat idle past STALL_MS while CI kept
 * failing on the commit it was sent, and clears the flag once a push arrives.
 * `idleSince` is the watcher's per-task memory of when the idle spell began.
 */
function trackStall(taskId: string, babysit: PrBabysit, idleSince: Map<string, number>): void {
  const clearStall = (): void => {
    const { attempts, lastSentSha } = babysit;
    setPrBabysit(taskId, lastSentSha ? { attempts, lastSentSha } : { attempts });
  };
  if (!isAwaitingFixPush(babysit, babysitChecks(taskId))) {
    idleSince.delete(taskId);
    if (babysit.stalled) clearStall();
    return;
  }
  if (babysit.stalled) {
    // Nudged back to work, the agent gets a fresh STALL_MS to push its fix.
    if (isAgentWorking(taskId)) clearStall();
    return;
  }
  // Only a ready agent counts: a question or a paused task already says why it waits.
  if (babysitAgentBlocker(taskId) !== null) {
    idleSince.delete(taskId);
    return;
  }
  const since = idleSince.get(taskId) ?? Date.now();
  idleSince.set(taskId, since);
  if (Date.now() - since < STALL_MS) return;
  idleSince.delete(taskId);
  setPrBabysit(taskId, { ...babysit, stalled: true });
  showNotification(
    `Babysit is stuck on “${taskName(taskId)}”: the agent stopped and no fix was pushed. It may have hit a command it could not run.`,
    { tone: 'error' },
  );
}

/** Watches babysat tasks; returns a stop function. */
export function startPrBabysitWatcher(): () => void {
  const inFlight = new Set<string>();
  const idleSince = new Map<string, number>();
  const lookedAt = new Map<string, number>();
  const run = (taskId: string, delivery: Promise<void>): void => {
    inFlight.add(taskId);
    delivery
      .catch((err: unknown) => {
        if (err instanceof AgentInputBusyError) return; // Retried later.
        // Retrying every tick would hammer GitHub, so stop and tell the user.
        logWarn('pr-babysit', 'Sending to the agent failed', { err: errMessage(err) });
        giveUp(taskId, `Babysit stopped: ${errMessage(err)}`);
      })
      .finally(() => inFlight.delete(taskId));
  };

  const tick = (): void => {
    for (const [taskId, task] of Object.entries(store.tasks)) {
      const babysit = task?.prBabysit;
      // Turned on again, Babysit looks at once.
      if (!babysit) lookedAt.delete(taskId);
      if (!babysit || inFlight.has(taskId)) continue;
      // Its last PR closed unmerged: no toggle shows any more to turn Babysit off.
      if (taskPrs(task).length === 0 && taskPrsKnown(task)) {
        stopPrBabysit(taskId);
        continue;
      }
      const step = nextBabysitStep(babysit, babysitChecks(taskId));
      trackStall(taskId, babysit, idleSince);
      if (step.kind === 'done') stopPrBabysit(taskId);
      else if (step.kind === 'reset') setPrBabysit(taskId, { attempts: 0 });
      else if (step.kind === 'give-up') {
        giveUp(
          taskId,
          `Babysit stopped: checks still fail after ${MAX_BABYSIT_ATTEMPTS} fix attempts.`,
        );
      } else if (step.kind === 'send') {
        if (readyAgentId(taskId)) run(taskId, deliverFailures(taskId, step.headSha));
      } else if (isLookDue(taskId, lookedAt.get(taskId))) {
        lookedAt.set(taskId, Date.now());
        run(taskId, lookForFeedback(taskId));
      }
    }
  };

  const timer = window.setInterval(tick, BABYSIT_TICK_MS);
  tick();
  return () => clearInterval(timer);
}
