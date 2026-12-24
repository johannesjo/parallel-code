import { Show, type JSX } from 'solid-js';
import { store } from '../store/core';
import { setArchivedChildrenShown } from '../store/store';
import { SidebarFold } from './SidebarFold';

/**
 * Folds a coordinator's archived children behind one quiet sidebar row, so tasks
 * the coordinator gave up stay restorable without crowding the live ones.
 */
export function ArchivedChildrenGroup(props: {
  coordinatorId: string;
  count: number;
  children: JSX.Element;
}) {
  const shown = () => store.tasks[props.coordinatorId]?.archivedChildrenShown === true;
  const listId = () => `sidebar-archived-${props.coordinatorId}`;
  return (
    <Show when={props.count > 0}>
      <SidebarFold
        indented
        controls={listId()}
        shown={shown()}
        label={`${props.count} archived`}
        title={shown() ? 'Hide archived subtasks' : 'Show archived subtasks'}
        onToggle={() => setArchivedChildrenShown(props.coordinatorId, !shown())}
      />
      <div id={listId()} class="sidebar-rows">
        <Show when={shown()}>{props.children}</Show>
      </div>
    </Show>
  );
}
