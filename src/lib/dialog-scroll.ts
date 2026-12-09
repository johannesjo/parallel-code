import { createEffect, onCleanup, useContext } from 'solid-js';
import { DialogsHiddenContext, isUnderAnotherDialog } from './dialog-stack';

/**
 * Reactive primitive that binds Arrow / Page / Home / End keys to scroll
 * a container element while a dialog is open.  Skips events originating
 * from input elements so typing isn't affected, keys a control inside
 * already handled, and keys while another dialog is on top. A dialog hidden
 * with its background task leaves the keys to the task shown.
 */
const isDialogPanel = (target: EventTarget | null) =>
  target instanceof Element && target.getAttribute('role') === 'dialog';

export function createDialogScroll(
  getScrollEl: () => HTMLElement | undefined,
  isActive: () => boolean,
): void {
  const hidden = useContext(DialogsHiddenContext);
  createEffect(() => {
    if (!isActive() || hidden()) return;
    const handler = (e: KeyboardEvent) => {
      // A control inside already used the key, e.g. to move a list's selection.
      // The focused panel's own handler marks the key too, but scrolls nothing
      // in a viewer, so that one still scrolls here.
      if (e.defaultPrevented && !isDialogPanel(e.target)) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const el = getScrollEl();
      if (!el || isUnderAnotherDialog(el)) return;

      const step = 40;
      const page = Math.max(100, el.clientHeight - 40);
      switch (e.key) {
        case 'ArrowDown':
          e.preventDefault();
          el.scrollTop += step;
          break;
        case 'ArrowUp':
          e.preventDefault();
          el.scrollTop -= step;
          break;
        case 'PageDown':
          e.preventDefault();
          el.scrollTop += page;
          break;
        case 'PageUp':
          e.preventDefault();
          el.scrollTop -= page;
          break;
        case 'Home':
          e.preventDefault();
          el.scrollTop = 0;
          break;
        case 'End':
          e.preventDefault();
          el.scrollTop = el.scrollHeight;
          break;
      }
    };
    document.addEventListener('keydown', handler);
    onCleanup(() => document.removeEventListener('keydown', handler));
  });
}
