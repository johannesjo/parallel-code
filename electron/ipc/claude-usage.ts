import type { CreditUsage, UsageResult, UsageWindow } from './shared-types.js';
import { clampPercent, finite, parseResetsAt } from './usage-shared.js';

/**
 * The rate-limit windows Claude Code shows under `/usage`, as the CLI itself
 * reports them to the status line command the app registers (`rate_limits` in
 * the status line's stdin JSON). The app never reads the Claude login or calls
 * Anthropic for them: the CLI sends the numbers only to Pro/Max logins (or
 * behind a gateway with a spend limit), and only after a session's first
 * response. Chat sessions run no status line; they ask their CLI for its `/usage`
 * report on connect and after a turn instead (`recordClaudeUsageReport`). Until
 * either source has reported, the bar stays hidden.
 */

interface RateWindowJson {
  used_percentage?: unknown;
  resets_at?: unknown;
}

interface SpendLimitJson extends RateWindowJson {
  used_usd?: unknown;
  limit_usd?: unknown;
}

let latest: Extract<UsageResult, { status: 'ok' }> | null = null;
let changeListeners = new Set<() => void>();
let lastReportClaimAt = -Infinity;

// The report comes from the claude.ai usage endpoint; with many chats finishing
// turns at once, one fetch in this gap is current enough.
const REPORT_GAP_MS = 30_000;

/** Calls `listener` whenever the kept windows change. Returns the unsubscribe. */
export function onClaudeUsageChanged(listener: () => void): () => void {
  changeListeners.add(listener);
  return () => changeListeners.delete(listener);
}

function parseWindow(value: unknown): UsageWindow | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as RateWindowJson;
  const usedPercent = finite(raw.used_percentage);
  if (usedPercent === null) return null;
  return { usedPercent: clampPercent(usedPercent), resetsAt: parseResetsAt(raw.resets_at) };
}

/** A gateway spend limit, once the CLI has its dollar figures; the percentage alone arrives first. */
function parseSpendLimit(value: unknown): CreditUsage | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as SpendLimitJson;
  const used = finite(raw.used_usd);
  if (used === null) return null;
  const percent = finite(raw.used_percentage);
  return {
    used,
    limit: finite(raw.limit_usd),
    currency: 'USD',
    usedPercent: percent !== null ? clampPercent(percent) : null,
  };
}

/** Reads the `rate_limits` of a status line payload. Null when it carries none. */
export function parseClaudeStatusLine(body: unknown, now = Date.now()): UsageResult | null {
  if (typeof body !== 'object' || body === null) return null;
  const limits = (body as { rate_limits?: unknown }).rate_limits;
  if (typeof limits !== 'object' || limits === null) return null;
  const raw = limits as { five_hour?: unknown; seven_day?: unknown; spend_limit?: unknown };
  const fiveHour = parseWindow(raw.five_hour);
  const sevenDay = parseWindow(raw.seven_day);
  const creditUsage = parseSpendLimit(raw.spend_limit);
  if (!fiveHour && !sevenDay && !creditUsage) return null;
  return {
    status: 'ok',
    fiveHour,
    sevenDay,
    ...(creditUsage ? { creditUsage } : {}),
    fetchedAt: now,
  };
}

function sameWindow(a: UsageWindow | null, b: UsageWindow | null): boolean {
  return a?.usedPercent === b?.usedPercent && a?.resetsAt === b?.resetsAt;
}

function sameCredit(a: CreditUsage | null | undefined, b: CreditUsage | null | undefined): boolean {
  return (
    a?.used === b?.used &&
    a?.limit === b?.limit &&
    a?.currency === b?.currency &&
    a?.usedPercent === b?.usedPercent
  );
}

// A window starts no earlier than the previous one resets and lasts at least five
// hours, so resets this close together are one window reported with some drift.
const SAME_WINDOW_MS = 60 * 60_000;

/**
 * The fresher of two reports of one window. Every session re-sends the numbers
 * from its own last answer whenever its status line re-runs, idle ones too (on
 * prompt-cache expiry, a mode change), so arrival order says nothing about age.
 * Usage only grows within a window and a later window resets later, so the
 * later window wins, then the higher share.
 * shortcut: no account identity in the payload, so after switching to a login
 * with less usage (or a mid-window reduction) the old numbers stay until their
 * window resets — key reports by session and age them out if that matters.
 */
