import { existsSync, readFileSync } from 'node:fs';
import { atomicWriteFileSync } from '../mcp/atomic.js';
import { errMessage, warn } from '../log.js';

/** The part of Electron's `powerSaveBlocker` this module uses; injected so tests can mock it. */
export interface PowerSaveBlockerLike {
  start(type: 'prevent-app-suspension'): number;
  stop(id: number): void;
}

export interface KeepAwakeState {
  /** The user's opt-in setting. */
  enabled: boolean;
  agentsRunning: boolean;
  phoneAccess: boolean;
}

export interface KeepAwake {
  /** Merge the changed inputs and start or release the blocker to match. */
  update(patch: Partial<KeepAwakeState>): void;
  enabled(): boolean;
  /** Release the blocker for good; later updates do nothing. Called on quit. */
  dispose(): void;
}

/**
 * Holds one `prevent-app-suspension` blocker while the setting is on and an
 * agent runs or phone access is enabled, so agents keep working and a paired
 * phone keeps reaching the computer.
 */
export function createKeepAwake(blocker: PowerSaveBlockerLike): KeepAwake {
  const state: KeepAwakeState = { enabled: false, agentsRunning: false, phoneAccess: false };
  let blockerId: number | null = null;
  let disposed = false;

  function release(): void {
    if (blockerId === null) return;
    const id = blockerId;
    blockerId = null;
    blocker.stop(id);
  }

  function sync(): void {
    const wanted = !disposed && state.enabled && (state.agentsRunning || state.phoneAccess);
    if (!wanted) return release();
    if (blockerId === null) blockerId = blocker.start('prevent-app-suspension');
  }

  return {
    update(patch) {
      Object.assign(state, patch);
      sync();
    },
    enabled: () => state.enabled,
    dispose() {
      disposed = true;
      release();
    },
  };
}

/** The saved setting; off when missing or unreadable, because it is opt-in. */
export function readKeepAwakeSetting(file: string): boolean {
  if (!existsSync(file)) return false;
  try {
    const saved: unknown = JSON.parse(readFileSync(file, 'utf8'));
    return typeof saved === 'object' && saved !== null && 'enabled' in saved
      ? saved.enabled === true
      : false;
  } catch (error) {
    warn('keep-awake', 'Could not read the keep-awake setting; keeping it off', {
      err: errMessage(error),
    });
    return false;
  }
}

export function writeKeepAwakeSetting(file: string, enabled: boolean): void {
  atomicWriteFileSync(file, JSON.stringify({ enabled }));
}
