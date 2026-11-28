/** Pixel sizes the task columns and the canvas share, so the store can grow a
 *  column by exactly what the canvas takes and the layout draws it that way. */

/** A task column with no user pin. */
export const TASK_TILE_DEFAULT_WIDTH = 520;
/** Narrowest a task column can be dragged. */
export const TASK_TILE_MIN_WIDTH = 300;
/** Room one AI terminal pane needs to stay workable when panes sit side by side.
 *  Adding a pane widens the task column until every pane clears this; the panes
 *  themselves still shrink further when the user drags the column narrower. */
export const AGENT_PANE_MIN_WIDTH = 420;
/** The canvas column opens wide enough for prose, unless the user resized it. */
export const CANVAS_DEFAULT_WIDTH = 400;
/** Narrowest a canvas column can be dragged. */
export const CANVAS_MIN_WIDTH = 320;
/** Fixed floor of the notes and changed-files row, empty or not, so content
 *  arriving never resizes the terminal below; a divider drag still pins more. */
export const SUPPORT_PANE_MIN_HEIGHT = 100;

/** Floor of a collapsed task-panel section: its 30px header row plus the
 *  1px border under it. */
export const COLLAPSED_SECTION_MIN_HEIGHT = 31;

/** Vertical floor of the notes/changed-files zone in stack mode: the largest
 *  floor its current panes still need. A collapsed pane contributes only its
 *  header row (its body is hidden), an expanded notes pane keeps its content
 *  floor (tour footer included), and an expanded changed-files pane keeps the
 *  support-pane floor because its heading, banners and footer cannot shrink
 *  (only the file list scrolls). The zone is absent without git. */
export function notesFilesZoneFloor(opts: {
  notesCollapsed: boolean;
  filesCollapsed: boolean;
  gitUnavailable: boolean;
  expandedNotesFloor: number;
}): number {
  const notesFloor = opts.notesCollapsed ? COLLAPSED_SECTION_MIN_HEIGHT : opts.expandedNotesFloor;
  const filesFloor = opts.gitUnavailable || opts.filesCollapsed ? 0 : SUPPORT_PANE_MIN_HEIGHT;
  return Math.max(notesFloor, filesFloor);
}
