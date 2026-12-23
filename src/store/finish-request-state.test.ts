import { describe, expect, it } from 'vitest';
import { describeFinish, type FinishFacts } from './finish-request-state';
import type { PrChecksState } from './pr-checks-state';

const SHA = 'abc1234def5678';
const REQUESTED_AT = 1_000_000;

const facts = (over: Partial<FinishFacts> = {}): FinishFacts => ({
  request: {
    closes: [],
    followUps: [],
    userApproved: false,
    headSha: SHA,
    requestedAt: REQUESTED_AT,
  },
  now: REQUESTED_AT + 1_000,
  merging: false,
  otherOpenPrs: 0,
  verify: 'none',
  ...over,
});

const checks = (over: Partial<PrChecksState> = {}): PrChecksState => ({
  overall: 'success',
  merged: false,
  isDraft: false,
  reviewDecision: null,
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  passing: 3,
  pending: 0,
  failing: 0,
  checks: [],
  headSha: SHA,
  headRefName: 'task/t1',
  checkedAt: '2026-12-04T10:00:00.000Z',
  ...over,
});

const viaPr = (c: PrChecksState | undefined, over: Partial<FinishFacts> = {}) =>
  describeFinish(facts({ pr: { number: 7, checks: c, onOtherBranch: false }, ...over }));

