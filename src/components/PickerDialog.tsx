import {
  For,
  Index,
  Show,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  on,
  type JSX,
} from 'solid-js';
import type { SwitcherItem } from '../lib/task-switcher';
import { getTaskAttentionState, getTaskDotStatus, store } from '../store/store';
import { Dialog } from './Dialog';
import { StatusDot } from './StatusDot';

export interface PickerGroup {
  kind: 'task' | 'action' | 'chat';
  label: string;
  /** Shows the label above the rows; it always names the group for screen readers. */
  heading?: boolean;
  items: SwitcherItem[];
}

interface PickerDialogProps {
  open: boolean;
  onClose: () => void;
  /** Names the dialog and its search field. */
  label: string;
  listLabel: string;
  placeholder: string;
  /** The rows matching what was typed. */
  groups: (query: string) => PickerGroup[];
  emptyText: (query: string) => string;
  /** Runs while the dialog is still open, so the caller decides when to close it. */
  onChoose: (item: SwitcherItem, kind: PickerGroup['kind']) => void;
  /** A mark in front of a row's detail, such as the project icon. */
  detailIcon?: (item: SwitcherItem) => JSX.Element;
  /** Shown above the search field. */
  children?: JSX.Element;
}

/**
 * A search field over a list of tasks, chats or actions: type to narrow it, arrow keys
 * to move, Enter or a click to choose.
 */
export function PickerDialog(props: PickerDialogProps) {
  const listId = createUniqueId();
  const [query, setQuery] = createSignal('');
  /** The row moved to; the first one until then. */
  const [selected, setSelected] = createSignal<string>();
  const groups = createMemo(() => props.groups(query()));
  const matches = createMemo(() =>
    groups().flatMap((group) => group.items.map((item) => ({ item, kind: group.kind }))),
  );
  const rowKey = (row: { item: SwitcherItem; kind: PickerGroup['kind'] }) =>
    `${row.kind}:${row.item.id}`;
  // Held by key, not position: a task closing while the picker is open must not
  // move the highlight, and so Enter, onto a different one. If the highlighted
  // one closes, the row that takes its place is next.
  const active = createMemo<number>((last) => {
    const key = selected();
    if (key === undefined) return 0;
    const index = matches().findIndex((match) => rowKey(match) === key);
    return index >= 0 ? index : Math.max(0, Math.min(last, matches().length - 1));
  }, 0);
  let inputRef: HTMLInputElement | undefined;

  createEffect(
    on(
      () => props.open,
      (open) => {
        if (!open) return;
        setQuery('');
        setSelected(undefined);
        requestAnimationFrame(() => inputRef?.focus());
      },
    ),
  );

  function handleKeyDown(e: KeyboardEvent): void {
    if (e.isComposing) return;
    const count = matches().length;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (count === 0) return;
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setSelected(rowKey(matches()[(active() + step + count) % count]));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const match = matches()[active()];
      if (match) props.onChoose(match.item, match.kind);
    }
  }

  const optionId = (index: number) => `${listId}-${index}`;
  const groupStart = (groupIndex: number) =>
    groups()
      .slice(0, groupIndex)
      .reduce((count, group) => count + group.items.length, 0);

  createEffect(() => {
    // Also when the rows change under an unmoved highlight, such as while typing.
    if (!props.open || matches().length === 0) return;
    document.getElementById(optionId(active()))?.scrollIntoView({ block: 'nearest' });
  });

  // A component, so index stays reactive: later groups' positions shift as
  // the matches above them change.
  const Option = (option: { item: SwitcherItem; kind: PickerGroup['kind']; index: number }) => (
    <li
      id={optionId(option.index)}
      role="option"
      aria-selected={option.index === active()}
      class="task-switcher-option"
      onMouseMove={() => setSelected(rowKey(option))}
      onClick={() => props.onChoose(option.item, option.kind)}
    >
      <span class="task-switcher-dot">
        <Show when={option.kind === 'task' && store.tasks[option.item.id]}>
          <StatusDot
            status={getTaskDotStatus(option.item.id)}
            taskId={option.item.id}
            size="sm"
            attention={getTaskAttentionState(option.item.id)}
          />
        </Show>
      </span>
      <span class="task-switcher-name">{option.item.name}</span>
      <span class="task-switcher-detail">
        {props.detailIcon?.(option.item)}
        {option.item.detail}
      </span>
      <Show when={option.item.shortcut}>
        <kbd class="task-switcher-shortcut">{option.item.shortcut}</kbd>
      </Show>
    </li>
  );

  return (
    <Dialog
      open={props.open}
      onClose={() => props.onClose()}
      ariaLabel={props.label}
      width="520px"
      panelStyle={{ padding: '10px', gap: '6px' }}
      overlayStyle={{ 'align-items': 'flex-start', 'padding-top': '14vh' }}
    >
      {props.children}
      <input
        ref={inputRef}
        class="task-switcher-input"
        type="text"
        role="combobox"
        aria-label={props.label}
        aria-autocomplete="list"
        aria-expanded="true"
        aria-controls={listId}
        aria-activedescendant={matches().length > 0 ? optionId(active()) : undefined}
        placeholder={props.placeholder}
        value={query()}
        onInput={(e) => {
          setQuery(e.currentTarget.value);
          setSelected(undefined);
        }}
        onKeyDown={handleKeyDown}
      />
      <div id={listId} role="listbox" aria-label={props.listLabel} class="task-switcher-list">
        {/* By index: the groups are rebuilt on every keystroke, their rows need not be. */}
        <Index each={groups()}>
          {(group, groupIndex) => (
            <Show when={group().items.length > 0}>
              <ul role="group" aria-label={group().label} class="task-switcher-group">
                <Show when={group().heading}>
                  <li role="presentation" class="task-switcher-heading">
                    {group().label}
                  </li>
                </Show>
                <For each={group().items}>
                  {(item, index) => (
                    <Option
                      item={item}
                      kind={group().kind}
                      index={groupStart(groupIndex) + index()}
                    />
                  )}
                </For>
              </ul>
            </Show>
          )}
        </Index>
      </div>
      <Show when={matches().length === 0}>
        <p class="task-switcher-empty">{props.emptyText(query())}</p>
      </Show>
    </Dialog>
  );
}
