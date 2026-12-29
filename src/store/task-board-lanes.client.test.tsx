import { reconcile } from 'solid-js/store';
import { afterEach, expect, it, vi } from 'vitest';
import { legacyRatingValues } from '../lib/confidence-card';
import type { TaskConfidence } from '../lib/task-confidence';
import { setStore, store } from './core';
import {
  extraPrWatchId,
  forgetTaskPrsDetected,
  markTaskPrsDetected,
  removePrChecks,
  setPrChecks,
  setTaskExtraPrs,
  type PrChecksState,
} from './pr-checks-state';
import { awaitsOpenPr } from './task-prs';
import type { Task } from './types';
import { boardLaneOf, boardLanes, subtaskWaitLabel } from './task-board-lanes';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(), fireAndForget: vi.fn() }));

const extraUrl = 'https://github.com/acme/lib/pull/3';
const task = {
  id: 'task-1',
  name: 'Task',
  projectId: 'project-1',
  agentIds: [],
  shellAgentIds: [],
  notes: '',
  lastPrompt: '',
  gitIsolation: 'worktree',
} as unknown as Task;

const checks = (overrides: Partial<PrChecksState>): PrChecksState => ({
  overall: 'pending',
  passing: 0,
  pending: 1,
  failing: 0,
  checks: [],
  checkedAt: '2026-11-05T00:00:00Z',
  ...overrides,
});

afterEach(() => {
  setStore('taskGitStatus', reconcile({}));
  setTaskExtraPrs('task-1', []);
  removePrChecks('task-1');
  removePrChecks(extraPrWatchId('task-1', extraUrl));
  setStore('tasks', reconcile({}));
  forgetTaskPrsDetected();
});

it('puts a task whose only PR is in a nested repository in pull request', () => {
  setStore('tasks', reconcile({ 'task-1': task }));
  expect(boardLaneOf(task)).toBe('stopped');
  setTaskExtraPrs('task-1', [{ url: extraUrl, repo: 'lib' }]);
  setPrChecks(extraPrWatchId('task-1', extraUrl), checks({}));
  expect(boardLaneOf(task)).toBe('pr');
});

it('keeps a task in pull request while another PR is open after its own merged', () => {
  const withPr = { ...task, prUrl: 'https://github.com/acme/app/pull/12' };
  setStore('tasks', reconcile({ 'task-1': withPr }));
  setPrChecks('task-1', checks({ overall: 'none', merged: true }));
  setTaskExtraPrs('task-1', [{ url: extraUrl, repo: 'lib' }]);
  setPrChecks(extraPrWatchId('task-1', extraUrl), checks({ overall: 'failure', failing: 1 }));
  expect(boardLaneOf(withPr)).toBe('needs');
});

it('keeps a closing task in its lane until it leaves', () => {
  // Ready for review: Needs you. Closing stops its agents, which alone would make it idle.
  const done = { ...task, signalDoneReceived: true };
  setStore('tasks', reconcile({ 'task-1': done }));
  expect(boardLaneOf(done)).toBe('needs');
  const closing = { ...done, signalDoneReceived: false, closingStatus: 'closing' as const };
  setStore('tasks', reconcile({ 'task-1': closing }));
  expect(boardLaneOf(closing)).toBe('needs');
  // A close that failed and was retried starts from where the task is now.
  const reopened = { ...closing, closingStatus: undefined };
  setStore('tasks', reconcile({ 'task-1': reopened }));
  expect(boardLaneOf(reopened)).toBe('stopped');
  expect(boardLaneOf({ ...reopened, closingStatus: 'removing' })).toBe('stopped');
});

it('routes a signalled-done subtask with a PR by its CI, not straight to Needs you', () => {
  const done = { ...task, signalDoneReceived: true };
  setStore('tasks', reconcile({ 'task-1': done }));
  expect(boardLaneOf(done)).toBe('needs');
  const withPr = { ...done, prUrl: 'https://github.com/acme/app/pull/12' };
  setStore('tasks', reconcile({ 'task-1': withPr }));
  setPrChecks('task-1', checks({}));
  expect(boardLaneOf(withPr)).toBe('pr');
  expect(awaitsOpenPr(withPr, false)).toBe(true);
  setPrChecks('task-1', checks({ overall: 'failure', pending: 0, failing: 1 }));
  expect(boardLaneOf(withPr)).toBe('needs');
  // The sidebar tray shares this rule, so it lists the failing result too.
  expect(awaitsOpenPr(withPr, false)).toBe(false);
  // Babysit owns a CI failure while it can act.
  expect(awaitsOpenPr(withPr, true)).toBe(true);
  setPrChecks(
    'task-1',
    checks({
      overall: 'success',
      pending: 0,
      passing: 1,
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
    }),
  );
  expect(boardLaneOf(withPr)).toBe('ready');
});

