// Where origin's copy of a branch stands next to a local commit.

import { exec } from './git-exec.js';
import type { RemoteBranchState, RemoteDivergence } from './shared-types.js';

export interface OriginBranchState {
  state: RemoteBranchState;
  /** With `differs`: commits only the local side has, and only origin has. */
  divergence?: RemoteDivergence;
}

/**
 * Compares `head` with origin's copy of `branch`. Reads the local
 * remote-tracking ref without fetching, so it costs no network; a push from
 * any checkout of the repository updates that ref. Undefined without an origin.
 */
export async function originBranchState(
  cwd: string,
  branch: string,
  head: string,
): Promise<OriginBranchState | undefined> {
  const read = (args: string[]) =>
    exec('git', args, { cwd }).then(
      ({ stdout }) => stdout.trim(),
      () => undefined,
    );
  // shortcut: assumes origin's copy has the local name, as the app's pushes do; read
  // `@{push}` if tasks push to another name or remote.
  // Polled with the git status, so one read covers the common case; a failed
  // count usually means origin has no copy of the branch.
  const counts = await read([
    'rev-list',
    '--left-right',
    '--count',
    `${head}...refs/remotes/origin/${branch}`,
    '--',
  ]);
  if (counts === undefined) {
    const [origin, ref] = await Promise.all([
      read(['config', '--get', 'remote.origin.url']),
      read(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}`]),
    ]);
    if (!origin) return undefined;
    // A ref that exists but could not be counted is not "never pushed".
    return { state: ref ? 'differs' : 'unpushed' };
  }
  const [ahead, behind] = counts.split(/\s+/).map(Number);
  if (!Number.isInteger(ahead) || !Number.isInteger(behind)) return { state: 'differs' };
  if (ahead === 0 && behind === 0) return { state: 'pushed' };
  return { state: 'differs', divergence: { ahead, behind } };
}
