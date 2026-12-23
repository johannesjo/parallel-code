// Git work that may take minutes, or hang with a hook it runs, so that it can be
// stopped: by the user, and when the app quits.

import path from 'path';
import { GitStoppedError } from './git-exec.js';
import { withRepoLock } from './git-worktree.js';

/** What lets the user stop an operation through `cancelGitOperations`. */
interface Cancellable {
  folder: string;
  /** What to tell them when it had not begun yet. */
  message: string;
}

interface Operation {
  folder?: string;
  controller: AbortController;
  /** Settles once the operation no longer touches the repository. */
  done: Promise<void>;
}

const operations = new Set<Operation>();

/**
 * Runs `work` under the lock of the repository `dir` belongs to (see
 * `withRepoLock`). Stopped while it still waits for the lock, it rejects at
 * once; after that `signal` aborts, and `work` undoes what it began before it
 * rejects. Without `cancellable`, only quitting the app stops it.
 */
export function gitOperation<T>(
  dir: string,
  cancellable: Cancellable | null,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const { signal } = controller;
  let waiting = true;
  const stopped = () => new GitStoppedError('cancelled', cancellable?.message);
  const running = withRepoLock(dir, () => {
    waiting = false;
    if (signal.aborted) throw stopped();
    return work(signal);
  });
  const settled = () => {
    operations.delete(operation);
  };
  const operation: Operation = {
    folder: cancellable ? path.resolve(cancellable.folder) : undefined,
    controller,
    done: running.then(settled, settled),
  };
  operations.add(operation);
  const stoppedWaiting = new Promise<never>((_resolve, reject) => {
    signal.addEventListener('abort', () => {
      if (waiting) reject(stopped());
    });
  });
  return Promise.race([running, stoppedWaiting]);
}

/** Stops what the user may cancel in `folder`. False when there is nothing to stop. */
export function cancelGitOperations(folder: string): boolean {
  const target = path.resolve(folder);
  const found = [...operations].filter((operation) => operation.folder === target);
  for (const { controller } of found) controller.abort();
  return found.length > 0;
}

export function gitOperationsRunning(): boolean {
  return operations.size > 0;
}

/** Git needs a moment to end, and then what it was doing has to be undone. */
const STOP_LIMIT_MS = 10_000;

/** Stops them all and waits until each has undone its work, for `limitMs` at most. */
export async function stopGitOperations(limitMs = STOP_LIMIT_MS): Promise<void> {
  const all = [...operations];
  for (const { controller } of all) controller.abort();
  let limit: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.all(all.map(({ done }) => done)),
    new Promise((resolve) => {
      limit = setTimeout(resolve, limitMs);
    }),
  ]);
  clearTimeout(limit);
}
