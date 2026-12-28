// Stops a process the app started together with everything that process started.

import type { ChildProcess } from 'child_process';
import { stopProcessGroup, stopProcessTreeSync } from './git-exec.js';

/** How long a process group may take to end on its own before it is killed. */
const KILL_AFTER_MS = 2_000;

/**
 * Stops `child` and what it started on Windows, which has no process groups to signal.
 * Leaves the pid of a child that has exited alone: Windows can give it to another program
 * at once. `immediate`, for when the app quits, has them stopped on return.
 */
export function stopWindowsTree(
  { pid, exitCode, signalCode }: ChildProcess,
  immediate = false,
): void {
  if (pid === undefined || exitCode !== null || signalCode !== null) return;
  if (immediate) stopProcessTreeSync(pid);
  else void stopProcessGroup(pid);
}

/**
 * Stops `child` and what it started. Everywhere but on Windows it needs a process group of
 * its own. `immediate` leaves no time to end cleanly, for when the app quits.
 */
export function stopChild(child: ChildProcess, immediate = false): void {
  if (process.platform === 'win32') return stopWindowsTree(child, immediate);
  // Own process group includes commands launched by the agent.
  const pid = child.pid;
  const signalGroup = (signal: NodeJS.Signals) => {
    try {
      if (pid) process.kill(-pid, signal);
      else child.kill(signal);
    } catch {
      /* The process group has already exited. */
    }
  };
  signalGroup('SIGTERM');
  // Electron exits well before a 2 s timer fires on quit, and an unref'd timer cannot
  // hold the loop open, so a group ignoring SIGTERM would outlive the app with no owner.
  if (immediate) {
    signalGroup('SIGKILL');
    return;
  }
  const hardKill = setTimeout(() => signalGroup('SIGKILL'), KILL_AFTER_MS);
  hardKill.unref?.();
  child.once('close', () => clearTimeout(hardKill));
}
