import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  addClaudeUsageFetcher,
  fetchClaudeUsage,
  onClaudeUsageChanged,
  parseClaudeStatusLine,
  recordClaudeStatusLine,
  recordClaudeUsageReport,
  requestClaudeUsageReport,
  resetClaudeUsage,
  seedClaudeUsageReport,
} from './claude-usage.js';

const NOW = 1_800_000_000_000;
const IN_AN_HOUR = NOW / 1000 + 3600;

function payload(rateLimits: unknown): unknown {
  return { session_id: 's', model: { id: 'm' }, rate_limits: rateLimits };
}

describe('parseClaudeStatusLine', () => {
  it('reads both windows in epoch seconds and clamps percentages', () => {
    expect(
      parseClaudeStatusLine(
        payload({
          five_hour: { used_percentage: 42.5, resets_at: IN_AN_HOUR },
          seven_day: { used_percentage: 120, resets_at: IN_AN_HOUR + 60 },
        }),
        NOW,
      ),
    ).toEqual({
      status: 'ok',
      fiveHour: { usedPercent: 42.5, resetsAt: IN_AN_HOUR * 1000 },
      sevenDay: { usedPercent: 100, resetsAt: (IN_AN_HOUR + 60) * 1000 },
      fetchedAt: NOW,
    });
  });

  it('keeps a window that arrives alone', () => {
    const parsed = parseClaudeStatusLine(payload({ seven_day: { used_percentage: 3 } }), NOW);
    expect(parsed).toMatchObject({
      fiveHour: null,
      sevenDay: { usedPercent: 3, resetsAt: null },
    });
  });

  it('reads a gateway spend limit once its dollar figures arrive', () => {
    expect(
      parseClaudeStatusLine(
        payload({ spend_limit: { used_percentage: 63, used_usd: 314.12, limit_usd: 500 } }),
        NOW,
      ),
    ).toMatchObject({
      creditUsage: { used: 314.12, limit: 500, currency: 'USD', usedPercent: 63 },
    });
    expect(parseClaudeStatusLine(payload({ spend_limit: { used_percentage: 63 } }), NOW)).toBe(
      null,
    );
  });

  it('returns null without rate limits, as for an API-key session', () => {
    expect(parseClaudeStatusLine({ session_id: 's' }, NOW)).toBeNull();
    expect(parseClaudeStatusLine(payload({}), NOW)).toBeNull();
    expect(parseClaudeStatusLine(payload('nope'), NOW)).toBeNull();
    expect(parseClaudeStatusLine(null, NOW)).toBeNull();
  });
});

