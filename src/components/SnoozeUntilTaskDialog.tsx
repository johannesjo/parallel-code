import { Show, createEffect, createMemo, createSignal } from 'solid-js';
import { filterSwitcherItems } from '../lib/task-switcher';
import { snoozeTaskUntilTaskDone } from '../store/background-tasks';
import { store } from '../store/core';
import { sortByProjectGroup } from '../store/sidebar-order';
import { snoozeUntilTaskTargets } from '../store/snooze-until-task';
import { PickerDialog } from './PickerDialog';
import { ProjectSwatch } from './ProjectSwatch';
import { switcherItem } from './TaskSwitcher';

const [snoozingId, setSnoozingId] = createSignal<string>();

/** Asks which task `taskId` should wait on, then snoozes it until that one is done. */
export function openSnoozeUntilTask(taskId: string): void {
  setSnoozingId(taskId);
}

export function closeSnoozeUntilTask(): void {
  setSnoozingId(undefined);
}

/** Tasks `taskId` can wait on, its own project's first: work mostly depends on its neighbours. */
function targetIds(taskId: string): string[] {
  const ids = sortByProjectGroup(snoozeUntilTaskTargets(taskId).map((task) => task.id));
  const own = (id: string) => store.tasks[id]?.projectId === store.tasks[taskId]?.projectId;
  return [...ids.filter(own), ...ids.filter((id) => !own(id))];
}

const sameIds = (a: string[], b: string[]) =>
  a.length === b.length && a.every((id, index) => id === b[index]);

function ProjectIcon(props: { taskId: string }) {
  const project = () => store.projects.find((p) => p.id === store.tasks[props.taskId]?.projectId);
  return <Show when={project()}>{(p) => <ProjectSwatch color={p().color} icon={p().icon} />}</Show>;
}

/**
 * Picks the task another one is snoozed until. Hosted by the app, because the
 * row or menu it was opened from can unmount while it is open.
 */
export function SnoozeUntilTaskDialog() {
  const task = () => store.tasks[snoozingId() ?? ''];
  // Compared by id, so the polls that refresh git and PR state leave the rows in place.
  const ids = createMemo<string[]>(
    () => {
      const current = task();
      return current ? targetIds(current.id) : [];
    },
    [],
    { equals: sameIds },
  );
  const items = createMemo(() => ids().map(switcherItem));

  // Forgotten with its task, so a task that comes back doesn't reopen the dialog.
  createEffect(() => {
    if (snoozingId() && !task()) closeSnoozeUntilTask();
  });

  function choose(waitedId: string): void {
    const taskId = snoozingId();
    closeSnoozeUntilTask();
    if (taskId) snoozeTaskUntilTaskDone(taskId, waitedId);
  }

  return (
    <PickerDialog
      open={!!task()}
      onClose={closeSnoozeUntilTask}
      label={`Snooze “${task()?.name}” until another task is done`}
      listLabel="Tasks to wait for"
      placeholder="Search by task, project or branch…"
      groups={(query) => [
        { kind: 'task', label: 'Open tasks', items: filterSwitcherItems(items(), query) },
      ]}
      emptyText={() =>
        items().length === 0 ? 'No other open task to wait for.' : 'No open task matches.'
      }
      onChoose={(item) => choose(item.id)}
      detailIcon={(item) => <ProjectIcon taskId={item.id} />}
    >
      <div class="snooze-until-task-intro">
        <h2>Snooze “{task()?.name}” until…</h2>
        <p>It keeps running and returns when the task you pick is merged, closed or minimized.</p>
      </div>
    </PickerDialog>
  );
}
