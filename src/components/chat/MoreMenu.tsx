import { For, Show, createSignal, type JSX } from 'solid-js';
import { CheckIcon, ChevronRightIcon, KebabIcon } from '../icons';
import { PopupMenu } from '../PopupMenu';
import './MoreMenu.css';
import { createAnchorEffect } from '../../lib/floating';

interface MenuEntry {
  label: string;
  icon?: JSX.Element;
  title?: string;
  /** A keyboard shortcut shown beside the label. */
  hint?: string;
  disabled?: boolean;
  /** Items sharing a group are listed under it as a heading. */
  group?: string;
  /** Draws a divider above this item; see `menuSections`. */
  separator?: boolean;
  /** Makes the entry one of a set of choices; the chosen one shows a check. */
  checked?: boolean;
  /** With `checked`: an on/off choice of its own, a checkbox, not one of a set. */
  toggle?: boolean;
  /** Words the command palette finds it by, beside its label. */
  keywords?: string;
  /** The shortcut action that does the same; the command palette lists only that one. */
  action?: string;
}

export type MenuAction = MenuEntry & { run: () => void; children?: never };
type Submenu = MenuEntry & { children: MenuAction[]; run?: never };
export type MoreMenuItem = MenuAction | Submenu;

/** One menu of several sections with a divider between them; empty ones leave none behind. */
export function menuSections(...sections: MoreMenuItem[][]): MoreMenuItem[] {
  return sections
    .filter((section) => section.length > 0)
    .flatMap(([first, ...rest], index) => [
      index === 0 ? first : { ...first, separator: true },
      ...rest,
    ]);
}

function MenuButtons(props: {
  items: MoreMenuItem[];
  expanded?: MoreMenuItem;
  onSelect: (item: MoreMenuItem, button: HTMLButtonElement) => void;
  onHover?: (item: MoreMenuItem, button: HTMLButtonElement) => void;
}) {
  return (
    <For each={props.items}>
      {(item, index) => (
        <>
          <Show when={item.group && item.group !== props.items[index() - 1]?.group}>
            <div class="chat-menu-group" role="presentation">
              {item.group}
            </div>
          </Show>
          <Show when={item.separator}>
            <hr />
          </Show>
          <button
            type="button"
            role={
              item.checked === undefined
                ? 'menuitem'
                : item.toggle
                  ? 'menuitemcheckbox'
                  : 'menuitemradio'
            }
            aria-checked={item.checked}
            title={item.title}
            disabled={item.disabled}
            aria-haspopup={item.children ? 'menu' : undefined}
            aria-expanded={item.children ? props.expanded === item : undefined}
            onMouseEnter={(event) => props.onHover?.(item, event.currentTarget)}
            onClick={(event) => props.onSelect(item, event.currentTarget)}
          >
            <span class="chat-menu-caption">
              <Show when={item.icon}>
                {(icon) => (
                  <span class="chat-menu-icon" aria-hidden="true">
                    {icon()}
                  </span>
                )}
              </Show>
              <span class="chat-menu-label">{item.label}</span>
            </span>
            <Show
              when={item.children}
              fallback={
                <Show when={item.hint}>
                  <kbd>{item.hint}</kbd>
                </Show>
              }
            >
              <ChevronRightIcon size={12} />
            </Show>
            <Show when={item.checked}>
              <CheckIcon size={12} />
            </Show>
          </button>
        </>
      )}
    </For>
  );
}

const MENU_WIDTH = 220;
/** Roughly the height of one entry and of the menu's padding, from MoreMenu.css. */
const ITEM_HEIGHT = 27;
const MENU_PADDING = 10;

