import { describe, expect, it } from 'vitest';
import type { PrReviewFeedback, PrReviewThread } from '../ipc/types';
import { trustedFeedback } from './pr-feedback';

type Comment = PrReviewThread['comments'][number];

const ann = (id: string): Comment => ({
  id,
  author: 'ann',
  body: `${id} by ann`,
  trusted: true,
  byPrAuthor: false,
});
/** The account that opened the PR: the user, or an agent replying from it. */
const own = (id: string): Comment => ({ ...ann(id), author: 'me', byPrAuthor: true });
const stranger = (id: string): Comment => ({ ...ann(id), author: 'eve', trusted: false });

const thread = (...comments: Comment[]): PrReviewThread => ({
  path: 'a.ts',
  line: 3,
  isOutdated: false,
  comments,
});
const review = (id: string, state = 'CHANGES_REQUESTED', trusted = true) => ({
  id,
  author: 'ann',
  state,
  body: 'Split this',
  trusted,
});
const feedback = (over: Partial<PrReviewFeedback>): PrReviewFeedback => ({
  reviews: [],
  threads: [],
  truncated: false,
  ...over,
});
const look = (over: Partial<PrReviewFeedback>, ...sent: string[]) =>
  trustedFeedback(feedback(over), new Set(sent));
/** Comment IDs that would be sent, one list per thread. */
const sentThreads = (result: ReturnType<typeof look>) =>
  result.unsent.threads.map((t) => t.comments.map((c) => c.id));

describe('trustedFeedback', () => {
  it('sends a thread once', () => {
    const threads = [thread(ann('A1'))];
    const first = look({ threads });
    expect(sentThreads(first)).toEqual([['A1']]);
    expect(first.unsentIds).toEqual(['A1']);
    expect(sentThreads(look({ threads }, 'A1'))).toEqual([]);
  });

  it('leaves untrusted comments out of a mixed thread', () => {
    const result = look({ threads: [thread(stranger('S1'), ann('A1'), stranger('S2'))] });
    expect(sentThreads(result)).toEqual([['A1']]);
    expect(result.unsentIds).toEqual(['A1']);
  });

  it('sends nothing from untrusted people, and does not count it as open', () => {
    const result = look({
      threads: [thread(stranger('S1'))],
      reviews: [review('R1', 'CHANGES_REQUESTED', false)],
    });
    expect(result).toEqual({
      unsent: { reviews: [], threads: [], truncated: false },
      unsentIds: [],
      open: false,
    });
  });

  it('sends a thread the PR author starts, but not for their replies', () => {
    expect(sentThreads(look({ threads: [thread(own('M1'))] }))).toEqual([['M1']]);
    expect(sentThreads(look({ threads: [thread(ann('A1'), own('M1'))] }, 'A1'))).toEqual([]);
    expect(sentThreads(look({ threads: [thread(own('M1'), own('M2'))] }, 'M1'))).toEqual([]);
    expect(sentThreads(look({ threads: [thread(stranger('S1'), own('M1'))] }))).toEqual([]);
  });

  it('sends a thread again, with its trusted history, when someone else adds to it', () => {
    const threads = [thread(ann('A1'), own('M1'), stranger('S1'), ann('A2'))];
    const again = look({ threads }, 'A1');
    expect(sentThreads(again)).toEqual([['A1', 'M1', 'A2']]);
    expect(sentThreads(look({ threads }, 'A1', ...again.unsentIds))).toEqual([]);
  });

  it('sends a changes-requested review once, and never a plain comment review', () => {
    const reviews = [review('R1'), review('R2', 'COMMENTED')];
    expect(look({ reviews }).unsent.reviews.map((r) => r.id)).toEqual(['R1']);
    expect(look({ reviews }).unsentIds).toEqual(['R1']);
    expect(look({ reviews }, 'R1').unsent.reviews).toEqual([]);
  });

  it('stays open until GitHub no longer lists it, also after it was sent', () => {
    expect(look({ threads: [thread(ann('A1'))] }, 'A1').open).toBe(true);
    expect(look({ reviews: [review('R1')] }, 'R1').open).toBe(true);
    expect(look({ reviews: [review('R1', 'COMMENTED')] }).open).toBe(false);
    expect(look({}).open).toBe(false);
  });

  it('counts threads that were not fetched as open, without pointing the agent to them', () => {
    const result = look({ truncated: true });
    expect(result.open).toBe(true);
    expect(result.unsent.truncated).toBe(false);
  });
});