it('returns a signalled-done subtask to Needs you once its PR merged', () => {
  const merged = {
    ...task,
    signalDoneReceived: true,
    prUrl: 'https://github.com/acme/app/pull/12',
  };
  setStore('tasks', reconcile({ 'task-1': merged }));
  setPrChecks('task-1', checks({ overall: 'success', pending: 0, merged: true }));
  expect(boardLaneOf(merged)).toBe('needs');
});

it('keeps a subtask whose landing needs review in Needs you despite running CI', () => {
  const escalated = { ...task, needsReview: true, prUrl: 'https://github.com/acme/app/pull/12' };
  setStore('tasks', reconcile({ 'task-1': escalated }));
  setPrChecks('task-1', checks({}));
  expect(boardLaneOf(escalated)).toBe('needs');
  const landed: Task = { ...escalated, needsReview: false, landingState: 'landed_pending_review' };
  setStore('tasks', reconcile({ 'task-1': landed }));
  expect(boardLaneOf(landed)).toBe('needs');
});

it('moves finished work the app review vouches for to Ready to merge, until the code changes', () => {
  const confidence: TaskConfidence = {
    scores: [{ label: 'Confidence', score: 90, why: 'Tested.' }],
    findings: [],
    publishedAt: 100,
    fingerprint: 'f1',
    origin: 'review',
    headSha: 'a'.repeat(40),
  };
  const reviewed: Task = { ...task, cards: { confidence: legacyRatingValues(confidence) } };
  setStore('tasks', reconcile({ 'task-1': reviewed }));
  setStore('taskGitStatus', 'task-1', {
    has_committed_changes: true,
    has_uncommitted_changes: false,
    current_branch: 'task/x',
    base_branch: 'main',
    head_sha: 'a'.repeat(40),
    refreshedAt: Date.now(),
  });
  expect(boardLaneOf(reviewed)).toBe('ready');
  // A later read of the diff that differs means the review no longer covers the code.
  const changed: Task = { ...reviewed, codeFingerprint: { fingerprint: 'f2', at: 200 } };
  setStore('tasks', reconcile({ 'task-1': changed }));
  expect(boardLaneOf(changed)).toBe('stopped');
  // A rating the agent published about itself does not vouch for the work.
  const selfRated: Task = {
    ...reviewed,
    cards: { confidence: legacyRatingValues({ ...confidence, origin: undefined }) },
  };
  setStore('tasks', reconcile({ 'task-1': selfRated }));
  expect(boardLaneOf(selfRated)).toBe('stopped');
  // A new commit leaves the review behind before anything reads the diff again.
  setStore('tasks', reconcile({ 'task-1': reviewed }));
  setStore('taskGitStatus', 'task-1', 'head_sha', 'b'.repeat(40));
  expect(boardLaneOf(reviewed)).toBe('stopped');
  setStore('taskGitStatus', 'task-1', 'head_sha', 'a'.repeat(40));
  // A coordinator lands its subtasks, failed landings included.
  for (const subtask of [
    { ...reviewed, coordinatedBy: 'parent' },
    { ...reviewed, landingState: 'landing_failed' as const },
  ]) {
    setStore('tasks', reconcile({ 'task-1': subtask }));
    expect(boardLaneOf(subtask)).not.toBe('ready');
  }
});

it('moves a merged task to Done, and back to Stopped while something is left', () => {
  const merged: Task = {
    ...task,
    prUrl: 'https://github.com/acme/app/pull/12',
    // A branch to probe: its PRs in other repositories are unknown until the probe ran.
    worktreePath: '/tmp/task-1',
    branchName: 'task/x',
  };
  setStore('tasks', reconcile({ 'task-1': merged }));
  setStore('taskGitStatus', 'task-1', {
    has_committed_changes: true,
    has_uncommitted_changes: false,
    current_branch: 'task/x',
    base_branch: 'main',
    head_sha: 'a'.repeat(40),
    refreshedAt: Date.now(),
  });
  setPrChecks('task-1', checks({ overall: 'pending' }));
  expect(boardLaneOf(merged)).toBe('pr');

  setPrChecks('task-1', checks({ overall: 'none', merged: true, headSha: 'a'.repeat(40) }));
  // A PR in another repository may still turn up until the branch probe listed them all.
  expect(boardLaneOf(merged)).toBe('pr');
  // Even with loose ends: they only count as settled once every PR is known merged.
  setStore('tasks', 'task-1', 'finishItems', { items: ['Update the changelog'], publishedAt: 1 });
  expect(boardLaneOf(store.tasks['task-1'] as Task)).toBe('pr');
  setStore('tasks', 'task-1', 'finishItems', undefined);
  markTaskPrsDetected('task-1');
  expect(boardLaneOf(merged)).toBe('done');

  // A re-read on agent spawn or exit keeps the verdict instead of making the card jump.
  setStore('taskGitStatus', 'task-1', 'refreshing', true);
  expect(boardLaneOf(merged)).toBe('done');
  setStore('taskGitStatus', 'task-1', 'refreshing', false);

  // A commit after the merge would be thrown away with the task.
  setStore('taskGitStatus', 'task-1', 'head_sha', 'b'.repeat(40));
  expect(boardLaneOf(merged)).toBe('stopped');
  setStore('taskGitStatus', 'task-1', 'head_sha', 'a'.repeat(40));

  const withLooseEnds: Task = {
    ...merged,
    finishItems: { items: ['Update the changelog'], publishedAt: 1 },
  };
  setStore('tasks', reconcile({ 'task-1': withLooseEnds }));
  // Recorded loose ends were settled by merging, done or skipped.
  expect(boardLaneOf(withLooseEnds)).toBe('done');
});

