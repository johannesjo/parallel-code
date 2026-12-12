/**
 * Pull request state for demo tasks. The app learns it from the main process's
 * `gh` watcher, which cannot reach the fictional repository, so a scene sends
 * the same `pr_checks_update` message the watcher would.
 */
import { execFileSync } from 'node:child_process';
import * as path from 'node:path';
import type { ElectronApplication } from '@playwright/test';
import { DEMO_DIR } from './electron-app';

type CheckBucket = 'pass' | 'fail' | 'pending';

export type DemoPrState =
  /** Checks still running. */
  | { kind: 'running'; passing: number; pending: number }
  /** Green checks, no conflicts, nothing outstanding: GitHub would take the merge. */
  | { kind: 'ready'; passing: number }
  | { kind: 'merged' };

export const CHECK_NAMES = ['lint', 'typecheck', 'unit tests', 'build', 'e2e'];

/** The commit a demo task's worktree is on, so its PR head matches what is local. */
const worktreeHead = (slug: string): string =>
  execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: path.join(DEMO_DIR, 'weather-app', '.worktrees', 'task', slug),
    encoding: 'utf8',
  }).trim();

const checkRuns = (passing: number, pending: number): { name: string; bucket: CheckBucket }[] =>
  CHECK_NAMES.slice(0, passing + pending).map((name, i) => ({
    name,
    bucket: i < passing ? 'pass' : 'pending',
  }));

const payloadFor = (slug: string, prUrl: string, state: DemoPrState): Record<string, unknown> => {
  const base = {
    taskId: `task-${slug}`,
    watchId: `task-${slug}`,
    prUrl,
    headSha: worktreeHead(slug),
    headRefName: `task/${slug}`,
    checkedAt: new Date().toISOString(),
  };
  if (state.kind === 'merged') {
    return {
      ...base,
      overall: 'success',
      passing: 5,
      pending: 0,
      failing: 0,
      checks: checkRuns(5, 0),
      cleared: true,
      merged: true,
      mergedAt: new Date().toISOString(),
    };
  }
  const pending = state.kind === 'running' ? state.pending : 0;
  return {
    ...base,
    overall: pending > 0 ? 'pending' : 'success',
    isDraft: false,
    reviewDecision: null,
    mergeable: 'MERGEABLE',
    mergeStateStatus: pending > 0 ? 'UNSTABLE' : 'CLEAN',
    passing: state.passing,
    pending,
    failing: 0,
    checks: checkRuns(state.passing, pending),
    cleared: false,
    merged: false,
  };
};

/** Sends the task's PR state to the app, as its `gh` watcher would. */
export const publishPrState = async (
  app: ElectronApplication,
  { slug, prUrl, state }: { slug: string; prUrl: string; state: DemoPrState },
): Promise<void> => {
  const payload = payloadFor(slug, prUrl, state);
  await app.evaluate(({ BrowserWindow }, message) => {
    const window = BrowserWindow.getAllWindows()[0];
    if (!window) throw new Error('No app window to publish to');
    window.webContents.send('pr_checks_update', message);
  }, payload);
};
