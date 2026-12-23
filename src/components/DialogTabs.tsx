import { For } from 'solid-js';
import './DialogTabs.css';

export interface DialogTab<T extends string> {
  id: T;
  label: string;
}

interface DialogTabsProps<T extends string> {
  tabs: DialogTab<T>[];
  active: T;
  /** False while the panel's place shows something of all tabs, such as what a search found. */
  marked?: boolean;
  onChange: (id: T) => void;
  /** Prefix for tab and panel ids; panels use `${idPrefix}-panel-${id}`. */
  idPrefix: string;
  label: string;
  /** Vertical is a list beside the panel, for more tabs than fit one line. */
  orientation?: 'horizontal' | 'vertical';
}

export const dialogTabPanelId = (idPrefix: string, id: string) => `${idPrefix}-panel-${id}`;
export const dialogTabId = (idPrefix: string, id: string) => `${idPrefix}-tab-${id}`;

/** Tabs for dialogs; arrow keys, Home and End move between them. */
export function DialogTabs<T extends string>(props: DialogTabsProps<T>) {
  let listRef: HTMLDivElement | undefined;

  function select(next: T) {
    props.onChange(next);
    listRef?.querySelector<HTMLElement>(`#${dialogTabId(props.idPrefix, next)}`)?.focus();
  }

  /** The tab a key moves to. A vertical list takes both axes: it can wrap onto lines. */
  function tabForKey(key: string, from: T): T | undefined {
    const ids = props.tabs.map((tab) => tab.id);
    const at = ids.indexOf(from);
    const vertical = props.orientation === 'vertical';
    if (key === 'ArrowRight' || (vertical && key === 'ArrowDown'))
      return ids[(at + 1) % ids.length];
    if (key === 'ArrowLeft' || (vertical && key === 'ArrowUp'))
      return ids[(at - 1 + ids.length) % ids.length];
    if (key === 'Home') return ids[0];
    if (key === 'End') return ids[ids.length - 1];
    return undefined;
  }

  return (
    <div
      ref={listRef}
      class="dialog-tabs"
      role="tablist"
      aria-label={props.label}
      aria-orientation={props.orientation ?? 'horizontal'}
    >
      <For each={props.tabs}>
        {(tab) => {
          const active = () => props.active === tab.id;
          const selected = () => active() && props.marked !== false;
          return (
            <button
              class="text-btn dialog-tab"
              role="tab"
              type="button"
              id={dialogTabId(props.idPrefix, tab.id)}
              aria-selected={selected()}
              aria-controls={dialogTabPanelId(props.idPrefix, tab.id)}
              tabIndex={active() ? 0 : -1}
              onClick={() => props.onChange(tab.id)}
              onKeyDown={(e) => {
                const next = tabForKey(e.key, tab.id);
                if (next === undefined) return;
                e.preventDefault();
                select(next);
              }}
            >
              {tab.label}
            </button>
          );
        }}
      </For>
    </div>
  );
}
