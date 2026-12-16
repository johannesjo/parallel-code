const ITEMS = '[role^="menuitem"]:not([disabled])';

/**
 * Keyboard handling for a small `role="menu"` popup: arrows, Home and End move
 * between `menu`'s items, Escape and Tab close it.
 */
export function handleMenuKeyDown(e: KeyboardEvent, menu: HTMLElement, close: () => void): void {
  if (e.key === 'Escape') {
    // Marked handled so the global Escape (closeDialogs) and a dialog behind skip this press.
    e.preventDefault();
    e.stopPropagation();
    close();
    return;
  }
  if (e.key === 'Tab') {
    // Not prevented: focus goes back to the trigger and Tab moves on from there.
    close();
    return;
  }
  const items = [...menu.querySelectorAll<HTMLElement>(ITEMS)];
  if (items.length === 0) return;
  const at = items.indexOf(document.activeElement as HTMLElement);
  const next =
    e.key === 'ArrowDown'
      ? items[(at + 1) % items.length]
      : e.key === 'ArrowUp'
        ? items[(at <= 0 ? items.length : at) - 1]
        : e.key === 'Home'
          ? items[0]
          : e.key === 'End'
            ? items[items.length - 1]
            : undefined;
  if (!next) return;
  e.preventDefault();
  e.stopPropagation();
  next.focus();
}

/** The item a menu opens on: the checked choice of a set, else the first item. */
export function preferredMenuItem(menu: HTMLElement): HTMLElement | null {
  return (
    menu.querySelector<HTMLElement>(
      '[role="menuitemradio"][aria-checked="true"]:not([disabled])',
    ) ?? menu.querySelector<HTMLElement>(ITEMS)
  );
}
