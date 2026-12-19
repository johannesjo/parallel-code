/**
 * Focuses `target` the way Tab does: moving from a control that had focus.
 * Hints ignore focus that arrives from nowhere, as when a closing dialog
 * hands it back, so a bare `focus()` does not open them.
 */
export function tabTo(target: HTMLElement): void {
  const previous = document.createElement('button');
  document.body.append(previous);
  previous.focus();
  target.focus();
  previous.remove();
}
