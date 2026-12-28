import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import type { CardCheckResult, VerificationRun } from '../ipc/types';

const { FakeChannel, mockInvoke, mockDiff, mockCheck } = vi.hoisted(() => ({
  FakeChannel: class {
    onmessage: ((message: string) => void) | null = null;
    dispose = vi.fn();
  },
  mockInvoke: vi.fn(),
  mockDiff: { reads: [] as string[] },
  mockCheck: { command: 'npm run check' },
}));
vi.mock('../lib/ipc', () => ({ Channel: FakeChannel, invoke: mockInvoke }));
vi.mock('../lib/load-task-diff', () => ({
  loadTaskDiff: () =>
    Promise.resolve({ rawDiff: mockDiff.reads.shift() ?? 'diff --git a/x b/x\n+x', cwd: '/wt' }),
  getTaskDiffBaseBranch: (_mode: string, base?: string) => base,
}));
vi.mock('./projects', () => ({ getProjectPath: () => '/repo' }));
vi.mock('./check-suite-state', () => ({
  getTaskChecks: () => [{ id: 'verify', name: 'Check', kind: 'static', ...mockCheck }],
}));

import { readCard } from '../lib/card-display';
import type { CardValues } from '../lib/cards';
import { checkCard } from '../lib/check-card';
import { diffFingerprint } from '../lib/diff-excerpt';
import {
  getCheckCardRun,
  runAfterTurnCheckCards,
  runCheckCard,
  runFinishCheckCards,
} from './card-checks';
import { cardTaskState } from './app-facts';
import { applyAgentHookEvent } from './agentHookStatus';
import { saveCard } from './cards';
import { setStore, store } from './core';
import { forgetTask } from './tasks';
import type { Task } from './types';

const CARD = checkCard({ id: 'verify', name: 'Check' });
const OLD: CardValues = {
  at: 1,
  values: { result: { type: 'status', rows: [{ state: 'ok', text: 'Passed' }] } },
};

function result(over: Partial<VerificationRun>): CardCheckResult {
  return {
    run: {
      command: 'npm run check',
      status: 'failed',
      exitCode: 1,
      headSha: 'a',
      dirty: false,
      headShaAfter: 'a',
      dirtyAfter: false,
      startedAt: '2026-01-01T10:00:00.000Z',
      finishedAt: '2026-01-01T10:00:05.000Z',
      outputTail: 'lint: 2 errors',
      ...over,
    },
  };
}

/** The channel the given run's start arrives on. */
function startChannel(call: number): InstanceType<typeof FakeChannel> {
  return mockInvoke.mock.calls[call][1].onStart;
}

beforeEach(() => {
  mockInvoke.mockReset();
  setStore('cardDefinitions', [CARD]);
  setStore('tasks', {
    t1: {
      id: 't1',
      name: 'Fix login',
      projectId: 'p1',
      worktreePath: '/wt',
      gitIsolation: 'worktree',
      baseBranch: 'main',
      agentIds: [],
      cards: { [CARD.id]: OLD },
    } as unknown as Task,
  });
});

