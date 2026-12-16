import { describe, expect, it } from 'vitest';
import {
  QUICK_EXIT_MS,
  RESTART_BACKOFF_MS,
  RESTART_RESET_UPTIME_MS,
  planRestart,
} from './project-chat-restart';

const fresh = { startedAt: 0, resumed: false };
const resumed = { startedAt: 0, resumed: true };

describe('planRestart', () => {
  it('waits longer after each restart in a row, up to the last step', () => {
    const delays = [0, 1, 2, 3, 4, 9].map(
      (attempts) => planRestart(attempts, fresh, 1_000).delayMs,
    );
    expect(delays).toEqual([5_000, 30_000, 120_000, 600_000, 600_000, 600_000]);
    expect(RESTART_BACKOFF_MS.at(-1)).toBe(600_000);
  });

  it('counts the restart it plans', () => {
    expect(planRestart(0, fresh, 1_000).attempts).toBe(1);
    expect(planRestart(2, fresh, 1_000).attempts).toBe(3);
  });

  it('starts the backoff over after a long run', () => {
    expect(planRestart(3, fresh, RESTART_RESET_UPTIME_MS)).toEqual({
      delayMs: 5_000,
      resume: true,
      attempts: 1,
    });
    expect(planRestart(3, fresh, RESTART_RESET_UPTIME_MS - 1).delayMs).toBe(600_000);
  });

  it('resumes the conversation, unless a resume exited again at once', () => {
    expect(planRestart(0, fresh, 1_000).resume).toBe(true);
    expect(planRestart(0, resumed, QUICK_EXIT_MS - 1).resume).toBe(false);
    expect(planRestart(0, resumed, QUICK_EXIT_MS).resume).toBe(true);
  });
});
