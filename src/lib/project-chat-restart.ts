// With "Keep Project chat running", the app restarts Project chat's session
// when it exits: after 5 seconds, 30 seconds, 2 minutes, then every 10 minutes,
// starting from 5 seconds again once a session has run for 10 minutes. A
// restart resumes the conversation, except right after a resume that exited
// again within 30 seconds: that conversation is what fails, so the next
// session starts fresh.

export const RESTART_BACKOFF_MS = [5_000, 30_000, 120_000, 600_000] as const;
/** A session that ran this long starts the backoff over. */
export const RESTART_RESET_UPTIME_MS = 600_000;
/** A resumed session that exits sooner than this is not resumed again. */
export const QUICK_EXIT_MS = 30_000;

export interface ProjectChatRun {
  /** When the app saw the session start. */
  startedAt: number;
  /** The session resumed an earlier conversation. */
  resumed: boolean;
}

export interface PlannedRestart {
  delayMs: number;
  resume: boolean;
  /** Restarts in a row, this one included. */
  attempts: number;
}

/** The restart after `run` exited at `exitedAt`, `attempts` restarts in a row. */
export function planRestart(
  attempts: number,
  run: ProjectChatRun,
  exitedAt: number,
): PlannedRestart {
  const uptime = exitedAt - run.startedAt;
  const before = uptime >= RESTART_RESET_UPTIME_MS ? 0 : attempts;
  return {
    delayMs: RESTART_BACKOFF_MS[Math.min(before, RESTART_BACKOFF_MS.length - 1)],
    resume: !(run.resumed && uptime < QUICK_EXIT_MS),
    attempts: before + 1,
  };
}
