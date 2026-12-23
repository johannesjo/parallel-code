import { AsyncLocalStorage } from 'node:async_hooks';
import type { ChildProcess } from 'node:child_process';
import { channel } from 'node:diagnostics_channel';
import { trackTaskChild } from './controller.js';

const taskLaunch = new AsyncLocalStorage<{ cpuGroup?: string; onSpawn: (pid: number) => void }>();

// The SDK owns the CLI transport, including stderr draining, cancellation and
// exit ordering. Observe Node's ChildProcess creation in that async context
// without replacing the SDK's launcher or collecting unrelated app processes.
channel('child_process').subscribe((event) => {
  const launch = taskLaunch.getStore();
  if (!launch) return;
  const { process: child } = event as { process: ChildProcess };
  child.once('spawn', () => {
    trackTaskChild(child, launch.cpuGroup);
    if (child.pid) launch.onSpawn(child.pid);
  });
});

/**
 * Runs `start` so the processes the SDK spawns from it use the CPU as part of the
 * task `cpuGroup`, and reports each one's pid to `onSpawn`.
 */
export function observeSdkLaunch<T>(
  cpuGroup: string | undefined,
  start: () => T,
  onSpawn: (pid: number) => void,
): T {
  return taskLaunch.run({ cpuGroup, onSpawn }, start);
}