describe('describeFinish without a pull request', () => {
  it('offers Merge once verify passed, or right away without a verify command', () => {
    expect(describeFinish(facts({ verify: 'passed' })).kind).toBe('ready');
    expect(describeFinish(facts({ verify: 'none' }))).toEqual({
      kind: 'ready',
      text: 'Merges locally; this project has no verify command',
    });
  });

  it('waits while verify runs, and needs the dialog when it failed or did not run', () => {
    expect(describeFinish(facts({ verify: 'running' })).kind).toBe('waiting');
    expect(describeFinish(facts({ verify: 'queued' }))).toEqual({
      kind: 'waiting',
      text: 'Verify queued',
      queued: true,
    });
    expect(describeFinish(facts({ verify: 'failed' })).kind).toBe('blocked');
    expect(describeFinish(facts({ verify: 'not-run' })).kind).toBe('blocked');
  });

  it('goes stale on a new commit, and blocks with another open pull request', () => {
    expect(describeFinish(facts({ headSha: 'fff9999eee8888' })).kind).toBe('stale');
    expect(describeFinish(facts({ headSha: SHA })).kind).toBe('ready');
    expect(describeFinish(facts({ otherOpenPrs: 1 })).kind).toBe('blocked');
  });

  it('blocks on conflicts with the base before any merge is tried, naming the files', () => {
    expect(describeFinish(facts({ conflicts: { base: 'main', files: ['a.ts', 'b.ts'] } }))).toEqual(
      { kind: 'blocked', text: 'Conflicts with main in a.ts, b.ts', conflicts: true },
    );
    const many = { base: 'dev', files: ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts'] };
    expect(describeFinish(facts({ conflicts: many })).text).toBe(
      'Conflicts with dev in a.ts, b.ts and 3 more files',
    );
    // A new commit outdates the check that found them.
    expect(describeFinish(facts({ headSha: 'fff9999eee8888', conflicts: many })).kind).toBe(
      'stale',
    );
  });

  it('says Merging while a merge runs, whatever else holds', () => {
    expect(describeFinish(facts({ merging: true, headSha: 'fff9999eee8888' })).kind).toBe(
      'merging',
    );
  });
});

describe('describeFinish with a pull request', () => {
  it('unlocks Merge only once every check passed on the requested commit', () => {
    expect(viaPr(checks())).toEqual({ kind: 'ready', text: 'All checks passed' });
    expect(viaPr(checks({ overall: 'pending' })).kind).toBe('waiting');
    expect(viaPr(checks({ overall: 'failure', failing: 1 }))).toEqual({
      kind: 'failed',
      text: 'CI failed',
    });
  });

  it('can be merged despite failed CI only when GitHub allows it', () => {
    const failed = { overall: 'failure', failing: 1 } as const;
    expect(viaPr(checks({ ...failed, mergeStateStatus: 'UNSTABLE' })).overridable).toBe(true);
    expect(viaPr(checks({ ...failed, mergeStateStatus: 'BLOCKED' })).overridable).toBeUndefined();
    const unstable = { ...failed, mergeStateStatus: 'UNSTABLE' } as const;
    expect(viaPr(checks({ ...unstable, reviewDecision: 'APPROVED' })).overridable).toBe(true);
    for (const reviewDecision of ['CHANGES_REQUESTED', 'REVIEW_REQUIRED'] as const)
      expect(viaPr(checks({ ...unstable, reviewDecision })).overridable).toBeUndefined();
    expect(viaPr(checks({ ...unstable, isDraft: true })).overridable).toBeUndefined();
  });

  it('waits for GitHub to report the pushed commit, polling meanwhile', () => {
    expect(viaPr(undefined)).toMatchObject({ kind: 'waiting', refresh: true });
    // Green checks of the previous push, read before the request, say nothing about it.
    const before = new Date(REQUESTED_AT - 1_000).toISOString();
    expect(viaPr(checks({ headSha: 'oldoldold0000', checkedAt: before }))).toMatchObject({
      kind: 'waiting',
      refresh: true,
    });
  });

  it('goes stale when GitHub reports a newer head after the request, e.g. "Update branch"', () => {
    const after = new Date(REQUESTED_AT + 5_000).toISOString();
    expect(viaPr(checks({ headSha: 'updated0000000', checkedAt: after }))).toEqual({
      kind: 'stale',
      text: 'PR #7 has new commits since the agent asked',
    });
  });

  it('treats a PR without CI as having none only after two minutes, then needs a click', () => {
    const noCi = checks({ overall: 'none', passing: 0 });
    expect(viaPr(noCi, { now: REQUESTED_AT + 60_000 })).toEqual({
      kind: 'waiting',
      text: 'Waiting for CI to start',
      refresh: true,
    });
    expect(viaPr(noCi, { now: REQUESTED_AT + 2 * 60_000 })).toEqual({
      kind: 'ready',
      text: 'No CI checks',
      // CI that starts late could still come; a chat approval does not cover that.
      needsClick: true,
    });
  });

  it('holds an approved green PR until a report a minute after the first green one confirms it', () => {
    const approved = { ...facts().request, userApproved: true };
    const firstAt = Date.parse('2026-12-04T10:00:00.000Z');
    const pass = (names: string[]) => names.map((name) => ({ name, bucket: 'pass' as const }));
    const green = (names: string[], checkedAt: string) =>
      checks({ passing: names.length, checks: pass(names), checkedAt });
    const first = green(['lint', 'unit'], '2026-12-04T10:00:00.000Z');
    const firstGreen = { at: firstAt, checks: 2 };
    const held = { kind: 'ready', text: 'All checks passed', confirming: true };

    // Without the approval nothing merges unattended, so nothing needs confirming.
    expect(viaPr(first)).toEqual({ kind: 'ready', text: 'All checks passed' });
    expect(viaPr(first, { request: approved })).toEqual(held);
    // Not yet a minute old: no point asking GitHub again.
    expect(
      viaPr(first, { request: approved, firstGreen, now: Date.parse('2026-12-04T10:00:59.000Z') }),
    ).toEqual(held);
    expect(
      viaPr(first, { request: approved, firstGreen, now: Date.parse('2026-12-04T10:01:00.000Z') }),
    ).toEqual({ ...held, refresh: true });
    // A later look missing a check the first one had does not confirm it.
    const later = '2026-12-04T10:01:05.000Z';
    expect(viaPr(green(['lint'], later), { request: approved, firstGreen })).toMatchObject({
      confirming: true,
    });
    expect(viaPr(green(['lint', 'unit'], later), { request: approved, firstGreen })).toEqual({
      kind: 'ready',
      text: 'All checks passed',
    });
    expect(viaPr(green(['lint', 'unit', 'e2e'], later), { request: approved, firstGreen })).toEqual(
      { kind: 'ready', text: 'All checks passed' },
    );
  });

  it('names what GitHub still holds a green PR back for', () => {
    expect(viaPr(checks({ isDraft: true }))).toEqual({ kind: 'blocked', text: 'Draft' });
    expect(viaPr(checks({ reviewDecision: 'REVIEW_REQUIRED' }))).toEqual({
      kind: 'blocked',
      text: 'Review needed',
    });
    expect(viaPr(checks({ mergeable: 'UNKNOWN' })).kind).toBe('waiting');
  });

  it('blocks on GitHub’s conflict, whatever CI says, and ignores the local check', () => {
    const conflicted = {
      kind: 'blocked',
      text: 'PR #7 has conflicts with its base branch',
      conflicts: true,
    };
    expect(viaPr(checks({ mergeable: 'CONFLICTING' }))).toEqual(conflicted);
    // GitHub runs no CI on a conflicted branch; its lone failing check is the conflict.
    expect(viaPr(checks({ mergeable: 'CONFLICTING', overall: 'failure', failing: 1 }))).toEqual(
      conflicted,
    );
    // The local base may hold commits GitHub never saw; GitHub decides for a PR.
    expect(viaPr(checks(), { conflicts: { base: 'main', files: ['a.ts'] } }).kind).toBe('ready');
  });

  it('reports a PR merged on GitHub, and blocks a PR on another branch', () => {
    expect(viaPr(checks({ merged: true })).kind).toBe('merged');
    expect(viaPr(checks({ merged: true, headSha: 'updated0000000' })).kind).toBe('merged');
    expect(
      describeFinish(facts({ pr: { number: 7, checks: checks(), onOtherBranch: true } })).kind,
    ).toBe('blocked');
  });
});
