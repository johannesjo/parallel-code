import { Show, createResource, createSignal } from 'solid-js';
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
  /** Also delete the project's Library; kept unless the user asks. */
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
  // Unticked: the Library outlives its project unless the user says otherwise.
  const [deleteData, setDeleteData] = createSignal(false);
  const libraryItems = () => dataCount()?.libraryItems ?? 0;
  const message = () =>
    taskCount() > 0
      ? `This project has ${taskCount()} open task(s). Removing it will also close all tasks, delete their worktrees and branches.`
      : 'Are you sure you want to remove this project?';

  return (
    <ConfirmDialog
      open={props.projectId !== null}
      title="Remove project?"
      message={
        <>
          {message()}
          <Show when={libraryItems() > 0}>
            <p style={{ margin: '12px 0 0' }}>
              Its Library keeps {libraryItems()} finished task{libraryItems() === 1 ? '' : 's'}. It
              stays unless you delete it, and comes back if you add the project again.
            </p>
            <label
              style={{ display: 'flex', 'align-items': 'center', gap: '8px', 'margin-top': '8px' }}
            >
              <input
                type="checkbox"
                checked={deleteData()}
                onChange={(e) => setDeleteData(e.currentTarget.checked)}
              />
              Also delete its Library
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
          const deleting = deleteData() && libraryItems() > 0;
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
