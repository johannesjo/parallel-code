import { createEffect, createMemo, createSignal, onCleanup, type Accessor } from 'solid-js';

/** How long a task must stay active before its git checks start. Holding
 *  Alt+Arrow passes through tasks faster than this, so the ones skipped over
 *  spawn no git processes. */
export const ACTIVE_TASK_SETTLE_MS = 60;

/** How long a column keeps its full strength once its task no longer needs the user. An agent
 *  can ask again right after an answer, and the column must not flicker in between. */
export const NEEDS_USER_HOLD_MS = 1_000;

/**
 * Follows `source`, but turns true only after it has stayed true for
 * `delayMs`. It turns false immediately, so work it gates stops right away.
 */
export function createSettledFlag(source: Accessor<boolean>, delayMs: number): Accessor<boolean> {
  const [settled, setSettled] = createSignal(source());
  createEffect(() => {
    if (!source()) {
      setSettled(false);
      return;
    }
    const timer = setTimeout(() => setSettled(true), delayMs);
    onCleanup(() => clearTimeout(timer));
  });
  return settled;
}

/**
 * The reverse of `createSettledFlag`: turns true with `source` at once, but false only after
 * it has stayed false for `holdMs`.
 */
export function createHeldFlag(source: Accessor<boolean>, holdMs: number): Accessor<boolean> {
  // A memo, so the hold starts over when the answer changes, not whenever something it reads does.
  const on = createMemo(source);
  const released = createSettledFlag(() => !on(), holdMs);
  return () => !released();
}
