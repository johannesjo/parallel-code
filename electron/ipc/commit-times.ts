// The optional setting that keeps commit times when a task is merged or updated
// from its base: commits that are re-created keep their author date as
// committer date, and commits the app adds get the task's newest author date.

import { detectMergeBase, invalidateDiffBaseCache } from './git-diff-base.js';
import { exec, MAX_BUFFER } from './git-exec.js';

// The first version whose default rebase takes --committer-date-is-author-date
// without losing the committer's email, as 2.29.0 and 2.29.1 did.
const MIN_GIT = '2.29.2';

let enabled = false;

/** Applies the saved setting; merges a coordinator starts never pass the renderer. */
export function setKeepCommitTimes(on: boolean): void {
  enabled = on;
}

/** Why the installed git cannot keep commit times, or null when it can. */
export async function commitTimesUnsupported(): Promise<string | null> {
  const { stdout } = await exec('git', ['version']);
  const version = /\d+(\.\d+)+/.exec(stdout)?.[0] ?? '0';
  return version.localeCompare(MIN_GIT, undefined, { numeric: true }) < 0
    ? `Needs Git ${MIN_GIT} or later; this is ${version}`
    : null;
}

/** Whether commits keep their times: the setting is on and git can do it. */
export async function keepsCommitTimes(): Promise<boolean> {
  return enabled && (await commitTimesUnsupported()) === null;
}

/**
 * The environment for one git call that adds a commit of the app's own to a
 * task or its base. Both dates become the newest author date among the commits
 * `head` holds beyond `baseBranch`. Undefined, which leaves git's own dates,
 * when times are not kept or the task has no commits yet.
 */
export async function taskCommitTimeEnv(
  cwd: string,
  head: string,
  baseBranch?: string,
): Promise<NodeJS.ProcessEnv | undefined> {
  if (!(await keepsCommitTimes())) return undefined;
  // A base cached for a branch name can predate a rebase the agent just ran.
  invalidateDiffBaseCache();
  const base = await detectMergeBase(cwd, head, baseBranch);
  const { stdout } = await exec(
    'git',
    ['log', '--no-show-signature', '--format=%aI', `${base}..${head}`, '--'],
    { cwd, maxBuffer: MAX_BUFFER },
  );
  const dates = stdout.split('\n').filter(Boolean);
  if (dates.length === 0) return undefined;
  const newest = dates.reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a));
  return { ...process.env, GIT_AUTHOR_DATE: newest, GIT_COMMITTER_DATE: newest };
}