describe('runCheckCard', () => {
  it('shows the result, made from the code read before the run', async () => {
    mockInvoke.mockResolvedValue(result({}));
    await runCheckCard('t1', CARD.id);
    expect(mockInvoke.mock.calls[0][1]).toMatchObject({
      command: 'npm run check',
      mode: 'exit-code',
      taskName: 'Fix login',
      baseBranch: 'main',
      diff: 'diff --git a/x b/x\n+x',
      previous: JSON.stringify(OLD.values),
      // Started by a click: the main process runs it in a Docker task's folder too.
      askedByUser: true,
    });
    const values = store.tasks.t1.cards?.[CARD.id];
    expect(values?.values.result).toEqual({
      type: 'status',
      rows: [{ state: 'fail', text: 'Failed', value: 'exit 1 · 5 s' }],
    });
    expect(values?.fingerprint).toBe(diffFingerprint('diff --git a/x b/x\n+x'));
    expect(getCheckCardRun('t1', CARD.id)).toEqual({
      changed: false,
      outputTail: 'lint: 2 errors',
    });
  });

  it('is queued until the runner reports the start, then running until the result', async () => {
    let finish: (value: CardCheckResult) => void = () => undefined;
    mockInvoke.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const run = runCheckCard('t1', CARD.id);
    expect(getCheckCardRun('t1', CARD.id)).toMatchObject({ running: true, queued: true });
    await vi.waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(1));
    expect(getCheckCardRun('t1', CARD.id)).toMatchObject({ running: true, queued: true });

    const start = startChannel(0);
    start.onmessage?.('2026-01-01T10:00:00.000Z');
    expect(getCheckCardRun('t1', CARD.id)).toMatchObject({ running: true, queued: false });

    finish(result({}));
    await run;
    expect(getCheckCardRun('t1', CARD.id)).toEqual({
      changed: false,
      outputTail: 'lint: 2 errors',
    });
    expect(start.dispose).toHaveBeenCalled();
  });

  it('leaves no queued mark on a run that fails before it starts', async () => {
    mockInvoke.mockRejectedValueOnce(new Error('no shell'));
    await runCheckCard('t1', CARD.id);
    expect(getCheckCardRun('t1', CARD.id)).toEqual({ error: 'no shell' });
    expect(startChannel(0).dispose).toHaveBeenCalled();
  });

  it('ignores the start of a run a newer one replaced', async () => {
    const finish: ((value: CardCheckResult) => void)[] = [];
    mockInvoke.mockImplementation(() => new Promise((resolve) => finish.push(resolve)));
    const first = runCheckCard('t1', CARD.id);
    const second = runCheckCard('t1', CARD.id);
    await vi.waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(2));
    startChannel(0).onmessage?.('2026-01-01T10:00:00.000Z');
    expect(getCheckCardRun('t1', CARD.id).queued).toBe(true);
    startChannel(1).onmessage?.('2026-01-01T10:00:01.000Z');
    expect(getCheckCardRun('t1', CARD.id).queued).toBe(false);
    for (const end of finish) end(result({}));
    await Promise.all([first, second]);
  });

  it('marks a result the code changed under', async () => {
    mockInvoke.mockResolvedValue(result({ status: 'passed', exitCode: 0, dirtyAfter: true }));
    await runCheckCard('t1', CARD.id);
    expect(getCheckCardRun('t1', CARD.id).changed).toBe(true);
  });

  it('marks a result the code changed under on a tree that was already dirty', async () => {
    mockDiff.reads = ['diff --git a/x b/x\n+x', 'diff --git a/x b/x\n+x\n+edited'];
    mockInvoke.mockResolvedValue(
      result({ status: 'passed', exitCode: 0, dirty: true, dirtyAfter: true }),
    );
    await runCheckCard('t1', CARD.id);
    expect(getCheckCardRun('t1', CARD.id).changed).toBe(true);
    // Pins, summaries and the popover read the stored result, so it must read as outdated too.
    const card = readCard(CARD, cardTaskState(store.tasks.t1), 'haiku');
    expect(card.outdated).toBe(true);
  });

  it('keeps the previous values when the run times out', async () => {
    mockInvoke.mockResolvedValue(
      result({ status: 'timed_out', message: 'Timed out after 10 min' }),
    );
    await runCheckCard('t1', CARD.id);
    expect(store.tasks.t1.cards?.[CARD.id]).toEqual(OLD);
    expect(getCheckCardRun('t1', CARD.id).error).toBe('Timed out after 10 min');
  });

  it('drops the result of a run whose card was saved meanwhile', async () => {
    let finish: (value: CardCheckResult) => void = () => undefined;
    mockInvoke.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const run = runCheckCard('t1', CARD.id);
    await vi.waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(1));
    saveCard({ ...structuredClone(CARD), slots: [{ id: 'note', type: 'line', label: 'Note' }] });
    finish(result({}));
    await run;
    expect(store.tasks.t1.cards?.[CARD.id]?.values.result).toBeUndefined();
  });

  it('forgets the runs of a task that closes, and the result of one still going', async () => {
    let finish: (value: CardCheckResult) => void = () => undefined;
    mockInvoke
      .mockResolvedValue(undefined)
      .mockResolvedValueOnce(result({}))
      .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    await runCheckCard('t1', CARD.id);
    const run = runCheckCard('t1', CARD.id);
    await vi.waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(2));
    forgetTask('t1', []);
    expect(getCheckCardRun('t1', CARD.id)).toEqual({});
    finish(result({}));
    await run;
    expect(getCheckCardRun('t1', CARD.id)).toEqual({});
  });

  it('starts nothing for a task that began to close while its diff was read', async () => {
    const run = runCheckCard('t1', CARD.id);
    setStore('tasks', 't1', 'closingStatus', 'closing');
    await run;
    expect(mockInvoke).not.toHaveBeenCalled();
    // The close can still be refused; the card must not stay queued then.
    expect(getCheckCardRun('t1', CARD.id)).toEqual({});
  });

  it('keeps what the last run showed when a close stops the next one from starting', async () => {
    mockInvoke.mockResolvedValue(result({ status: 'passed', exitCode: 0, dirtyAfter: true }));
    await runCheckCard('t1', CARD.id);
    const run = runCheckCard('t1', CARD.id);
    setStore('tasks', 't1', 'closingStatus', 'closing');
    await run;
    expect(getCheckCardRun('t1', CARD.id)).toEqual({ changed: true, outputTail: 'lint: 2 errors' });
  });

  it('starts nothing for a task that is gone by the time its diff is read', async () => {
    mockInvoke.mockResolvedValue(undefined);
    const run = runCheckCard('t1', CARD.id);
    forgetTask('t1', []);
    setStore('tasks', 't1', undefined as unknown as Task);
    await run;
    expect(mockInvoke).not.toHaveBeenCalledWith(IPC.RunCardCheck, expect.anything());
    expect(getCheckCardRun('t1', CARD.id)).toEqual({});
  });

  it('drops the result of a run a newer one replaced', async () => {
    let finishFirst: (value: CardCheckResult) => void = () => undefined;
    mockInvoke
      .mockReturnValueOnce(new Promise((resolve) => (finishFirst = resolve)))
      .mockResolvedValueOnce(result({ status: 'passed', exitCode: 0 }));
    const first = runCheckCard('t1', CARD.id);
    await runCheckCard('t1', CARD.id);
    finishFirst(result({ status: 'cancelled', message: 'Cancelled.' }));
    await first;
    expect(getCheckCardRun('t1', CARD.id).error).toBeUndefined();
    const rows = store.tasks.t1.cards?.[CARD.id]?.values.result;
    expect(rows).toMatchObject({ rows: [{ text: 'Passed' }] });
  });
});

