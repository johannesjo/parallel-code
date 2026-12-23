/**
 * Whether a pointer event landed on the dimmed frame around a focused document.
 * Popups portaled out of the document (notes, tour, menus, dialogs) report their
 * clicks through the frame too, so the target must sit inside the frame's own DOM.
 */
export function isOnDocumentFrame(frame: Element, target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    frame.contains(target) &&
    target.closest('.docws-workspace, .docws-crash') === null
  );
}
