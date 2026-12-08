import { afterEach, describe, expect, it, vi } from 'vitest';
import { arenaStore, beginBattle, resetForNewMatch, startBattle } from './store';
import type { BattleCompetitor } from './types';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn() }));

function competitor(id: string, startTime: number): BattleCompetitor {
  return {
    id,
    name: id,
    command: id,
    agentId: `agent-${id}`,
    status: 'running',
    startTime,
    endTime: null,
    exitCode: null,
    worktreePath: null,
    branchName: null,
  };
}

afterEach(async () => {
  vi.useRealTimers();
  await resetForNewMatch();
});

describe('beginBattle', () => {
  it('starts every clock together when the countdown ends', () => {
    vi.useFakeTimers({ now: 1_000 });
    // Worktrees finished at different times before the countdown.
    startBattle([competitor('a', 100), competitor('b', 400)]);
    vi.setSystemTime(4_200);

    beginBattle();

    expect(arenaStore.phase).toBe('battle');
    expect(arenaStore.battle.map((c) => c.startTime)).toEqual([4_200, 4_200]);
  });
});