function newerWindow(kept: UsageWindow | null, next: UsageWindow | null): UsageWindow | null {
  if (!kept || !next) return kept ?? next;
  // Without a reset time the order cannot be told; the newest arrival wins, as before.
  if (kept.resetsAt === null || next.resetsAt === null) return next;
  if (Math.abs(kept.resetsAt - next.resetsAt) > SAME_WINDOW_MS) {
    return kept.resetsAt > next.resetsAt ? kept : next;
  }
  return kept.usedPercent > next.usedPercent ? kept : next;
}

/** Whether a report repeats the kept numbers for every window it carries. */
function confirmsKept(report: UsageWindow | null, kept: UsageWindow | null): boolean {
  return report === null || sameWindow(report, kept);
}

/**
 * Records a status line payload, keeping per window the freshest numbers any
 * session has reported. Returns true when the windows changed, so the caller
 * tells the renderer only then: the status line re-runs on every update of a
 * streaming session, almost always with the same numbers.
 */
export function recordClaudeStatusLine(body: unknown, now = Date.now()): boolean {
  const changed = record(parseClaudeStatusLine(body, now));
  if (changed) changeListeners.forEach((listener) => listener());
  return changed;
}

function record(parsed: UsageResult | null): boolean {
  if (parsed?.status !== 'ok') return false;
  const fiveHour = newerWindow(latest?.fiveHour ?? null, parsed.fiveHour);
  const sevenDay = newerWindow(latest?.sevenDay ?? null, parsed.sevenDay);
  const merged = { ...parsed, fiveHour, sevenDay };
  if (
    !latest ||
    !sameWindow(latest.fiveHour, fiveHour) ||
    !sameWindow(latest.sevenDay, sevenDay) ||
    !sameCredit(latest.creditUsage, parsed.creditUsage)
  ) {
    latest = merged;
    return true;
  }
  // A session confirming the kept numbers makes them current; an older repeat does not.
  if (confirmsKept(parsed.fiveHour, fiveHour) && confirmsKept(parsed.sevenDay, sevenDay)) {
    latest = merged;
  }
  return false;
}

interface ReportWindowJson {
  utilization?: unknown;
  resets_at?: unknown;
}

function reportWindow(value: unknown): RateWindowJson | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const raw = value as ReportWindowJson;
  return { used_percentage: raw.utilization, resets_at: raw.resets_at };
}

/**
 * Records the CLI's `/usage` report (the SDK's get-usage control reply) as if a
 * status line had sent it: the same windows, as percentages with ISO reset times.
 * A report without plan limits (API key, Bedrock, Vertex) records nothing.
 */
export function recordClaudeUsageReport(report: unknown, now = Date.now()): boolean {
  if (typeof report !== 'object' || report === null) return false;
  const limits = (report as { rate_limits?: unknown }).rate_limits;
  if (typeof limits !== 'object' || limits === null) return false;
  const raw = limits as { five_hour?: unknown; seven_day?: unknown };
  return recordClaudeStatusLine(
    {
      rate_limits: {
        five_hour: reportWindow(raw.five_hour),
        seven_day: reportWindow(raw.seven_day),
      },
    },
    now,
  );
}

/**
 * When the caller should fetch a `/usage` report: 0 for now, else the wait in ms
 * for the next free slot, so a turn that ends inside the gap is still counted.
 * Null when another chat already holds that slot, as its fetch will cover this turn.
 */
export function claimClaudeUsageReport(now = Date.now()): number | null {
  if (lastReportClaimAt > now) return null;
  const wait = Math.max(0, lastReportClaimAt + REPORT_GAP_MS - now);
  lastReportClaimAt = now + wait;
  return wait;
}

/** Forgets the last report, the fetch gap and the listeners. For tests. */
export function resetClaudeUsage(): void {
  latest = null;
  lastReportClaimAt = -Infinity;
  changeListeners = new Set();
}

function current(window: UsageWindow | null, now: number): UsageWindow | null {
  // The CLI drops a window once it resets, so a passed reset means a stale number.
  return window && window.resetsAt !== null && window.resetsAt <= now ? null : window;
}

/** The last windows a Claude Code session reported, minus any that have since reset. */
export function fetchClaudeUsage(now = Date.now()): UsageResult {
  if (!latest) {
    return { status: 'unavailable', reason: 'No Claude Code session has reported usage yet' };
  }
  const fiveHour = current(latest.fiveHour, now);
  const sevenDay = current(latest.sevenDay, now);
  if (!fiveHour && !sevenDay && !latest.creditUsage) {
    return { status: 'unavailable', reason: 'Claude Code usage windows have reset' };
  }
  return { ...latest, fiveHour, sevenDay };
}
