/** What became of a babysat task's PRs beyond their checks: which review feedback
 *  the agent was sent. Babysit (pr-babysit.ts) decides when to read and send it. */
import { createStore, reconcile } from 'solid-js/store';
import { buildBabysitFeedbackPrompt } from '../lib/github-prompts';
import { trustedFeedback, type PrFollowUp } from '../lib/pr-feedback';
import { setStore, store } from './core';
import { getPrReviewFeedback } from './github';
import { saveState } from './persistence';
import { openTaskPrs, prRef } from './task-prs';
import type { Task } from './types';

/** What trusted reviewers ask for across a task's open PRs. */
export interface TaskFeedback {
  /** One prompt per PR with something the agent was not sent yet. */
  prompts: string[];
  /** GitHub's IDs of what the prompts hold. */
  ids: string[];
  /** Whether trusted people still wait for something, sent to the agent or not. */
  open: boolean;
}

export function setPrFollowUp(taskId: string, change: Partial<PrFollowUp>): void {
  const task = store.tasks[taskId];
  if (!task) return;
  const next: PrFollowUp = { sentFeedback: [], rounds: 0, ...task.prFollowUp, ...change };
  setStore('tasks', taskId, 'prFollowUp', reconcile(next));
  void saveState();
}

// Tasks whose trusted reviewers waited for something at the last reading. In memory:
// Babysit reads again right after the app starts.
const [openFeedback, setOpenFeedback] = createStore<Record<string, boolean>>({});

/** Whether trusted reviewers of a babysat task still wait for something, as last read. */
export function hasOpenFeedback(task: Task): boolean {
  return !!task.prBabysit && !!openFeedback[task.id];
}

/** Notes that the agent was sent this feedback, so it goes only once. */
export function recordFeedbackSent(taskId: string, ids: string[]): void {
  const { sentFeedback = [], rounds = 0 } = store.tasks[taskId]?.prFollowUp ?? {};
  setPrFollowUp(taskId, {
    // A thread somebody added to goes again as a whole, so some may be known.
    sentFeedback: [...new Set([...sentFeedback, ...ids])],
    rounds: rounds + 1,
  });
}

/** Reads the reviews of the task's open PRs and keeps what trusted people wrote. */
export async function loadTrustedFeedback(task: Task): Promise<TaskFeedback> {
  const sent = new Set(task.prFollowUp?.sentFeedback ?? []);
  const found = await Promise.all(
    openTaskPrs(task).map(async (pr) => {
      const feedback = trustedFeedback(await getPrReviewFeedback(pr.url), sent);
      const ref = feedback.unsentIds.length > 0 ? prRef(pr) : null;
      return {
        ...feedback,
        prompts: ref ? [buildBabysitFeedbackPrompt(ref, feedback.unsent)] : [],
      };
    }),
  );
  const open = found.some((f) => f.open);
  setOpenFeedback(task.id, open);
  return {
    prompts: found.flatMap((f) => f.prompts),
    ids: found.flatMap((f) => f.unsentIds),
    open,
  };
}
