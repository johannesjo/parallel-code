import { createEffect, onCleanup } from 'solid-js';

const FOCUSABLE =
  'button:not([disabled]):not([tabindex="-1"]), [href]:not([tabindex="-1"]), input:not([disabled]):not([tabindex="-1"]), select:not([disabled]):not([tabindex="-1"]), textarea:not([disabled]):not([tabindex="-1"]), [tabindex]:not([tabindex="-1"])';

/**
 * Traps Tab / Shift+Tab focus cycling within a container element
 * while `open()` is true.  Intercepts every Tab press and manually
 * moves focus so it can never escape to elements behind the dialog.
 */
export function createFocusTrap(
  open: () => boolean,
  container: () => HTMLElement | undefined,
): void {
  createEffect(() => {
    if (!open()) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const el = container();
      if (!el) return;
      e.preventDefault();
      // Reserved-space slots (hints, errors) hide with visibility, and a drawing
      // of something is inert. focus() on either does nothing, which would stall
      // Tab on it.
      const els = Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (candidate) =>
          candidate.checkVisibility?.({ visibilityProperty: true }) !== false &&
          !candidate.closest('[inert]'),
      );
      if (els.length === 0) return;
      // Counted rather than looked up: the focus can be on an element that is no
      // tab stop itself, such as a line of a diff, and goes on from there.
      const active = document.activeElement ?? document.body;
      const before = els.filter(
        (candidate) => candidate.compareDocumentPosition(active) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).length;
      const next = e.shiftKey
        ? els[(before || els.length) - 1]
        : els[(els[before] === active ? before + 1 : before) % els.length];
      next.focus();
    };
    document.addEventListener('keydown', handler);
    onCleanup(() => document.removeEventListener('keydown', handler));
  });
}
