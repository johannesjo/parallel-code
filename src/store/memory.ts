// Project memory in the renderer: who a task's memory belongs to, the block a
// new task's first prompt carries, and the user's review actions. Entries live
// in the main process (`electron/projects/memory.ts`).

import { createSignal } from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
import {
  memoryPromptBlock,
  parseRememberedNote,
  type MemoryEntry,
  type MemoryView,
} from '../../electron/shared/memory';
import { isKanbanAgentTaskId } from '../../electron/shared/project-page-agents';
import { isHiddenAgentTaskId } from '../documents/task-id';
import { invoke } from '../lib/ipc';
import { errMessage, warn as logWarn } from '../lib/log';
import { setStore, store } from './core';
import { NOTIFICATION_ERROR_MS, showNotification } from './notification';
import { syncProjectWorktreeSettings } from './projects';

// Bumped whenever the main process reports a change, so open views reload.
const [memoryRevision, setMemoryRevision] = createSignal(0);
export { memoryRevision };

export function bumpMemoryRevision(): void {
  setMemoryRevision((n) => n + 1);
}

/** Listens for memory changes from agents and other windows; returns the unsubscribe. */
export function listenForMemoryChanges(): () => void {
  return window.electron.ipcRenderer.on(IPC.MemoryChanged, () => bumpMemoryRevision());
}

/** Whether new tasks of a project get its active entries in their first prompt. Default on. */
export function memoryInPrompts(projectId: string): boolean {
  return store.projects.find((p) => p.id === projectId)?.memoryInPrompts !== false;
}

export function setMemoryInPrompts(projectId: string, on: boolean): void {
  const index = store.projects.findIndex((p) => p.id === projectId);
  if (index < 0) return;
  setStore('projects', index, 'memoryInPrompts', on ? undefined : false);
  // Sub-tasks get their first prompt from the main process, which reads it there.
  void syncProjectWorktreeSettings(projectId, store.projects[index]);
}

export interface TaskMemoryContext {
  projectId: string;
  projectPath: string;
  taskName: string;
  baseBranch?: string;
}

/**
 * The project a task's memory belongs to, for the main process to file an
 * agent's request under. Document workspaces have none.
 */
export function taskMemoryContext(taskId: string): TaskMemoryContext {
  const task = store.tasks[taskId];
  if (!task) throw new Error('This task is not open in the app.');
  const project = store.projects.find((p) => p.id === task.projectId);
  if (!project || project.kind === 'document') throw new Error('This task has no project memory.');
  return {
    projectId: project.id,
    projectPath: project.path,
    taskName: task.name,
    ...(task.baseBranch && { baseBranch: task.baseBranch }),
  };
}

/** How long the first prompt waits for the memory before it goes without. */
const MEMORY_PROMPT_TIMEOUT_MS = 5000;

/**
 * The block to append to a task's first prompt: active entries that pass the
 * staleness check. Empty when the project turned it off, the task is a hidden
 * page agent other than Project chat, or nothing is active. A failure sends the
 * prompt without it.
 * `tools`: the session has the app's MCP tools, so a large memory can go as an
 * index that `memory_read` expands (see `memoryPromptBlock`).
 */
export async function memoryForFirstPrompt(
  taskId: string,
  options: { tools: boolean; timeoutMs?: number },
): Promise<string> {
  // Project chat carries the project's work, so it starts with the memory as a
  // task does, a fresh session's brief included; the GitHub page agent does not.
  if (isHiddenAgentTaskId(taskId) && !isKanbanAgentTaskId(taskId)) return '';
  const task = store.tasks[taskId];
  if (!task || !memoryInPrompts(task.projectId)) return '';
  const timeoutMs = options.timeoutMs ?? MEMORY_PROMPT_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const context = taskMemoryContext(taskId);
    const read = invoke<MemoryEntry[]>(IPC.MemoryServed, {
      projectId: context.projectId,
      projectPath: context.projectPath,
      ...(context.baseBranch && { baseBranch: context.baseBranch }),
    });
    // The staleness check runs git; a hung read must not hold the prompt back.
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`no answer within ${timeoutMs / 1000} seconds`)),
        timeoutMs,
      );
    });
    return memoryPromptBlock(await Promise.race([read, late]), { tools: options.tools });
  } catch (err) {
    logWarn('memory', 'Sent the first prompt without project memory', {
      taskId,
      err: errMessage(err),
    });
    return '';
  } finally {
    clearTimeout(timer);
  }
}

