import { describe, expect, it, vi } from 'vitest';

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock('../lib/ipc', () => ({ invoke: mockInvoke }));

import { IPC } from '../../electron/ipc/channels';
import { structuralSnapshot } from './autosave';
import { setStore } from './core';
import { loadState, saveState } from './persistence';

/** Saved but watched apart from the structural snapshot, or never changed by anyone. */
const WATCHED_ELSEWHERE: Record<string, string> = {
  tasks: 'the snapshot lists the fields of each task',
  activeTaskId: 'activeTaskSnapshot',
  panelUserSize: 'panelSizeSnapshot',
  panelUserSizeMigratedV2: 'always true',
  linksCardAdded: 'always true',
  inactiveColumnOpacityRaised: 'always true',
  cards: 'cardDefinitions, saved under another name',
};

describe('autosave', () => {
  // A setting missing from the snapshot is saved only when something else changes:
  // changed on its own, it is lost if the app does not close cleanly.
  it('watches every setting the app saves', async () => {
    mockInvoke.mockResolvedValue(undefined);
    await loadState();
    // Off their defaults, so that the save writes each of them.
    setStore({
      verboseLogging: true,
      documentFullWidth: true,
      keybindingMigrationDismissed: true,
      shellLayoutOverride: 'grid',
      dockerImage: 'my-agent:1',
      askCodeProvider: 'codex',
      askCodeModel: 'my-model',
      activeCustomThemeId: 'my-theme',
    });
    await saveState();
    const saved = mockInvoke.mock.calls.findLast(([channel]) => channel === IPC.SaveAppState);
    const keys = Object.keys(JSON.parse(saved?.[1].json));
    const watched = new Set(Object.keys(JSON.parse(structuralSnapshot())));

    expect(keys.filter((key) => !watched.has(key) && !(key in WATCHED_ELSEWHERE))).toEqual([]);
  });
});