describe('fetchClaudeUsage', () => {
  afterEach(() => resetClaudeUsage());

  it('is unavailable until a session reports, then serves the last report', () => {
    expect(fetchClaudeUsage(NOW).status).toBe('unavailable');
    recordClaudeStatusLine(
      payload({ five_hour: { used_percentage: 10, resets_at: IN_AN_HOUR } }),
      NOW,
    );
    expect(fetchClaudeUsage(NOW + 1000)).toEqual({
      status: 'ok',
      fiveHour: { usedPercent: 10, resetsAt: IN_AN_HOUR * 1000 },
      sevenDay: null,
      fetchedAt: NOW,
    });
  });

  it('drops windows whose reset has passed', () => {
    recordClaudeStatusLine(
      payload({
        five_hour: { used_percentage: 10, resets_at: IN_AN_HOUR },
        seven_day: { used_percentage: 20, resets_at: IN_AN_HOUR + 86_400 },
      }),
      NOW,
    );
    const later = (IN_AN_HOUR + 1) * 1000;
    expect(fetchClaudeUsage(later)).toMatchObject({
      fiveHour: null,
      sevenDay: { usedPercent: 20 },
    });
    expect(fetchClaudeUsage((IN_AN_HOUR + 86_401) * 1000).status).toBe('unavailable');
  });

  it('reports a change only when the numbers move', () => {
    const report = payload({ five_hour: { used_percentage: 10, resets_at: IN_AN_HOUR } });
    expect(recordClaudeStatusLine(report, NOW)).toBe(true);
    expect(recordClaudeStatusLine(report, NOW + 300)).toBe(false);
    expect(
      recordClaudeStatusLine(
        payload({ five_hour: { used_percentage: 11, resets_at: IN_AN_HOUR } }),
        NOW + 600,
      ),
    ).toBe(true);
    expect(recordClaudeStatusLine({ session_id: 's' }, NOW + 900)).toBe(false);
    expect(fetchClaudeUsage(NOW + 1000)).toMatchObject({ fiveHour: { usedPercent: 11 } });
  });

  it('tells the renderer at most once a minute that repeated numbers are still current', () => {
    const report = payload({ five_hour: { used_percentage: 10, resets_at: IN_AN_HOUR } });
    expect(recordClaudeStatusLine(report, NOW)).toBe(true);
    expect(recordClaudeStatusLine(report, NOW + 30_000)).toBe(false);
    expect(recordClaudeStatusLine(report, NOW + 59_000)).toBe(false);
    expect(recordClaudeStatusLine(report, NOW + 60_000)).toBe(true);
    expect(recordClaudeStatusLine(report, NOW + 61_000)).toBe(false);
    expect(fetchClaudeUsage(NOW + 61_000)).toMatchObject({ fetchedAt: NOW + 61_000 });
  });

  it('keeps the newer numbers when an idle session repeats its older ones', () => {
    // An idle session's status line re-runs (cache expiry, mode change) with the
    // numbers from its last answer, after a busier session has reported higher ones.
    recordClaudeStatusLine(
      payload({
        five_hour: { used_percentage: 60, resets_at: IN_AN_HOUR },
        seven_day: { used_percentage: 30, resets_at: IN_AN_HOUR + 86_400 },
      }),
      NOW,
    );
    expect(
      recordClaudeStatusLine(
        payload({
          five_hour: { used_percentage: 20, resets_at: IN_AN_HOUR },
          seven_day: { used_percentage: 25, resets_at: IN_AN_HOUR + 86_400 },
        }),
        NOW + 1000,
      ),
    ).toBe(false);
    expect(fetchClaudeUsage(NOW + 2000)).toMatchObject({
      fiveHour: { usedPercent: 60 },
      sevenDay: { usedPercent: 30 },
      fetchedAt: NOW,
    });
    recordClaudeStatusLine(
      payload({
        five_hour: { used_percentage: 60, resets_at: IN_AN_HOUR },
        seven_day: { used_percentage: 30, resets_at: IN_AN_HOUR + 86_400 },
      }),
      NOW + 3000,
    );
    expect(fetchClaudeUsage(NOW + 4000)).toMatchObject({ fetchedAt: NOW + 3000 });
  });

  it('takes a lower number from a newer window', () => {
    recordClaudeStatusLine(
      payload({ five_hour: { used_percentage: 90, resets_at: IN_AN_HOUR } }),
      NOW,
    );
    recordClaudeStatusLine(
      payload({ five_hour: { used_percentage: 5, resets_at: IN_AN_HOUR + 18_000 } }),
      NOW + 1000,
    );
    // The idle session's report from the window before must not bring 90% back.
    recordClaudeStatusLine(
      payload({ five_hour: { used_percentage: 90, resets_at: IN_AN_HOUR } }),
      NOW + 2000,
    );
    expect(fetchClaudeUsage(NOW + 3000)).toMatchObject({
      fiveHour: { usedPercent: 5, resetsAt: (IN_AN_HOUR + 18_000) * 1000 },
    });
  });

  it('treats a reset time that drifts a little as the same window', () => {
    recordClaudeStatusLine(
      payload({ five_hour: { used_percentage: 60, resets_at: IN_AN_HOUR } }),
      NOW,
    );
    recordClaudeStatusLine(
      payload({ five_hour: { used_percentage: 65, resets_at: IN_AN_HOUR - 1 } }),
      NOW + 1000,
    );
    recordClaudeStatusLine(
      payload({ five_hour: { used_percentage: 40, resets_at: IN_AN_HOUR + 1 } }),
      NOW + 2000,
    );
    expect(fetchClaudeUsage(NOW + 3000)).toMatchObject({ fiveHour: { usedPercent: 65 } });
  });

  it('takes the newest arrival when a report has no reset time', () => {
    recordClaudeStatusLine(
      payload({ five_hour: { used_percentage: 60, resets_at: IN_AN_HOUR } }),
      NOW,
    );
    recordClaudeStatusLine(payload({ five_hour: { used_percentage: 10 } }), NOW + 1000);
    expect(fetchClaudeUsage(NOW + 2000)).toMatchObject({
      fiveHour: { usedPercent: 10, resetsAt: null },
    });
  });

  it('keeps a window a later report leaves out', () => {
    recordClaudeStatusLine(
      payload({
        five_hour: { used_percentage: 10, resets_at: IN_AN_HOUR },
        seven_day: { used_percentage: 30, resets_at: IN_AN_HOUR + 86_400 },
      }),
      NOW,
    );
    recordClaudeStatusLine(
      payload({ five_hour: { used_percentage: 10, resets_at: IN_AN_HOUR } }),
      NOW + 1000,
    );
    expect(fetchClaudeUsage(NOW + 2000)).toMatchObject({
      sevenDay: { usedPercent: 30 },
      fetchedAt: NOW + 1000,
    });
  });
});

