// Opening something in the Board's side panel. Kept in the store, apart from the
// cards, so links in a chat over the Board can open a task the way a card does.

import { batch } from 'solid-js';
import { withoutViewTransition } from '../lib/viewTransition';
import { store } from './core';
import { toggleNewTaskPanel } from './navigation';
import { openBoardSidePanel, toggleBoardSidePanelSide } from './project-pages';
import { closeProjectThread } from './project-thread';
import { setOpenDraftAside } from './task-creation';

/**
 * Shows an item in the board's side panel, moving the panel across first when
 * asked; `open` makes it the active item, or creates it. The board stays, so it
 * never jumps to the tiled view.
 */
export function openBesideBoard(open: () => void, otherSide = false): void {
  // At once, as switching panes should: a view transition here restyles the
  // whole page before it starts, a long frame.
  withoutViewTransition(() =>
    batch(() => {
      // The draft holds the side panel, so it steps aside and returns on the next New task.
      if (store.showNewTaskPanel) {
        setOpenDraftAside();
        toggleNewTaskPanel(false);
      }
      if (otherSide) toggleBoardSidePanelSide();
      // A card opened beside Plan takes the place of the task Project chat opened.
      closeProjectThread();
      openBoardSidePanel();
      open();
    }),
  );
}
