import type { VerificationRun } from '../ipc/shared-types.js';

/** The placeholder both the renderer and the coordinator show while a run is
 *  in flight, before the main process reports the result. */
export function pendingVerificationRun(command: string): VerificationRun {
  return {
    command,
    status: 'running',
    exitCode: null,
    headSha: null,
    dirty: false,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    outputTail: '',
  };
}

/** Why the runner cancelled an automatic run before starting it: the tree no
 *  longer matched the commit it was meant for. */
export const HELD_RUN_MESSAGE =
  'Automatic check held: the worktree changed since the change scan. Run this check explicitly.';

/** Why the main process refused a run: the coordinator is closing its task. */
export const CLOSING_RUN_MESSAGE = 'Not started: the task is being closed.';

/** The result of a run refused because its task is closing. It is a cancelled run and not a
 *  thrown error, which would be kept as a result about the code. */
export function closingVerificationRun(command: string): VerificationRun {
  const run = pendingVerificationRun(command);
  return {
    ...run,
    status: 'cancelled',
    finishedAt: run.startedAt,
    message: CLOSING_RUN_MESSAGE,
  };
}