describe('recordClaudeUsageReport', () => {
  afterEach(() => resetClaudeUsage());

  it('reads the /usage report a chat session fetches: percentages and ISO reset times', () => {
    const report = {
      rate_limits_available: true,
      rate_limits: {
        five_hour: { utilization: 37, resets_at: '2027-01-15T10:00:00.000Z' },
        seven_day: { utilization: 12, resets_at: '2027-01-20T08:00:00.000Z' },
      },
    };
    expect(recordClaudeUsageReport(report, NOW)).toBe(true);
    expect(fetchClaudeUsage(NOW)).toMatchObject({
      status: 'ok',
      fiveHour: { usedPercent: 37, resetsAt: Date.UTC(2027, 0, 15, 10) },
      sevenDay: { usedPercent: 12, resetsAt: Date.UTC(2027, 0, 20, 8) },
      fetchedAt: NOW,
    });
  });

  it('ignores a report without plan limits, as for an API-key session', () => {
    expect(recordClaudeUsageReport({ rate_limits_available: false, rate_limits: null }, NOW)).toBe(
      false,
    );
    expect(recordClaudeUsageReport(undefined, NOW)).toBe(false);
    expect(fetchClaudeUsage(NOW).status).toBe('unavailable');
  });

  it('tells the listener only when the numbers move, whichever source reported them', () => {
    const listener = vi.fn();
    const stop = onClaudeUsageChanged(listener);
    const report = { rate_limits: { five_hour: { utilization: 5, resets_at: null } } };
    recordClaudeUsageReport(report, NOW);
    recordClaudeUsageReport(report, NOW + 1000);
    recordClaudeStatusLine(payload({ five_hour: { used_percentage: 6 } }), NOW + 2000);
    expect(listener).toHaveBeenCalledTimes(2);
    stop();
    recordClaudeStatusLine(payload({ five_hour: { used_percentage: 7 } }), NOW + 3000);
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

describe('Claude usage fetch schedule', () => {
  afterEach(() => {
    resetClaudeUsage();
    vi.useRealTimers();
  });

  it('fetches now, then once at the end of the gap for every turn inside it', async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn(async () => {});
    addClaudeUsageFetcher(fetcher);
    requestClaudeUsageReport();
    await vi.advanceTimersByTimeAsync(10_000);
    requestClaudeUsageReport();
    await vi.advanceTimersByTimeAsync(5_000);
    requestClaudeUsageReport();
    expect(fetcher).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('runs a queued catch-up through another chat when the one that asked closes', async () => {
    vi.useFakeTimers();
    const first = vi.fn(async () => {});
    const second = vi.fn(async () => {});
    addClaudeUsageFetcher(first);
    const withdrawSecond = addClaudeUsageFetcher(second);
    requestClaudeUsageReport();
    expect(second).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10_000);
    requestClaudeUsageReport();
    withdrawSecond();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('seeds an empty meter once, without delaying the first turn', () => {
    const fetcher = vi.fn(async () => {});
    addClaudeUsageFetcher(fetcher);
    seedClaudeUsageReport();
    seedClaudeUsageReport();
    expect(fetcher).toHaveBeenCalledTimes(1);
    requestClaudeUsageReport();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('does not seed a meter that already has numbers', () => {
    recordClaudeStatusLine(payload({ five_hour: { used_percentage: 5 } }));
    const fetcher = vi.fn(async () => {});
    addClaudeUsageFetcher(fetcher);
    seedClaudeUsageReport();
    expect(fetcher).not.toHaveBeenCalled();
  });
});
