// Project memory in the renderer: who a task's memory belongs to, the block a
// new task's first prompt carries, and the user's review actions. Entries live
// in the main process (`electron/projects/memory.ts`).

import { createSignal } from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
import { memoryPromptBlock, type MemoryEntry } from '../../electron/shared/memory';
import { isHiddenAgentTaskId } from '../documents/task-id';
import { invoke } from '../lib/ipc';
import { errMessage, warn as logWarn } from '../lib/log';
import { setStore, store } from './core';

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
 * page agent, or nothing is active. A failure sends the prompt without it.
 */
export async function memoryForFirstPrompt(
  taskId: string,
  timeoutMs = MEMORY_PROMPT_TIMEOUT_MS,
): Promise<string> {
  if (isHiddenAgentTaskId(taskId)) return '';
  const task = store.tasks[taskId];
  if (!task || !memoryInPrompts(task.projectId)) return '';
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
    return memoryPromptBlock(await Promise.race([read, late]));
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
    }
  | {
      action: 'accept';
      id: string;
      edits?: { text?: string; summary?: string; kind?: string; supersedes?: string[] };
    }
  | { action: 'edit'; id: string; edits: { text?: string; summary?: string; kind?: string } }
  | { action: 'dismiss'; id: string }
  | { action: 'archive'; id: string }
  | { action: 'reconfirm'; id: string };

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
