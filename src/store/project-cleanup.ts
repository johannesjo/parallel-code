import { kanbanAgentTaskId } from '../../electron/shared/project-page-agents';
import { store } from './core';
import { removeProject } from './projects';
import { disarmSpCompletion } from './superProductivity';
import { allowLibrarySnapshot, suppressLibrarySnapshot } from './library';
import { holdQueue } from './task-queue';
import { setStartWhenDone, suggestionsStartingWhenDone } from './task-suggestions';
import { closeTask } from './tasks';

/**
 * Close every task that belongs to `projectId` (coordinators last so children
 * are gone first), then remove the project itself. If any close fails, the
 * project is kept so the user can retry without losing project metadata.
 */
export async function removeProjectWithTasks(projectId: string): Promise<void> {
  // Each close frees a place, which the next in Project chat's line would take.
  const releaseQueue = holdQueue(kanbanAgentTaskId(projectId));
  try {
    await closeTasksAndRemove(projectId);
  } finally {
    releaseQueue();
  }
}

async function closeTasksAndRemove(projectId: string): Promise<void> {
  const taskIds = store.taskOrder.filter((tid) => store.tasks[tid]?.projectId === projectId);
  const collapsedTaskIds = store.collapsedTaskOrder.filter(
    (tid) => store.tasks[tid]?.projectId === projectId,
  );

  // Close tasks sequentially to avoid concurrent git operations on the same repo.
  // Must happen before removeProject() since closeTask needs the project path.
  const allIds = [...taskIds, ...collapsedTaskIds];
  const isCoordinator = (tid: string) => store.tasks[tid]?.coordinatorMode === true;
  const ordered = [...allIds.filter((tid) => !isCoordinator(tid)), ...allIds.filter(isCoordinator)];
  const disarmed: [taskId: string, suggestionId: string][] = [];
  for (const tid of ordered) {
    // Removing a project never completes linked Super Productivity tasks, even
    // one whose own close failed earlier and left its completion armed for Retry.
    disarmSpCompletion(tid);
    // Nor records them in the Library: they were not finished.
    suppressLibrarySnapshot(tid);
    // Nor starts what waits for them.
    const task = store.tasks[tid];
    for (const { id } of task ? suggestionsStartingWhenDone(task) : []) {
      setStartWhenDone(tid, id, false);
      disarmed.push([tid, id]);
    }
    // closeTask handles and stores its own errors, so this should not throw.
    await closeTask(tid);
  }

  // A closed task stays in the store, marked removing, until its exit animation ends.
  const hasRemainingTasks = allIds.some((tid) => {
    const task = store.tasks[tid];
    return task?.projectId === projectId && task.closingStatus !== 'removing';
  });
  if (hasRemainingTasks) {
    // A task whose close failed stays, and closing it later is a real close.
    for (const tid of allIds) allowLibrarySnapshot(tid);
    for (const [tid, id] of disarmed)
      if (store.tasks[tid]?.closingStatus !== 'removing') setStartWhenDone(tid, id, true);
    return;
  }

  removeProject(projectId);
}
