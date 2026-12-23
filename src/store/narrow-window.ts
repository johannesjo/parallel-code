import { createEffect, on } from 'solid-js';
import { windowIsNarrow } from '../lib/window-size';
import { setStore, store } from './core';
import { getTaskFocusedPanel, setTaskFocusedPanel, triggerFocus } from './focused-panel';
import { unfocusSidebar } from './focus';
import { boardCoversWorkspace, projectPageOpen, sidebarShown } from './project-pages';

/**
 * Follows the window over the width the sidebar needs; App calls it once. A
 * sidebar opened in a narrow window stays until the window is wide again. It
 * tracks the window only, not the store: at start the saved choice arrives before
 * the saved zoom, which can turn a window that still counts as wide into a narrow one.
 */
export function followWindowWidth(): void {
  createEffect(
    on(windowIsNarrow, (narrow) => {
      if (!narrow) setStore('sidebarInNarrowWindow', false);
      if (store.sidebarFocused && !sidebarShown()) leaveSidebar();
    }),
  );
}

/**
 * The hidden sidebar gives up its claim on the keyboard, which would pull the
 * keyboard back in as soon as it shows again. A keyboard that went with it goes on
 * to the active task; a message box or dialog that has it keeps it.
 */
function leaveSidebar(): void {
  unfocusSidebar();
  if (document.activeElement !== document.body || projectPageOpen()) return;
  const id = store.activeTaskId;
  if (boardCoversWorkspace()) triggerFocus('task-board');
  else if (id) setTaskFocusedPanel(id, getTaskFocusedPanel(id));
}
