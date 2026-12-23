import { createEffect, onCleanup, untrack } from 'solid-js';

/**
 * The latest request a view could not serve yet, with what held focus then.
 * One for the whole window: of two views still loading, only the one asked for
 * last may take the keyboard.
 */
let waiting: { owner: object; from: Element | null } | undefined;

/**
 * A focus function for a view whose field appears, or is enabled, only after a
 * wait. Asked too early, it focuses once `ready` holds, unless the user moved
 * focus elsewhere meanwhile. Must be called under a Solid owner.
 */
export function createFocusWhenReady(ready: () => boolean, focus: () => void): () => void {
  const owner = {};
  createEffect(() => {
    if (!ready()) return;
    // After this update's mounts, so the field is in the document and enabled.
    queueMicrotask(() => {
      // It may have stopped being ready: a chat starts connecting right after it mounts.
      if (waiting?.owner !== owner || !untrack(ready)) return;
      const { from } = waiting;
      waiting = undefined;
      const current = document.activeElement;
      // The browser drops focus to the body when the view opening hides what held it.
      if (current === from || !current || current === document.body) focus();
    });
  });
  onCleanup(() => {
    if (waiting?.owner === owner) waiting = undefined;
  });
  return () => {
    if (untrack(ready)) {
      waiting = undefined;
      focus();
    } else {
      waiting = { owner, from: document.activeElement };
    }
  };
}
