import { createEffect } from 'solid-js';

interface WindowFrame {
  /** The app draws the window's border itself, as the system does not. */
  border: boolean;
  focused: () => boolean;
  maximized: () => boolean;
  /** The app's own title bar is in view, so what fills the window starts below it. */
  titleBarShows: () => boolean;
}

/**
 * Keeps the window's state on `<html>` for the stylesheet; App calls it once.
 * There, as the border is drawn on `<body>` and `--full-window-top` serves views
 * outside the app shell. Finding the state from above with `:has()` instead makes
 * the browser search the page again after every change anywhere in it.
 */
export function markWindowFrame(frame: WindowFrame): void {
  const marks = document.documentElement.dataset;
  createEffect(() => {
    marks.windowBorder = String(frame.border);
    marks.windowFocused = String(frame.focused());
    marks.windowMaximized = String(frame.maximized());
    marks.belowTitleBar = String(frame.titleBarShows());
  });
}
