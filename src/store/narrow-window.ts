import { createEffect } from 'solid-js';
import { windowIsNarrow } from '../lib/window-size';
import { setStore } from './core';

/**
 * Follows the window over the width the sidebar needs; App calls it once. A
 * sidebar opened in a narrow window stays until the window is wide again. It
 * tracks the window only, not the store: at start the saved choice arrives before
 * the saved zoom, which can turn a window that still counts as wide into a narrow one.
 */
export function followWindowWidth(): void {
  createEffect(() => {
    if (!windowIsNarrow()) setStore('sidebarInNarrowWindow', false);
  });
}