it('keeps a merged task in pull request until git status says what is left', () => {
  const merged: Task = { ...task, prUrl: 'https://github.com/acme/app/pull/12' };
  setStore('tasks', reconcile({ 'task-1': merged }));
  markTaskPrsDetected('task-1');
  setPrChecks('task-1', checks({ overall: 'none', merged: true, headSha: 'a'.repeat(40) }));
  expect(boardLaneOf(merged)).toBe('pr');
});

it('keeps a coordinator in Working while a subtask works, back to Stopped after', () => {
  const coordinator = { ...task, id: 'coord', coordinatorMode: true } as Task;
  const child = { ...task, id: 'child', coordinatedBy: 'coord' } as Task;
  setStore('tasks', reconcile({ coord: coordinator, child }));
  expect(boardLaneOf(store.tasks.coord)).toBe('stopped');
  expect(subtaskWaitLabel(store.tasks.coord)).toBe('');

  setStore('tasks', 'child', 'reviewStatus', { state: 'running', startedAt: 1 });
  expect(boardLaneOf(store.tasks.coord)).toBe('working');
  expect(subtaskWaitLabel(store.tasks.coord)).toBe('Waiting on 1 subtask');

  // A subtask being closed no longer works for its coordinator.
  setStore('tasks', 'child', 'closingStatus', 'closing');
  expect(boardLaneOf(store.tasks.coord)).toBe('stopped');
});

it('shares child lookups between cards and follows a subtask moved to another parent', () => {
  const parent = vi.fn(() => 'one');
  const tasks = Array.from({ length: 40 }, (_, i) => ({ ...task, id: String(i) }));
  setStore(
    'tasks',
    reconcile({
      ...Object.fromEntries(tasks.map((t) => [t.id, t])),
      one: { ...task, id: 'one' },
      two: { ...task, id: 'two' },
      child: {
        ...task,
        id: 'child',
        coordinatedBy: 'one',
        reviewStatus: { state: 'running', startedAt: 1 },
      },
      other: {
        ...task,
        id: 'other',
        get coordinatedBy() {
          return parent();
        },
      },
    }),
  );
  boardLanes(tasks);
  expect(parent.mock.calls.length).toBeLessThan(tasks.length);
  expect(subtaskWaitLabel(store.tasks.one)).toBe('Waiting on 1 subtask');
  setStore('tasks', 'child', 'coordinatedBy', 'two');
  expect(subtaskWaitLabel(store.tasks.one)).toBe('');
  expect(subtaskWaitLabel(store.tasks.two)).toBe('Waiting on 1 subtask');
  setStore('tasks', reconcile({ two: { ...task, id: 'two' } }));
  expect(subtaskWaitLabel(store.tasks.two)).toBe('');
});

it('keeps a coordinator whose own agent needs you in Needs you, subtasks working or not', () => {
  const coordinator = { ...task, id: 'coord', needsReview: true } as Task;
  const child = {
    ...task,
    id: 'child',
    coordinatedBy: 'coord',
    reviewStatus: { state: 'running', startedAt: 1 },
  } as Task;
  setStore('tasks', reconcile({ coord: coordinator, child }));
  expect(boardLaneOf(store.tasks.coord)).toBe('needs');
  expect(subtaskWaitLabel(store.tasks.coord)).toBe('');
});

it('counts a subtask whose own subtask works, and names several in the plural', () => {
  const coordinator = { ...task, id: 'coord' } as Task;
  const child = { ...task, id: 'child', coordinatedBy: 'coord' } as Task;
  const grandchild = {
    ...task,
    id: 'grandchild',
    coordinatedBy: 'child',
    reviewStatus: { state: 'running', startedAt: 1 },
  } as Task;
  setStore('tasks', reconcile({ coord: coordinator, child, grandchild }));
  expect(subtaskWaitLabel(store.tasks.coord)).toBe('Waiting on 1 subtask');

  const sibling = { ...grandchild, id: 'sibling', coordinatedBy: 'coord' } as Task;
  setStore('tasks', 'sibling', sibling);
  expect(subtaskWaitLabel(store.tasks.coord)).toBe('Waiting on 2 subtasks');
});

it('survives tasks that coordinate each other', () => {
  const a = { ...task, id: 'a', coordinatedBy: 'b' } as Task;
  const b = { ...task, id: 'b', coordinatedBy: 'a' } as Task;
  setStore('tasks', reconcile({ a, b }));
  expect(boardLaneOf(store.tasks.a)).toBe('stopped');
});
