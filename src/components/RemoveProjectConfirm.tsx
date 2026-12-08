import { Show, createEffect, createResource, createSignal, onCleanup } from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
import { ConfirmDialog } from './ConfirmDialog';
import { invoke } from '../lib/ipc';
import { store, removeProject, removeProjectWithTasks } from '../store/store';
import { getProjectTaskCount } from './project-remove-confirmation';
import { disposeHiddenAgentTasks } from '../documents/agent-task';
import { errMessage, error as logError, warn as logWarn } from '../lib/log';
import { NOTIFICATION_ERROR_MS, showNotification } from '../store/notification';

/**
 * Hidden agents are disposed only after the project is gone: while it exists, a
 * mounted page may recreate a task deleted under it, leaving an orphan session.
 * A project kept because a task failed to close keeps its agents.
 */
export async function removeProjectAndHiddenAgents(
  projectId: string,
  closeTasks: boolean,
  /** Also delete the project's Library and memory; kept unless the user asks. */
  deleteData = false,
) {
  if (closeTasks) await removeProjectWithTasks(projectId);
  else removeProject(projectId);
  if (store.projects.some((p) => p.id === projectId)) return;
  await disposeHiddenAgentTasks(projectId);
  if (deleteData) await invoke(IPC.ProjectDataDelete, { projectId });
}

interface ProjectDataCount {
  libraryItems: number;
  memoryEntries?: number;
}

/** What the project keeps after its tasks are gone; null when it cannot be read. */
async function readProjectDataCount(projectId: string): Promise<ProjectDataCount | null> {
  try {
    return await invoke<ProjectDataCount>(IPC.ProjectDataCount, { projectId });
  } catch (err) {
    logWarn('project', 'Could not count the project Library', { projectId, err: errMessage(err) });
    return null;
  }
}

/** How long the dialog waits for the Library and memory count before it opens without. */
const COUNT_WAIT_MS = 300;

interface RemoveProjectConfirmProps {
  /** Project to remove; null keeps the dialog closed. */
  projectId: string | null;
  /** Called when the dialog should close (confirm or cancel). */
  onDone: () => void;
  /** Called after removal has been initiated (e.g. to close a parent dialog). */
  onRemoved?: () => void;
}

/**
 * Confirmation dialog for removing a project, shared by every remove-project
 * entry point so they all warn about the tasks that will be closed.
 */
export function RemoveProjectConfirm(props: RemoveProjectConfirmProps) {
  const taskCount = () => (props.projectId ? getProjectTaskCount(store, props.projectId) : 0);
  const [dataCount] = createResource(() => props.projectId, readProjectDataCount);
  // The dialog opens once the count is in, so its delete option does not push the
  // buttons down under the cursor; a slow read opens it without the option, and
  // a count arriving after that is not shown in the dialog already open.
  const [waitedLong, setWaitedLong] = createSignal(false);
  const [openedWithoutCount, setOpenedWithoutCount] = createSignal(false);
  createEffect(() => {
    setWaitedLong(false);
    setOpenedWithoutCount(false);
    if (props.projectId === null) return;
    const timer = setTimeout(() => {
      setWaitedLong(true);
      if (dataCount.loading) setOpenedWithoutCount(true);
    }, COUNT_WAIT_MS);
    onCleanup(() => clearTimeout(timer));
  });
  const ready = () => !dataCount.loading || waitedLong();
  // Unticked: the Library and memory outlive the project unless the user says otherwise.
  const [deleteData, setDeleteData] = createSignal(false);
  // While a new count loads, the resource still holds the previous project's.
  const count = () => (dataCount.loading || openedWithoutCount() ? undefined : dataCount());
  const libraryItems = () => count()?.libraryItems ?? 0;
  const memoryEntries = () => count()?.memoryEntries ?? 0;
  const hasData = () => libraryItems() > 0 || memoryEntries() > 0;
  const kept = () => {
    const tasks = libraryItems();
    const entries = memoryEntries();
    const parts = [
      tasks > 0 && `its Library keeps ${tasks} finished task${tasks === 1 ? '' : 's'}`,
      entries > 0 && `its memory holds ${entries} ${entries === 1 ? 'entry' : 'entries'}`,
    ];
    return parts.filter(Boolean).join(' and ');
  };
  const message = () =>
    taskCount() > 0
      ? `This project has ${taskCount()} open task(s). Removing it will also close all tasks, delete their worktrees and branches.`
      : 'Are you sure you want to remove this project?';

  return (
    <ConfirmDialog
      open={props.projectId !== null && ready()}
      title="Remove project?"
      message={
        <>
          {message()}
          <Show when={hasData()}>
            <p style={{ margin: '12px 0 0' }}>
              {kept().charAt(0).toUpperCase() + kept().slice(1)}. They stay unless you delete them,
              and come back if you add the project again.
            </p>
            <label
              style={{ display: 'flex', 'align-items': 'center', gap: '8px', 'margin-top': '8px' }}
            >
              <input
                type="checkbox"
                checked={deleteData()}
                onChange={(e) => setDeleteData(e.currentTarget.checked)}
              />
              {memoryEntries() > 0 && libraryItems() > 0
                ? 'Also delete its Library and memory'
                : memoryEntries() > 0
                  ? 'Also delete its memory'
                  : 'Also delete its Library'}
            </label>
          </Show>
        </>
      }
      confirmLabel={taskCount() > 0 ? 'Remove all' : 'Remove'}
      danger
      onConfirm={() => {
        const id = props.projectId;
        if (id) {
          // Hidden agent sessions (document, GitHub) live outside the task lists.
          const deleting = deleteData() && hasData();
          removeProjectAndHiddenAgents(id, taskCount() > 0, deleting).catch((err: unknown) => {
            logError('project', 'Removing project failed', err, { projectId: id });
            showNotification(`Could not remove project: ${errMessage(err)}`, {
              durationMs: NOTIFICATION_ERROR_MS,
            });
          });
        }
        setDeleteData(false);
        props.onDone();
        props.onRemoved?.();
      }}
      onCancel={() => {
        setDeleteData(false);
        props.onDone();
      }}
    />
  );
}
