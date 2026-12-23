import { createRenderEffect, onCleanup } from 'solid-js';
import { getDeepActiveElement } from './dom-focus';

let placeKeyboard: (() => void) | undefined;

/** Sets what takes the keyboard when the element that had it is gone; App does so once. */
export function onKeyboardLost(place: () => void): void {
  placeKeyboard = place;
}

/**
 * Saves the currently focused element when `open` becomes true,
 * and restores focus to it when `open` becomes false or the
 * component unmounts.
 */
export function createFocusRestore(open: () => boolean): void {
  let saved: HTMLElement | null = null;

  function restore(): void {
    if (!saved) return;
    const el = saved;
    saved = null;
    requestAnimationFrame(() => {
      // Don't steal focus if the user already clicked on a meaningful target
      // (e.g. clicked a task panel to dismiss the dialog). Only restore if
      // focus is on <body> or no element, which means nothing else claimed it.
      const current = getDeepActiveElement();
      if (current && current !== document.body) return;
      if (el.isConnected) el.focus();
      else placeKeyboard?.();
    });
  }

  // Before the effects of the same change, one of which may take the focus: they
  // run in no fixed order, and saved after it there would be nothing to restore.
  createRenderEffect(() => {
    if (open()) {
      saved = getDeepActiveElement() as HTMLElement | null;
    } else {
      restore();
    }
  });

  // Also restore on unmount (for dialogs that are conditionally rendered)
  onCleanup(restore);
}
