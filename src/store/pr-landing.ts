/** Where a task's open PRs stand on their way to being merged, for the Threads
 *  tab: moving on without the user, or back with them. */
import { headsWithin } from '../lib/pr-babysit';
import { canMergePrs, isPrBabysat, prBabysitStatus } from './pr-babysit';
import { getPrChecks, isPrReadyToMerge, type PrChecksState } from './pr-checks-state';
import { hasOpenFeedback } from './pr-follow-up';
import { hasOwnPrs, needsReviewAnyway, openTaskPrs, taskPrHeads, toldPrsReady } from './task-prs';
import type { Task } from './types';

/** Whether Babysit gets failing checks fixed without the user: it isn't stuck, and they
 *  did not pause the task. A prompt they left unsent holds it up as well, but the list must
 *  not move while they type, so only the task's line says that. */
export function isBabysitFixing(task: Task): boolean {
  return isPrBabysat(task.id) && !task.delegationPaused;
}

/** What moves an open PR on without the user; undefined when nothing does. */
function prMotion(task: Task, c: PrChecksState | undefined): string | undefined {
  if (c?.overall === 'pending') return 'Checks running';
  if (c?.overall === 'failure')
    return isBabysitFixing(task) ? `Babysit · ${prBabysitStatus(task.id)}` : undefined;
  // Nobody reviews a draft, and the app does not ask a reviewer whose comments
  // are open to look again.
  const reviewable = c && !c.isDraft && !hasOpenFeedback(task);
  return reviewable && c.reviewDecision === 'REVIEW_REQUIRED' ? 'Waiting for a review' : undefined;
}

/** What moves the task's own PRs on, e.g. "Checks running"; '' when none is
 *  open or one stands still. One that can be merged only waits for the others. */
export function landingLine(task: Task): string {
  if (!hasOwnPrs(task) || needsReviewAnyway(task)) return '';
  const open = openTaskPrs(task).map((pr) => getPrChecks(pr.watchId));
  const motions = open.map((c) => prMotion(task, c));
  if (open.some((c, i) => !motions[i] && !isPrReadyToMerge(c))) return '';
  return [...new Set(motions.filter(Boolean))].join(', ');
}

/** Babysit stopped while reviewers waited for changes, and nothing was pushed or
 *  approved since. GitHub reports an approval only where reviews are required. */
export function gaveUpOnFeedback(task: Task): boolean {
  if (!headsWithin(taskPrHeads(task), task.prFollowUp?.gaveUpHeads)) return false;
  return openTaskPrs(task).some((pr) => getPrChecks(pr.watchId)?.reviewDecision !== 'APPROVED');
}

/** Why PRs whose checks passed do not count as ready yet: trusted reviewers wait for
 *  something, Babysit gave up on them, or it has not read the reviews at these commits.
 *  A failed reading ends the last one for a task that asked to finish. */
export function reviewHold(task: Task): 'open' | 'gave-up' | 'unread' | undefined {
  if (hasOpenFeedback(task)) return 'open';
  if (gaveUpOnFeedback(task)) return 'gave-up';
  // Babysit clears only PRs that can be merged; waiting for it on others would never end.
  return task.prBabysit && canMergePrs(task) && !toldPrsReady(task) ? 'unread' : undefined;
}
