import { debug, error } from './log';
import { prefersMotion } from './reducedMotion';

/** Updates of view transitions still waiting for their old layout capture, oldest first. */
const pending: (() => void)[] = [];
/** The latest view transition; ending one already finished does nothing. */
let latest: ViewTransition | undefined;

/**
 * Runs a workspace view change (focus, tiles, task panels) as a view
 * transition, so the layouts cross-fade and the task workspace glides to its
 * new box instead of jumping. Terminals resize once, under the animation.
 *
 * With animation the update runs a frame later, after the old layout is
 * captured: callers must not rely on the change having happened on return.
 * `types` name the kind of change so CSS can style it with
 * `:active-view-transition-type()`.
 */
export function withViewTransition(update: () => void, types: string[] = []): void {
  if (!prefersMotion() || !('startViewTransition' in document)) {
    update();
    return;
  }
  const run = () => {
    const at = pending.indexOf(run);
    // Already applied by withoutViewTransition: the browser's later call is a no-op.
    if (at === -1) return;
    pending.splice(at, 1);
    try {
      update();
    } catch (err) {
      error('view-transition', 'View change failed', err);
    }
  };
  pending.push(run);
  let transition: ViewTransition;
  try {
    transition = document.startViewTransition(types.length ? { update: run, types } : run);
  } catch (err) {
    // Never started, so nothing would run the queued update until a later
    // instant change, which it would then undo: apply it now instead.
    error('view-transition', 'View transition refused', err);
    run();
    return;
  }
  latest = transition;
  // Rejects when a newer view change skips this animation; the update still ran.
  transition.ready.catch((err: unknown) =>
    debug('view-transition', 'Animation skipped', { reason: String(err) }),
  );
}

/**
 * Applies a view change at once, without a transition, after any transition
 * update still waiting for its capture, and ends an animation still playing.
 * Otherwise that older update would land later and undo this one, such as a
 * pending close reclosing a panel just opened.
 */
export function withoutViewTransition(update: () => void): void {
  // Each run leaves the queue first, so one an update starts itself applies too.
  while (pending.length) pending[0]();
  // A newer transition would end it too; its overlay must not cover the change with stale snapshots.
  latest?.skipTransition();
  latest = undefined;
  update();
}
