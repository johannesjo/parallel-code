/**
 * Runs a Project chat schedule's "Only when this changes" check: the user's own
 * command in the project root, like a verify run. Its own runner, so a check
 * never queues behind a task's test suite and a slow check never holds one up.
 * Whether the output changed is the renderer's call; see src/lib/schedule-check.ts.
 */

import { assertString, validatePath } from './validate.js';
import { createVerificationRunner, validateVerifyCommand } from './verify.js';
import type { VerificationRun } from './shared-types.js';

/** A check is meant to be cheap; one that hangs is stopped and the run counts as failed. */
export const SCHEDULE_CHECK_TIMEOUT_MS = 60_000;

/** Checks of every project together: a few at once, the rest wait their turn. */
export const scheduleCheckRunner = createVerificationRunner({ maxConcurrent: 2 });

/** Validates the renderer's request and runs the check; one run per schedule at a time. */
export function runScheduleCheck(args: Record<string, unknown>): Promise<VerificationRun> {
  const { projectRoot, scheduleId, taskId, command } = args;
  validatePath(projectRoot, 'projectRoot');
  assertString(projectRoot, 'projectRoot');
  assertString(scheduleId, 'scheduleId');
  assertString(taskId, 'taskId');
  validateVerifyCommand(command);
  return scheduleCheckRunner.start({
    key: `schedule-check:${scheduleId}`,
    // Counted toward Project chat in the Resources panel: it is what the check wakes.
    taskId,
    worktreePath: projectRoot,
    command,
    timeoutMs: SCHEDULE_CHECK_TIMEOUT_MS,
    lowPriority: true,
  });
}