describe('check cards that run by themselves', () => {
  const DIFF = 'diff --git a/x b/x\n+x';
  const withTrigger = (trigger: 'manual' | 'finish' | 'after-turn') => {
    const card = { ...CARD, source: { ...CARD.source, trigger } } as typeof CARD;
    setStore('cardDefinitions', [card]);
    return card;
  };
  const passed = () => mockInvoke.mockResolvedValue(result({ status: 'passed', exitCode: 0 }));
  const ran = () => mockInvoke.mock.calls.length > 0;
  /** A clean run that saw DIFF, so later automatic runs can count it as current. */
  const ranOn = async (diff: string) => {
    mockDiff.reads = [diff, diff];
    await runCheckCard('t1', CARD.id);
    mockInvoke.mockClear();
  };

  it('run at Finish when set to, and not when on demand only', async () => {
    passed();
    withTrigger('manual');
    await runFinishCheckCards('t1');
    expect(ran()).toBe(false);
    withTrigger('finish');
    await runFinishCheckCards('t1');
    expect(ran()).toBe(true);
  });

  it('run at Finish when set to run after each turn too', async () => {
    passed();
    withTrigger('after-turn');
    await runFinishCheckCards('t1');
    expect(ran()).toBe(true);
  });

  it('skip at Finish when the result already covers the code', async () => {
    passed();
    withTrigger('finish');
    await ranOn(DIFF);
    mockDiff.reads = [DIFF];
    await runFinishCheckCards('t1');
    expect(ran()).toBe(false);
  });

  it('rerun at Finish when the check command changed since the last result', async () => {
    passed();
    withTrigger('finish');
    await ranOn(DIFF);
    mockCheck.command = 'npm test';
    try {
      mockDiff.reads = [DIFF, DIFF];
      await runFinishCheckCards('t1');
      expect(mockInvoke.mock.calls[0]?.[1]).toMatchObject({ command: 'npm test' });
    } finally {
      mockCheck.command = 'npm run check';
    }
  });

  it('rerun at Finish when the code changed under the last result', async () => {
    passed();
    withTrigger('finish');
    mockDiff.reads = [DIFF, `${DIFF}\n+edited`];
    await runCheckCard('t1', CARD.id);
    mockInvoke.mockClear();
    mockDiff.reads = [`${DIFF}\n+edited`];
    await runFinishCheckCards('t1');
    expect(ran()).toBe(true);
  });

  it('run after a turn only when set to, from the diff the tracker read', async () => {
    passed();
    withTrigger('finish');
    await runAfterTurnCheckCards('t1', DIFF);
    expect(ran()).toBe(false);
    withTrigger('after-turn');
    // The read after the run sees the same code, so the run is clean for the tests after it.
    mockDiff.reads = [`${DIFF}\n+turn`];
    await runAfterTurnCheckCards('t1', `${DIFF}\n+turn`);
    // Not asked for, so the main process refuses it in a folder a Docker agent writes.
    expect(mockInvoke.mock.calls[0][1]).toMatchObject({
      diff: `${DIFF}\n+turn`,
      askedByUser: false,
    });
  });

  it('holds an after-turn check when an approval arrives during the diff read', async () => {
    passed();
    withTrigger('after-turn');
    const agentId = 'waiting-agent';
    setStore('tasks', 't1', 'agentIds', [agentId]);
    setStore('agents', agentId, { id: agentId, taskId: 't1', status: 'running' });
    const pending = runAfterTurnCheckCards('t1');
    applyAgentHookEvent({
      agentId,
      taskId: 't1',
      state: 'waiting',
      event: 'PermissionRequest',
      at: Date.now(),
    });
    await pending;
    expect(ran()).toBe(false);
    await runFinishCheckCards('t1');
    expect(ran()).toBe(true);
  });

  it('skip after a turn that left the code as the last result saw it', async () => {
    passed();
    withTrigger('after-turn');
    await ranOn(DIFF);
    await runAfterTurnCheckCards('t1', DIFF);
    expect(ran()).toBe(false);
  });

  it.each(['none', 'direct'])(
    'rerun at Finish on a %s task, whose diff cannot show every edit',
    async (gitIsolation) => {
      passed();
      withTrigger('finish');
      setStore('tasks', 't1', 'gitIsolation', gitIsolation as Task['gitIsolation']);
      // The diff it reads now: a task without git always reads as ''.
      const now = gitIsolation === 'none' ? '' : DIFF;
      setStore('tasks', 't1', 'cards', CARD.id, { ...OLD, fingerprint: diffFingerprint(now) });
      mockDiff.reads = [DIFF, DIFF];
      await runFinishCheckCards('t1');
      expect(ran()).toBe(true);
    },
  );

  // Tasks of their own, which no earlier run left state for.
  const dockerTask = (id: string, over: Partial<Task>) =>
    setStore('tasks', id, { ...(store.tasks.t1 as Task), id, cards: {}, ...over });

  it('never run by themselves in a Docker task, though Run still works', async () => {
    passed();
    withTrigger('after-turn');
    dockerTask('d1', { dockerMode: true });
    await runFinishCheckCards('d1');
    await runAfterTurnCheckCards('d1', DIFF);
    expect(ran()).toBe(false);
    await runCheckCard('d1', CARD.id);
    expect(ran()).toBe(true);
    expect(mockInvoke.mock.calls[0][1]).toMatchObject({ askedByUser: true });
  });

  it('never run by themselves in a sub-task of a Docker coordinator', async () => {
    passed();
    withTrigger('finish');
    dockerTask('c1', { dockerMode: true });
    dockerTask('s1', { coordinatedBy: 'c1' });
    await runFinishCheckCards('s1');
    expect(ran()).toBe(false);
  });

  it('leave a run that is already going alone', async () => {
    withTrigger('finish');
    let finish: (value: CardCheckResult) => void = () => undefined;
    mockInvoke.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const going = runCheckCard('t1', CARD.id);
    await vi.waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(1));
    await runFinishCheckCards('t1');
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    finish(result({ status: 'passed', exitCode: 0 }));
    await going;
  });
});