function MenuList(props: {
  items: MoreMenuItem[];
  /** The trigger it hangs from, or the point it opens at. */
  anchor?: HTMLElement;
  at?: { x: number; y: number };
  label: string;
  onClose: () => void;
  layer?: string;
}) {
  let submenu: HTMLDivElement | undefined;
  const [branch, setBranch] = createSignal<{ item: Submenu; button: HTMLButtonElement }>();
  const [branchPosition, setBranchPosition] = createSignal({ top: 0, left: 0, maxHeight: 0 });
  const entries = (panel: HTMLElement | undefined) =>
    Array.from(
      panel?.querySelectorAll<HTMLButtonElement>(
        ':is([role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]):not(:disabled)',
      ) ?? [],
    );

  createAnchorEffect(
    () => Boolean(branch()),
    () => {
      const current = branch();
      if (!current) return;
      const anchor = current.button.getBoundingClientRect();
      const height = current.item.children.length * ITEM_HEIGHT + MENU_PADDING;
      const left =
        anchor.right + MENU_WIDTH + 12 <= window.innerWidth
          ? anchor.right
          : anchor.left - MENU_WIDTH;
      const top = Math.max(12, Math.min(anchor.top, window.innerHeight - height - 12));
      setBranchPosition({
        left: Math.max(12, Math.min(left, window.innerWidth - MENU_WIDTH - 12)),
        top,
        maxHeight: Math.max(0, window.innerHeight - top - 12),
      });
    },
  );

  function openBranch(item: MoreMenuItem, button: HTMLButtonElement, focus: boolean) {
    if (!item.children || item.disabled) {
      setBranch(undefined);
      return;
    }
    setBranch({ item, button });
    if (focus)
      queueMicrotask(() => {
        if (submenu?.isConnected && button.getAttribute('aria-expanded') === 'true') {
          entries(submenu)[0]?.focus();
        }
      });
  }

  function select(item: MoreMenuItem, button: HTMLButtonElement) {
    if (item.children) {
      openBranch(item, button, true);
      return;
    }
    // Restore trigger focus before the action is allowed to move it elsewhere.
    props.onClose();
    item.run();
  }

  /** The submenu's keys; the rest are the shared menu's. */
  function onKeyDown(event: KeyboardEvent) {
    const current = branch();
    if (current && (event.key === 'Escape' || event.key === 'ArrowLeft')) {
      event.preventDefault();
      event.stopPropagation();
      setBranch(undefined);
      current.button.focus();
      return;
    }
    const focused = document.activeElement;
    const inMenu = focused instanceof HTMLButtonElement && focused.closest('.chat-menu');
    if (event.key === 'ArrowRight') {
      if (inMenu && focused.getAttribute('aria-haspopup') === 'menu') {
        event.preventDefault();
        event.stopPropagation();
        focused.click();
      }
      return;
    }
    // Moving along the main menu leaves an open submenu behind.
    if (
      ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) &&
      !submenu?.contains(focused)
    ) {
      setBranch(undefined);
    }
  }

  return (
    <PopupMenu
      label={props.label}
      anchor={props.anchor}
      at={props.at}
      width={MENU_WIDTH}
      layer={props.layer}
      onClose={props.onClose}
      onKeyDown={onKeyDown}
      class="chat-menu"
      style={{ width: `${MENU_WIDTH}px` }}
      aside={
        <Show when={branch()}>
          {(current) => (
            <div
              ref={submenu}
              class="chat-menu"
              role="menu"
              aria-label={current().item.label}
              style={{
                top: `${branchPosition().top}px`,
                left: `${branchPosition().left}px`,
                width: `${MENU_WIDTH}px`,
                'max-height': `${branchPosition().maxHeight}px`,
              }}
            >
              <MenuButtons items={current().item.children} onSelect={select} />
            </div>
          )}
        </Show>
      }
    >
      <MenuButtons
        items={props.items}
        expanded={branch()?.item}
        onSelect={select}
        onHover={(item, button) => openBranch(item, button, false)}
      />
    </PopupMenu>
  );
}

/** A menu opened at a point, such as a right-click; its top-left corner sits there. */
export function ContextMenu(props: {
  items: MoreMenuItem[];
  at: { x: number; y: number };
  label: string;
  onClose: () => void;
}) {
  return <MenuList items={props.items} at={props.at} label={props.label} onClose={props.onClose} />;
}

/** An action menu with an optional labelled trigger. */
export function MoreMenu(props: {
  items: MoreMenuItem[];
  label?: string;
  icon?: JSX.Element;
  /** Show only the icon; the label becomes the button's tooltip and name. */
  iconOnly?: boolean;
  class?: string;
  /** The stacking layer the open menu takes, for a trigger in a dialog raised above menus. */
  layer?: string;
}) {
  let button: HTMLButtonElement | undefined;
  const [open, setOpen] = createSignal(false);
  return (
    <>
      <button
        ref={button}
        type="button"
        class={props.class ?? 'chat-more'}
        aria-label={props.label ?? 'More actions'}
        title={props.iconOnly ? props.label : undefined}
        aria-haspopup="menu"
        aria-expanded={open()}
        onClick={(event) => {
          event.stopPropagation();
          setOpen(!open());
        }}
      >
        <Show when={!props.iconOnly} fallback={props.icon}>
          <Show when={props.label} fallback={<KebabIcon size={14} />}>
            {props.icon}
            {props.label}
          </Show>
        </Show>
      </button>
      <Show when={open()}>
        <MenuList
          items={props.items}
          anchor={button}
          label={props.label ?? 'More actions'}
          onClose={() => setOpen(false)}
          layer={props.layer}
        />
      </Show>
    </>
  );
}
