/** Which review feedback Babysit may send to a task's agent by itself. */
import type { PrReviewFeedback, PrReviewThread } from '../ipc/types';

/** Times in a row Babysit sends review feedback before it stops, so an agent and
 *  a reviewer that never agree do not go on forever. */
export const MAX_FEEDBACK_ROUNDS = 3;

/** What became of a task's PRs beyond their checks. Kept when Babysit is turned
 *  off, so nothing is sent or announced twice. */
export interface PrFollowUp {
  /** GitHub's IDs of the review feedback the agent was sent. */
  sentFeedback: string[];
  /** Times feedback was sent since trusted reviewers last had nothing open. */
  rounds: number;
  /** Heads of the open PRs (see taskPrHeads) when they could last be merged. Setting
   *  it tells the user and Project chat; new trusted feedback takes it back. */
  readyHeads?: string;
  /** Heads of the open PRs when Babysit stopped because feedback kept coming. */
  gaveUpHeads?: string;
}

export interface TrustedFeedback {
  /** Trusted text the agent has not been sent yet. */
  unsent: PrReviewFeedback;
  /** What to record as sent along with it. */
  unsentIds: string[];
  /** Whether trusted people still wait for something, sent to the agent or not. */
  open: boolean;
}

/**
 * IDs of the comments that ask for something: the one that opens the thread and
 * what others add. Later replies from the PR author's account do not count, since
 * agents reply from it too and would keep answering themselves.
 */
function askIds(thread: PrReviewThread): string[] {
  return thread.comments
    .filter((comment, i) => comment.trusted && (i === 0 || !comment.byPrAuthor))
    .map((comment) => comment.id);
}

export function trustedFeedback(
  feedback: PrReviewFeedback,
  sent: ReadonlySet<string>,
): TrustedFeedback {
  const isUnsent = (id: string) => !sent.has(id);
  const reviews = feedback.reviews.filter((r) => r.trusted && r.state === 'CHANGES_REQUESTED');
  const threads = feedback.threads.filter((t) => askIds(t).length > 0);
  const unsentReviews = reviews.filter((r) => isUnsent(r.id));
  const unsentThreads = threads.filter((t) => askIds(t).some(isUnsent));
  return {
    unsent: {
      reviews: unsentReviews,
      threads: unsentThreads.map((t) => ({ ...t, comments: t.comments.filter((c) => c.trusted) })),
      // The prompt's note on missing threads would send the agent to read them on
      // GitHub, next to what untrusted people wrote.
      truncated: false,
    },
    unsentIds: [...unsentReviews.map((r) => r.id), ...unsentThreads.flatMap(askIds)],
    // shortcut: a PR with more than 100 threads never counts as settled, so nobody hears
    // that it can be merged; read all pages of threads if such PRs come up.
    open: feedback.truncated || reviews.length > 0 || threads.length > 0,
  };
}
