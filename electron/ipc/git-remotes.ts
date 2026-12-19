// The remotes of a repository, read once for all of its worktrees.

import { cachedLookup, repoKey, type CacheEntry } from './git-diff-base.js';
import { exec, MAX_BUFFER } from './git-exec.js';

// shortcut: the app adds and removes no remotes, so one added in a terminal
// shows within the TTL — watch the repository's config if it must show at once.
const REMOTES_TTL = 30_000;
const REMOTES_TIMEOUT_MS = 15_000;
const remotesCache = new Map<string, CacheEntry<string>>();

/**
 * `git remote -v` of the repository holding `cwd`. Startup asks for every
 * task at once, and all worktrees of a repository share the remotes its
 * config holds.
 */
export function listRemotes(cwd: string): Promise<string> {
  return cachedLookup(remotesCache, repoKey(cwd), REMOTES_TTL, async () => {
    const { stdout } = await exec('git', ['remote', '-v'], {
      cwd,
      timeout: REMOTES_TIMEOUT_MS,
      maxBuffer: MAX_BUFFER,
    });
    return stdout;
  });
}

/** Whether `git remote -v` output lists a remote named origin. */
export function hasOrigin(remotes: string): boolean {
  return /^origin\t/m.test(remotes);
}

/** Whether the repository holding `cwd` has an origin; false when its remotes can't be read. */
export async function repoHasOrigin(cwd: string): Promise<boolean> {
  return hasOrigin(await listRemotes(cwd).catch(() => ''));
}

/** Forgets every listed remote, so each test starts from repositories not yet asked. */
export function __resetRemotesForTests(): void {
  remotesCache.clear();
}
