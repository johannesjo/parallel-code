import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import type { ArenaMatch, BattleCompetitor } from './types';

const invoke = vi.fn((..._args: unknown[]) => Promise.resolve(undefined));
vi.mock('../lib/ipc', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

const store = await import('./store');
const { arenaStore } = store;

function pastMatch(id: string): ArenaMatch {
  return {
    id,
    date: '2026-01-01T00:00:00.000Z',
    prompt: `old prompt ${id}`,
    cwd: `/old/${id}`,
    competitors: [
      {
        name: 'A',
        command: 'a',
        timeMs: 1000,
        exitCode: 0,
        rating: null,
        worktreePath: `/old/${id}/.worktrees/a`,
        branchName: `arena/${id}-a`,
        merged: false,
        terminalOutput: null,
      },
    ],
  };
}

function competitor(id: string): BattleCompetitor {
  return {
    id,
    name: id,
    command: id,
    agentId: `agent-${id}`,
    status: 'exited',
    startTime: 0,
    endTime: 10,
    exitCode: 0,
    worktreePath: `/project/.worktrees/${id}`,
    branchName: `arena/${id}`,
  };
}

function runningCompetitor(id: string, startTime: number): BattleCompetitor {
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

const removedBranches = () =>
  invoke.mock.calls
    .filter(([channel]) => channel === IPC.RemoveArenaWorktree)
    .map(([, args]) => (args as { branchName: string }).branchName);

describe('looking at a past match', () => {
  beforeEach(async () => {
    await store.resetForNewMatch();
    store.loadHistory([pastMatch('old')]);
    invoke.mockClear();
  });

  it('gives the config screen back its setup and leaves the next battle unsaved', async () => {
    store.setPrompt('new prompt');
    store.setCwd('/project');
    store.setPhase('history');

    store.loadBattleFromHistory(pastMatch('old'));
    expect(arenaStore.prompt).toBe('old prompt old');
    store.returnToHistory();
    store.setPhase(arenaStore.previousPhase ?? 'config');

    expect(arenaStore.phase).toBe('config');
    expect(arenaStore.prompt).toBe('new prompt');
    expect(arenaStore.cwd).toBe('/project');
    expect(arenaStore.savedMatchId).toBeNull();

    // The next battle is new: it is saved once it ends, and a fresh start
    // removes its worktrees instead of keeping them for the history.
    store.startBattle([competitor('x')]);
    await store.resetForNewMatch();
    expect(removedBranches()).toEqual(['arena/x']);
  });

  it('brings back a battle that has just finished', () => {
    store.setCwd('/project');
    store.setPrompt('new prompt');
    store.startBattle([competitor('x'), competitor('y')]);
    store.setPhase('results');
    store.markBattleSaved('fresh');
    store.setPhase('history');

    store.loadBattleFromHistory(pastMatch('old'));
    store.returnToHistory();
    store.setPhase(arenaStore.previousPhase ?? 'config');

    expect(arenaStore.phase).toBe('results');
    expect(arenaStore.battle.map((c) => c.id)).toEqual(['x', 'y']);
    expect(arenaStore.cwd).toBe('/project');
    expect(arenaStore.prompt).toBe('new prompt');
    expect(arenaStore.savedMatchId).toBe('fresh');
  });

  it('forgets what a look covered once the arena closes on it', async () => {
    store.setPrompt('first setup');
    store.loadBattleFromHistory(pastMatch('old'));
    // Closing the arena resets it for a new match.
    await store.resetForNewMatch();
    store.setPrompt('second setup');
    store.loadBattleFromHistory(pastMatch('older'));
    store.returnToHistory();
    expect(arenaStore.prompt).toBe('second setup');
    expect(arenaStore.savedMatchId).toBeNull();
  });

  it('restores what was there before the first of several matches', () => {
    store.setPrompt('new prompt');
    store.loadBattleFromHistory(pastMatch('old'));
    store.returnToHistory();
    store.loadBattleFromHistory(pastMatch('older'));
    store.returnToHistory();

    expect(arenaStore.prompt).toBe('new prompt');
    expect(arenaStore.battle).toEqual([]);
    expect(arenaStore.savedMatchId).toBeNull();
  });
});

describe('beginBattle', () => {
  afterEach(async () => {
    vi.useRealTimers();
    await store.resetForNewMatch();
  });

  it('starts every clock together when the countdown ends', () => {
    vi.useFakeTimers({ now: 1_000 });
    // Worktrees finished at different times before the countdown.
    store.startBattle([runningCompetitor('a', 100), runningCompetitor('b', 400)]);
    vi.setSystemTime(4_200);

    store.beginBattle();

    expect(arenaStore.phase).toBe('battle');
    expect(arenaStore.battle.map((c) => c.startTime)).toEqual([4_200, 4_200]);
  });
});
