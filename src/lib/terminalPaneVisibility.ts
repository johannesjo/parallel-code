// Whether a terminal pane is on screen, i.e. worth holding a WebGL context for.
//
// Every task's terminals stay mounted (their pty sessions and scrollback must
// survive layout changes), so with many tasks the app would otherwise hold one
// live WebGL context per pane — far beyond Chromium's active-context cap, which
// then evicts contexts in rotation (see max-active-webgl-contexts in
// electron/main.ts and the recovery policy in webglContextLoss.ts). Panes that
// are not on screen fall back to xterm's DOM renderer instead and reacquire a
// WebGL context when they come back, keeping live contexts ≈ visible panes.
//
// A terminal lent to the document workspace is on screen there. Otherwise four
// things hide a pane:
// - the running-tasks board covers the whole task workspace unless its side panel
//   is open,
// - focus mode shows one task; the others sit under it with visibility:hidden,
// - tiling mode scrolls tasks horizontally; TilingLayout tracks which are
//   fully off screen (partially visible counts as visible),
// - tabs within a task show one agent pane at a time.

import type { TaskViewportVisibility } from '../store/types';

export interface PaneVisibilityInput {
  focusMode: boolean;
  activeTaskId: string | null;
  taskId: string;
  /** TilingLayout's measurement; undefined while unmeasured (treated as visible). */
  viewportVisibility: TaskViewportVisibility | undefined;
  /** Something covers the whole task workspace (the running-tasks board). */
  workspaceCovered?: boolean;
  /** Pane-level visibility within the task (tabs); undefined means visible. */
  paneVisible?: boolean;
  /** The terminal is lent to the document workspace's rail, which shows it
   *  whatever the task's own layout does. */
  borrowed?: boolean;
}

export function isTerminalPaneOnScreen(input: PaneVisibilityInput): boolean {
  if (input.paneVisible === false) return false;
  if (input.borrowed) return true;
  if (input.workspaceCovered) return false;
  if (input.focusMode) return input.activeTaskId === input.taskId;
  return (
    input.viewportVisibility !== 'offscreen-left' && input.viewportVisibility !== 'offscreen-right'
  );
}

/** How long a pane stays on WebGL after leaving the screen. Absorbs brief
 *  flickers (a horizontal scroll passing over a pane, a quick tab round-trip)
 *  so a context is not torn down and rebuilt for nothing. */
export const WEBGL_DETACH_DELAY_MS = 1000;
