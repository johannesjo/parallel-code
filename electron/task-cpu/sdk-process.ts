import { AsyncLocalStorage } from 'node:async_hooks';
import type { ChildProcess } from 'node:child_process';
import { channel } from 'node:diagnostics_channel';
import { trackTaskChild } from './controller.js';

const taskLaunch = new AsyncLocalStorage<boolean>();

// The SDK owns the CLI transport, including stderr draining, cancellation and
// exit ordering. Observe Node's ChildProcess creation in that async context
// without replacing the SDK's launcher or collecting unrelated app processes.
channel('child_process').subscribe((event) => {
  if (!taskLaunch.getStore()) return;
  const { process: child } = event as { process: ChildProcess };
  child.once('spawn', () => trackTaskChild(child));
});

export function observeSdkLaunch<T>(start: () => T): T {
  return taskLaunch.run(true, start);
}
