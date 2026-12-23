// Git work that may take minutes, or hang with a hook it runs, so that it can be
// stopped: by the user, and when the app quits.

import path from 'path';
import { GitStoppedError } from './git-exec.js';
import { allUnlocked, anyLocked, type HoldCheckout, withRepoLock } from './repo-lock.js';

/** What lets the user stop an operation through `cancelGitOperations`. */
interface Cancellable {
  /** The task's worktree, which is what the operation changes files in. */
  folder: string;
  /** What to tell them when it had not begun yet. */
  message: string;
}

interface Operation {
  folder?: string;
  controller: AbortController;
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
  work: (signal: AbortSignal, hold: HoldCheckout) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const { signal } = controller;
  let waiting = true;
  const stopped = () => new GitStoppedError('cancelled', cancellable?.message);
  const running = withRepoLock(
    dir,
    (hold) => {
      waiting = false;
      if (signal.aborted) throw stopped();
      return work(signal, hold);
    },
    cancellable?.folder,
  );
  const operation: Operation = {
    folder: cancellable ? path.resolve(cancellable.folder) : undefined,
    controller,
  };
  operations.add(operation);
  const settled = () => {
    operations.delete(operation);
  };
  running.then(settled, settled);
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

/** Whether the app is changing a repository, or a document that waited for one. */
export function gitOperationsRunning(): boolean {
  return anyLocked();
}

/** Git needs a moment to end, and then what it was doing has to be undone. */
const STOP_LIMIT_MS = 10_000;

/**
 * Stops them all, and waits until each has undone its work and the edits that
 * waited for that are written, for `limitMs` at most.
 */
export async function stopGitOperations(limitMs = STOP_LIMIT_MS): Promise<void> {
  for (const { controller } of operations) controller.abort();
  let limit: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    allUnlocked(),
    new Promise((resolve) => {
      limit = setTimeout(resolve, limitMs);
    }),
  ]);
  clearTimeout(limit);
}
