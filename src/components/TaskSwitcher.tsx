import { createMemo, createSignal, untrack } from 'solid-js';
import { documentAgentTaskId } from '../documents/task-id';
import { loadRecentActions, orderByRecency, rememberAction } from '../lib/switcher-actions';
import { filterSwitcherItems, parseSwitcherQuery, type SwitcherItem } from '../lib/task-switcher';
import { activateTaskFromPointer, store } from '../store/store';
import { openItemName } from '../store/navigation';
import { sortByProjectGroup } from '../store/sidebar-order';
import { PickerDialog, type PickerGroup } from './PickerDialog';

/** Name and project · branch (or kind) of an open item. */
export function switcherItem(id: string): SwitcherItem {
  const task = store.tasks[id];
  const project = task && store.projects.find((p) => p.id === task.projectId);
  const detail = task
    ? [project?.name, task.branchName].filter(Boolean).join(' · ')
    : store.terminals[id]
      ? 'Terminal'
      : 'Document workspace';
  return { id, name: openItemName(id), detail };
}

/** Every open item across projects, in tile order; collapsed tasks stay out
 *  because reopening one restarts its agents. */
export function switcherItems(): SwitcherItem[] {
  const documentProjectId = store.activeDocumentProjectId;
  const taskOrder = sortByProjectGroup(store.taskOrder);
  const ids = documentProjectId
    ? [...taskOrder, documentAgentTaskId(documentProjectId)]
    : taskOrder;
  return ids.map(switcherItem);
}

/**
 * Keyboard-first jump to any open task by typing part of its name, project or
 * branch, open a favorite project's chat, or run an action by name. The few
 * favorites list first, then tasks; a leading ">" leaves only actions.
 */
export function TaskSwitcher(props: {
  open: boolean;
  onClose: () => void;
  actions?: SwitcherItem[];
  onAction?: (id: string) => void;
  /** Entries found only by typing, or once run lately: all of them would bury the usual actions. */
  moreActions?: () => SwitcherItem[];
  favoriteChats?: () => SwitcherItem[];
}) {
  const [recent, setRecent] = createSignal(loadRecentActions());
  // Kept between keystrokes, so rows that still match are not rebuilt.
  const tasks = createMemo(switcherItems);
  // Read once per opening: tracking every task's PR and git state would rebuild the
  // rows under the pointer on each poll.
  const more = createMemo(() => (props.open ? untrack(() => props.moreActions?.() ?? []) : []));
  const chats = createMemo(() => (props.open ? untrack(() => props.favoriteChats?.() ?? []) : []));

  function groups(query: string): PickerGroup[] {
    const { actionsOnly, text } = parseSwitcherQuery(query);
    const found = text.trim() ? more() : more().filter((item) => recent().includes(item.id));
    // Recency first, so among equally good matches the last-used action wins.
    const listed = orderByRecency([...(props.actions ?? []), ...found], recent());
    const favorites = actionsOnly ? [] : filterSwitcherItems(chats(), text);
    // A favorite's chat is an action as well, found by other words or after ">".
    const shown = new Set(favorites.map((item) => item.id));
    const actions = filterSwitcherItems(listed, text, { searchDetail: false }).filter(
      (item) => !shown.has(item.id),
    );
    return [
      {
        kind: 'chat',
        label: 'Favorite project chats',
        heading: true,
        items: favorites,
      },
      {
        kind: 'task',
        label: 'Open tasks',
        items: actionsOnly ? [] : filterSwitcherItems(tasks(), text),
      },
      { kind: 'action', label: 'Actions', heading: true, items: actions },
    ];
  }

  function choose(item: SwitcherItem, kind: PickerGroup['kind']): void {
    // Close first so the dialog's focus restore finds focus already moved,
    // and so an action that opens its own dialog lands on top of nothing.
    props.onClose();
    if (kind === 'task') {
      activateTaskFromPointer(item.id);
      return;
    }
    // Favorites are always listed, so they need no place among the recent actions.
    if (kind === 'action') setRecent(rememberAction(item.id, recent()));
    // A frame later, after the dialog's focus restore (queued by onClose)
    // puts focus back where the shortcut would have been pressed: a dialog
    // the action opens then saves that spot, not <body>, to return to.
    requestAnimationFrame(() => (item.run ? item.run() : props.onAction?.(item.id)));
  }

  const emptyText = (query: string) => {
    if (tasks().length === 0 && (props.actions ?? []).length === 0) return 'No open tasks.';
    if (parseSwitcherQuery(query).actionsOnly) return 'No action matches.';
    return props.actions?.length ? 'No task, chat or action matches.' : 'No open task matches.';
  };

  return (
    <PickerDialog
      open={props.open}
      onClose={() => props.onClose()}
      label="Switch to task or run action"
      listLabel="Tasks, chats and actions"
      placeholder={
        props.actions?.length
          ? 'Search tasks, chats, actions, settings and themes… (> for actions only)'
          : 'Switch to task…'
      }
      groups={groups}
      emptyText={emptyText}
      onChoose={choose}
    />
  );
}
