// The locks that let one operation at a time change a repository, and keep an
// edit to a file out of a checkout that an operation is changing.

import path from 'path';
import { detectRepoLockKey } from './git-diff-base.js';
import { realOrResolved } from './sandboxed-worktrees.js';

/** For each lock in use, the end of what was asked for last. */
const locks = new Map<string, Promise<void>>();

function withLock<T>(key: string, fn: () => T | Promise<T>): Promise<T> {
  const prev = locks.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const voidNext = next.then(
    () => {},
    () => {},
  );
  locks.set(key, voidNext);
  voidNext.then(() => {
    if (locks.get(key) === voidNext) {
      locks.delete(key);
    }
  });
  return next;
}

/** Whether an operation or an edit is under way, or waits for another. */
export function anyLocked(): boolean {
  return locks.size > 0;
}

/** Resolves once none is any more. */
export async function allUnlocked(): Promise<void> {
  while (locks.size > 0) await Promise.all(locks.values());
}

const checkoutKey = (dir: string) => `checkout ${realOrResolved(dir)}`;

/**
 * Runs `fn`, which edits files in the checkout `dir`, while no operation changes
 * any there (see `withRepoLock`). It does not wait for what happens in other
 * checkouts of the repository, such as the merge of another task.
 */
export function withCheckoutLock<T>(dir: string, fn: () => T | Promise<T>): Promise<T> {
  return withLock(checkoutKey(dir), fn);
}

/** Keeps edits out of one more checkout, until the operation is over. */
export type HoldCheckout = (dir: string) => Promise<void>;

/** Runs `fn` while no edit gets into `checkout`, nor into those that `fn` holds. */
async function holdingCheckouts<T>(
  checkout: string | null,
  fn: (hold: HoldCheckout) => T | Promise<T>,
): Promise<T> {
  const held = new Set<string>();
  let release = () => {};
  const over = new Promise<void>((resolve) => {
    release = resolve;
  });
  const hold: HoldCheckout = async (dir) => {
    const key = checkoutKey(dir);
    if (held.has(key)) return;
    held.add(key);
    await new Promise<void>((resolve) => {
      void withLock(key, () => {
        resolve();
        return over;
      });
    });
  };
  try {
    if (checkout !== null) await hold(checkout);
    return await fn(hold);
  } finally {
    release();
  }
}

/**
 * Runs `fn` while nothing else in the app changes the repository `dir` belongs to, or files in
 * `checkout`. Merges, branch switches, commits and document edits share its main checkout, where
 * one would commit or wipe what another is halfway through. Calls for the same folder run in the
 * order they were made. `fn` must not take either lock again: it would wait for itself. It gets
 * `hold` for the other checkouts it changes files in, or with null for all of them.
 */
export function withRepoLock<T>(
  dir: string,
  fn: (hold: HoldCheckout) => T | Promise<T>,
  checkout: string | null = dir,
): Promise<T> {
  // Looking up the repository starts a process, and two of those may finish in any order.
  return withLock(`folder ${path.resolve(dir)}`, async () => {
    const key = await detectRepoLockKey(dir).catch(() => path.resolve(dir));
    return withLock(key, () => holdingCheckouts(checkout, fn));
  });
}
