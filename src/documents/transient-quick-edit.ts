/**
 * Files opened just to read or tweak (transient quick edits) leave no trace:
 * on leaving one, its copy is deleted unless it holds work of its own, and
 * one that does is kept and listed under Opened files from then on.
 */
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { errMessage, warn } from '../lib/log';
import { store } from '../store/core';
import { getProject, keepQuickEdit, removeProject } from '../store/projects';
import { disposeHiddenAgentTasks } from './agent-task';
import { afterLeaving, quickEditClaimed, setDocumentLeftHandler } from './store';
import { documentAgentTaskId } from './task-id';

/** A prompt sent to the document agent: its conversation lives in the copy's folder. */
function agentWasUsed(projectId: string): boolean {
  return !!store.tasks[documentAgentTaskId(projectId)]?.lastPrompt.trim();
}

/** Keeps or deletes one transient quick edit that is no longer open. */
export async function settleTransientQuickEdit(projectId: string): Promise<void> {
  const project = getProject(projectId);
  if (!project?.quickEditTransient || store.activeDocumentProjectId === projectId) return;
  if (agentWasUsed(projectId)) {
    keepQuickEdit(projectId);
    return;
  }
  try {
    // Before deleting: a live agent session in the copy's folder blocks that on Windows.
    // An unused session loses nothing, and a kept copy restarts it on reopen.
    await disposeHiddenAgentTasks(projectId);
    // Reopened meanwhile, or about to be: its copy is in use again, and its
    // next leave settles it.
    if (store.activeDocumentProjectId === projectId || quickEditClaimed(project.path)) return;
    const deleted = await invoke<boolean>(IPC.DiscardUnusedQuickEdit, {
      projectRoot: project.path,
    });
    if (deleted) removeProject(projectId);
    else keepQuickEdit(projectId);
  } catch (err) {
    // Stays transient, so the next start tries again; the original has every edit.
    warn('documents', 'Could not clean up a quick edit', { projectId, err: errMessage(err) });
  }
}

/**
 * Settles the transient quick edits a quit or crash left behind, then each one
 * as it is left. Returns the unsubscribe.
 */
export function startTransientQuickEdits(): () => void {
  setDocumentLeftHandler(settleTransientQuickEdit);
  for (const project of store.projects)
    if (project.quickEditTransient) afterLeaving(() => settleTransientQuickEdit(project.id));
  return () => setDocumentLeftHandler(null);
}
