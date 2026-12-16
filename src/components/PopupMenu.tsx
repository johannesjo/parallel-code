import { createSignal, onCleanup, type JSX } from 'solid-js';
import { createAnchorEffect, placeBelow, type BelowAnchor } from '../lib/floating';
import { handleMenuKeyDown, preferredMenuItem } from '../lib/menu-keys';

export interface PopupMenuProps {
  /** The menu's accessible name. */
  label: string;
  /** The trigger: the menu hangs below it, focus returns to it, and presses on it are not outside. */
  anchor?: HTMLElement;
  /** Opens with its top-left corner at a point instead, as a right-click menu does. */
  at?: { x: number; y: number };
  /** Room the menu takes across, for placing it; also its minimum width unless `style` sets one. */
  width: number;
  /** Caps the height below what the window leaves room for. */
  maxHeight?: number;
  onClose: () => void;
  /** Stacking layer, such as `var(--z-floating)`; the popover layer by default. */
  layer?: string;
  class?: string;
  style?: JSX.CSSProperties;
  /** Runs before the shared keys; a handled key calls preventDefault to skip them. */
  onKeyDown?: (event: KeyboardEvent) => void;
  /** Floating content that belongs to the menu, such as an open submenu. */
  aside?: JSX.Element;
  children: JSX.Element;
}

/**
 * A `role="menu"` popup floating over the window: placed from its anchor or a
 * point, opened with focus on the checked or first item, worked with the
 * arrows, Home and End, and closed by Escape (focus back to the trigger), Tab,
 * a press outside, or focus moving elsewhere. The caller renders it while open
 * and supplies the `menuitem` rows.
 */
export function PopupMenu(props: PopupMenuProps): JSX.Element {
  const [position, setPosition] = createSignal<BelowAnchor>({ top: 0, right: 0, maxHeight: 0 });
  const opener = document.activeElement;
  let menu: HTMLDivElement | undefined;

  // Appended by hand rather than through <Portal>: the menu must be in the
  // document before it is first placed, so it can be measured, and events in
  // it must not bubble on to the trigger's ancestors.
  const layer = (
    <div
      class="popup-menu-layer"
      style={{ 'z-index': props.layer ?? 'var(--z-popover)' }}
      // The press that closes the menu does nothing else.
      onClick={(e) => e.target === e.currentTarget && props.onClose()}
      onContextMenu={(e) => e.target === e.currentTarget && props.onClose()}
    >
      <div
        ref={menu}
        role="menu"
        aria-label={props.label}
        tabIndex={-1}
        class={props.class ? `popup-menu ${props.class}` : 'popup-menu'}
        style={{
          'min-width': `${props.width}px`,
          ...props.style,
          top: `${position().top}px`,
          right: `${position().right}px`,
          'max-height': `${Math.min(position().maxHeight, props.maxHeight ?? Infinity)}px`,
        }}
      >
        {props.children}
      </div>
      {props.aside}
    </div>
  ) as HTMLDivElement;
  document.body.append(layer);

  const inside = (node: Node) => layer.contains(node) || Boolean(props.anchor?.contains(node));
  // Rows can arrive while the menu is open (choices loading); focus left on
  // the menu itself moves to them.
  const focusItem = () => {
    if (menu) (preferredMenuItem(menu) ?? menu).focus();
  };

  const place = () => {
    if (!menu) return;
    const at = props.at;
    // placeBelow right-aligns with its anchor, so a point's anchor spans one menu width.
    const anchor = at
      ? { top: at.y, bottom: at.y, right: at.x + props.width }
      : props.anchor?.getBoundingClientRect();
    if (!anchor) return;
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    // scrollHeight is the whole content even where max-height clips it; 2px of border.
    setPosition(placeBelow(anchor, props.width, viewport, 12, menu.scrollHeight + 2));
  };
  createAnchorEffect(() => true, place);

  const onKey = (e: KeyboardEvent) => {
    props.onKeyDown?.(e);
    if (e.defaultPrevented || !menu) return;
    const focused = document.activeElement;
    const scope = focused && layer.contains(focused) ? focused.closest('[role="menu"]') : null;
    handleMenuKeyDown(e, scope instanceof HTMLElement ? scope : menu, props.onClose);
  };
  const onPress = (e: MouseEvent) => {
    if (e.target instanceof Node && !inside(e.target)) props.onClose();
  };
  // A shortcut that moves on to another pane would leave the menu floating there.
  const onFocusOut = (e: FocusEvent) => {
    if (e.relatedTarget instanceof Node && !inside(e.relatedTarget)) props.onClose();
  };
  const observer = new MutationObserver(() => {
    place();
    if (document.activeElement === menu) focusItem();
  });
  if (menu) observer.observe(menu, { childList: true, subtree: true });
  // Capture: keys pressed while focus sits outside the menu still work it.
  window.addEventListener('keydown', onKey, true);
  document.addEventListener('mousedown', onPress, true);
  layer.addEventListener('focusout', onFocusOut);
  const frame = requestAnimationFrame(focusItem);

  onCleanup(() => {
    cancelAnimationFrame(frame);
    observer.disconnect();
    window.removeEventListener('keydown', onKey, true);
    document.removeEventListener('mousedown', onPress, true);
    layer.removeEventListener('focusout', onFocusOut);
    // Focus left in the menu, or dropped with it, goes back to the trigger.
    // An action that has already moved focus elsewhere keeps it there.
    const active = document.activeElement;
    if (!active || active === document.body || layer.contains(active)) {
      const back = props.anchor ?? opener;
      if (back instanceof HTMLElement && back.isConnected) back.focus();
    }
    layer.remove();
  });

  return null;
}