export type MemoryChangeRequest =
  | {
      action: 'add';
      entry: { text: string; kind: string; summary?: string; supersedes?: string[] };
      /** Adds nothing, returning null, when an active entry already says the same. */
      ifNew?: boolean;
    }
  | {
      action: 'accept';
      id: string;
      edits?: { text?: string; summary?: string; kind?: string; supersedes?: string[] };
    }
  | { action: 'edit'; id: string; edits: { text?: string; summary?: string; kind?: string } }
  | { action: 'dismiss'; id: string }
  | { action: 'archive'; id: string }
  | { action: 'restore'; id: string }
  | { action: 'reconfirm'; id: string }
  | { action: 'remove'; id: string };

/** Applies a review action; the main process reports the change back, which reloads views. */
export async function changeMemory(
  projectId: string,
  change: MemoryChangeRequest,
): Promise<MemoryEntry | null> {
  const project = store.projects.find((p) => p.id === projectId);
  if (!project) throw new Error('The project is no longer open.');
  return invoke<MemoryEntry | null>(IPC.MemoryChange, {
    projectId,
    projectPath: project.path,
    change,
  });
}

/** How long the notice of a remembered note stays up, so its Undo can be reached. */
const REMEMBERED_NOTICE_MS = 8000;

/**
 * "Remember that…": a message the user sent by hand from one of the app's own
 * prompt boxes that starts with "remember that" or "remember:" saves the rest
 * of its first line to the task's project memory, active at once since the
 * user wrote it. The message itself was sent as usual. A quiet notice offers
 * Undo; a note the checks refuse, or a full memory, is reported and not saved.
 */
export async function rememberFromPrompt(taskId: string, sent: string): Promise<void> {
  const note = parseRememberedNote(sent);
  if (!note) return;
  const task = store.tasks[taskId];
  const project = task && store.projects.find((p) => p.id === task.projectId);
  // A document workspace has no memory: the message was just a message there.
  if (!project || project.kind === 'document') return;
  try {
    const entry = await changeMemory(project.id, {
      action: 'add',
      entry: { text: note.text, kind: note.kind },
      ifNew: true,
    });
    if (!entry) {
      showNotification('Already in project memory');
      return;
    }
    const [undone, setUndone] = createSignal(false);
    showNotification(`Remembered as a ${note.kind}: ${entry.summary}`, {
      durationMs: REMEMBERED_NOTICE_MS,
      action: {
        label: 'Undo',
        run: () => void forgetRemembered(project.id, entry.id).then(setUndone),
        available: () => !undone(),
      },
    });
  } catch (err) {
    showNotification(`Not remembered: ${errMessage(err)}`, { durationMs: NOTIFICATION_ERROR_MS });
  }
}

/** True once the note is gone. */
async function forgetRemembered(projectId: string, entryId: string): Promise<boolean> {
  try {
    await changeMemory(projectId, { action: 'remove', id: entryId });
    showNotification('Removed from project memory');
    return true;
  } catch (err) {
    showNotification(`Could not undo: ${errMessage(err)}`, { durationMs: NOTIFICATION_ERROR_MS });
    return false;
  }
}

/**
 * Accepts proposals one at a time, as the Finish dialog does for the ticked
 * ones. Two proposals may replace the same entry: the first replaces it, and a
 * later one keeps only replacements that are still active instead of failing.
 * One that is no longer a proposal is skipped. Returns the ids it accepted.
 */
export async function acceptProposals(
  projectId: string,
  ids: readonly string[],
): Promise<string[]> {
  const project = store.projects.find((p) => p.id === projectId);
  if (!project) throw new Error('The project is no longer open.');
  const view = await invoke<MemoryView>(IPC.MemoryRead, { projectId, projectPath: project.path });
  const active = new Set(view.entries.filter((e) => e.status === 'active').map((e) => e.id));
  const accepted: string[] = [];
  const failures: string[] = [];
  for (const id of ids) {
    const proposal = view.entries.find((e) => e.id === id);
    // Dismissed or accepted on the Memory page meanwhile: the user already
    // decided there, so the merge does not report it as a failure.
    if (proposal?.status !== 'proposed') continue;
    const asked = proposal.supersedes ?? [];
    const kept = asked.filter((target) => active.has(target));
    try {
      await changeMemory(projectId, {
        action: 'accept',
        id,
        ...(kept.length < asked.length && { edits: { supersedes: kept } }),
      });
      for (const target of kept) active.delete(target);
      active.add(id);
      accepted.push(id);
    } catch (error) {
      failures.push(errMessage(error));
    }
  }
  if (failures.length) throw new Error(failures.join(' '));
  return accepted;
}
