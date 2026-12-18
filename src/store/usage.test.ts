import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockStoreHarness } from './test-helpers';
import type { UsageState } from './types';
import type { UsageProvider, UsageResult } from '../ipc/types';

const { mockInvoke, listeners } = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
  listeners: new Map<string, () => void>(),
}));
const core = vi.hoisted(() => ({
  harness: undefined as MockStoreHarness<{ usage: Record<UsageProvider, UsageState> }> | undefined,
}));

const IDLE: UsageState = {
  fiveHour: null,
  sevenDay: null,
  fetchedAt: null,
  status: 'idle',
  error: null,
};

vi.mock('./core', async () => {
  const { createMockStoreHarness } = await import('./test-helpers');
  core.harness = createMockStoreHarness({ usage: { claude: { ...IDLE }, codex: { ...IDLE } } });
  return core.harness.moduleMock();
});
vi.mock('../lib/ipc', () => ({ invoke: mockInvoke }));
vi.mock('../../electron/ipc/channels', () => ({
  IPC: {
    GetClaudeUsage: 'get_claude_usage',
    GetCodexUsage: 'get_codex_usage',
    ClaudeUsageChanged: 'claude_usage_changed',
  },
}));

type Slice = typeof import('./usage');

const OK: UsageResult = {
  status: 'ok',
  fiveHour: { usedPercent: 40, resetsAt: 1_000 },
  sevenDay: { usedPercent: 10, resetsAt: 2_000 },
  fetchedAt: 500,
};

function state(provider: UsageProvider = 'claude'): UsageState {
  if (!core.harness) throw new Error('store harness not initialised');
  return core.harness.state().usage[provider];
}

describe('usage store slice', () => {
  let slice: Slice;

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-02T12:00:00Z'));
    mockInvoke.mockReset();
    listeners.clear();
    vi.stubGlobal('window', {
      electron: {
        ipcRenderer: {
          on: (channel: string, listener: () => void) => {
            listeners.set(channel, listener);
            return () => listeners.delete(channel);
          },
        },
      },
    });
    // The slice keeps its throttles and timer in module scope, so every test gets a fresh copy.
    vi.resetModules();
    slice = await import('./usage');
  });

  afterEach(() => {
    slice.stopUsagePolling();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('applies an ok result to the requested provider only', async () => {
    mockInvoke.mockResolvedValueOnce(OK);
    await slice.refreshUsage('codex');
    expect(mockInvoke).toHaveBeenCalledWith('get_codex_usage');
    expect(state('codex')).toEqual({
      fiveHour: OK.fiveHour,
      sevenDay: OK.sevenDay,
      creditUsage: null,
      fetchedAt: 500,
      status: 'ok',
      error: null,
    });
    expect(state('claude')).toEqual(IDLE);
  });

  it('drops the snapshot entirely when the login goes away', async () => {
    mockInvoke.mockResolvedValueOnce(OK);
    await slice.refreshUsage('claude');
    mockInvoke.mockResolvedValueOnce({ status: 'unavailable', reason: 'logged out' });
    await slice.refreshUsage('claude', { force: true });
    expect(state()).toEqual({
      fiveHour: null,
      sevenDay: null,
      creditUsage: null,
      fetchedAt: null,
      status: 'unavailable',
      error: 'logged out',
    });
  });

  it('keeps the last snapshot on a transient error', async () => {
    mockInvoke.mockResolvedValueOnce(OK);
    await slice.refreshUsage('claude');
    mockInvoke.mockResolvedValueOnce({ status: 'error', message: 'HTTP 429' });
    await slice.refreshUsage('claude', { force: true });
    expect(state()).toMatchObject({ fiveHour: OK.fiveHour, status: 'error', error: 'HTTP 429' });
  });

  it('turns a rejected IPC call into an error state', async () => {
    mockInvoke.mockRejectedValueOnce(new Error('bridge down'));
    await slice.refreshUsage('claude');
    expect(state()).toMatchObject({ status: 'error', error: 'bridge down' });
  });

  it('coalesces concurrent refreshes of one provider into one request', async () => {
    mockInvoke.mockResolvedValue(OK);
    await Promise.all([slice.refreshUsage('claude'), slice.refreshUsage('claude')]);
    expect(mockInvoke).toHaveBeenCalledTimes(1);
  });

  it('throttles back-to-back refreshes per provider unless forced', async () => {
    mockInvoke.mockResolvedValue(OK);
    await slice.refreshUsage('claude');
    vi.advanceTimersByTime(10_000);
    await slice.refreshUsage('claude');
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    // Another provider's throttle is independent.
    await slice.refreshUsage('codex');
    expect(mockInvoke).toHaveBeenCalledTimes(2);
    await slice.refreshUsage('claude', { force: true });
    expect(mockInvoke).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(30_000);
    await slice.refreshUsage('claude');
    expect(mockInvoke).toHaveBeenCalledTimes(4);
  });

  it('polls every provider every five minutes, starts once, and stops cleanly', async () => {
    mockInvoke.mockResolvedValue(OK);
    slice.startUsagePolling();
    slice.startUsagePolling();
    await vi.advanceTimersByTimeAsync(0);
    expect(mockInvoke.mock.calls.map(([channel]) => channel)).toEqual([
      'get_claude_usage',
      'get_codex_usage',
    ]);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(mockInvoke).toHaveBeenCalledTimes(4);
    slice.stopUsagePolling();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(mockInvoke).toHaveBeenCalledTimes(4);
  });

  it('re-reads Claude usage when the main process says it moved, until stopped', async () => {
    mockInvoke.mockResolvedValue(OK);
    slice.startUsagePolling();
    await vi.advanceTimersByTimeAsync(0);
    mockInvoke.mockClear();
    listeners.get('claude_usage_changed')?.();
    await vi.advanceTimersByTimeAsync(0);
    // A re-read only: asking for a fresh report here would answer every change with another.
    expect(mockInvoke.mock.calls).toEqual([['get_claude_usage', { reread: true }]]);
    slice.stopUsagePolling();
    expect(listeners.has('claude_usage_changed')).toBe(false);
  });

  it('maps the bundled Claude Code and Codex agents to their meters', () => {
    expect(slice.usageProviderForAgent('claude-code')).toBe('claude');
    expect(slice.usageProviderForAgent('codex')).toBe('codex');
    expect(slice.usageProviderForAgent('gemini')).toBeNull();
  });
});
