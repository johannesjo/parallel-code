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
let lastNoticeAt = -Infinity;

// A repeat of the kept numbers still moves "Updated …" in the bar, but the status
// line repeats on every streamed update, so the renderer hears of that this often at most.
const CONFIRMED_NOTICE_MS = 60_000;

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
 * session has reported. Returns true, and tells the listeners, when the windows
 * changed or a confirmation makes a minute-old report current: the status line
 * re-runs on every update of a streaming session, almost always with the same numbers.
 */
export function recordClaudeStatusLine(body: unknown, now = Date.now()): boolean {
  const changed = record(parseClaudeStatusLine(body, now), now);
  if (changed) {
    lastNoticeAt = now;
    changeListeners.forEach((listener) => listener());
  }
  return changed;
}

function record(parsed: UsageResult | null, now: number): boolean {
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
    return now - lastNoticeAt >= CONFIRMED_NOTICE_MS;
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

// The report comes from the claude.ai usage endpoint; with many chats finishing
// turns at once, one fetch in this gap is current enough.
const REPORT_GAP_MS = 30_000;

/** Fetches and records a `/usage` report through one live chat; never rejects. */
type UsageFetcher = () => Promise<void>;

const fetchers = new Set<UsageFetcher>();
let lastFetchAt = -Infinity;
let catchUp: ReturnType<typeof setTimeout> | undefined;
let seeded = false;

/** The newest live chat. Any will do: chats share the app's Claude login. */
function newestFetcher(): UsageFetcher | undefined {
  return [...fetchers].pop();
}

function fetchNow(now: number): void {
  const fetcher = newestFetcher();
  if (!fetcher) return;
  lastFetchAt = now;
  void fetcher();
}

/** Offers a live chat to fetch reports through. Returns the withdrawal, for when it closes. */
export function addClaudeUsageFetcher(fetcher: UsageFetcher): () => void {
  fetchers.add(fetcher);
  return () => fetchers.delete(fetcher);
}

/**
 * Asks for a report after a turn: now if the gap allows, else one shared catch-up
 * at its end, so a turn that ends inside the gap still counts. The catch-up runs
 * through whichever chat is still live then, so closing a chat cannot drop it.
 */
export function requestClaudeUsageReport(now = Date.now()): void {
  if (catchUp) return;
  const wait = lastFetchAt + REPORT_GAP_MS - now;
  if (wait <= 0) {
    fetchNow(now);
    return;
  }
  catchUp = setTimeout(() => {
    catchUp = undefined;
    fetchNow(Date.now());
  }, wait);
}

/**
 * Fills an empty meter once, when the first chat connects, without using up the
 * gap: that chat's first turn would otherwise wait for the gap to end.
 */
export function seedClaudeUsageReport(): void {
  if (seeded || latest) return;
  seeded = true;
  const fetcher = newestFetcher();
  if (fetcher) void fetcher();
}

/** Forgets the last report, the fetch schedule and the listeners. For tests. */
export function resetClaudeUsage(): void {
  latest = null;
  changeListeners = new Set();
  lastNoticeAt = -Infinity;
  fetchers.clear();
  lastFetchAt = -Infinity;
  clearTimeout(catchUp);
  catchUp = undefined;
  seeded = false;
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
