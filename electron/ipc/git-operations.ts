// Git work that may take minutes, or hang with a hook it runs, so that it can be
// stopped: by the user, and when the app quits.

import path from 'path';
import { GitStoppedError } from './git-exec.js';
import { tellAtNextStart } from './merge-journal.js';
import {
  allUnlocked,
  anyLocked,
  type HoldCheckout,
  withCheckoutLock,
  withRepoLock,
} from './repo-lock.js';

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
  return stoppable(cancellable, (run) =>
    withRepoLock(
      dir,
      (hold) =>
        run(async (signal, stopped) => {
          // A commit there may take minutes. Cancel has to work meanwhile, and let others go on.
          const holdUntilStopped: HoldCheckout = (checkout) =>
            Promise.race([hold(checkout), stopped]);
          await holdUntilStopped(cancellable?.folder ?? dir);
          return work(signal, holdUntilStopped);
        }),
      null,
    ),
  );
}

/**
 * The same for what changes only the checkout `dir` and the branch it is on, such as a commit:
 * it waits for a merge there, but neither for one elsewhere in the repository nor the other way
 * round (see `withCheckoutLock`).
 */
export function checkoutOperation<T>(
  dir: string,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  return stoppable(null, (run) => withCheckoutLock(dir, () => run(work)));
}

function stoppable<T>(
  cancellable: Cancellable | null,
  locked: (
    run: (work: (signal: AbortSignal, stopped: Promise<never>) => Promise<T>) => Promise<T>,
  ) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const { signal } = controller;
  let waiting = true;
  const stopped = () => new GitStoppedError('cancelled', cancellable?.message);
  const whenStopped = new Promise<never>((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(stopped()));
  });
  whenStopped.catch(() => undefined);
  const running = locked(async (work) => {
    waiting = false;
    if (signal.aborted) throw stopped();
    return work(signal, whenStopped);
  });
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
  tellAtNextStart(true);
  for (const { controller } of operations) controller.abort();
  let limit: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    allUnlocked(),
    new Promise((resolve) => {
      limit = setTimeout(resolve, limitMs);
    }),
  ]);
  clearTimeout(limit);
  // The user may still decide not to quit.
  if (!anyLocked()) tellAtNextStart(false);
}
