// Memory as the app serves it: the entries with their staleness against a base
// branch, for the Memory page, agents and new tasks' first prompts.

import { getMainBranch } from '../ipc/git.js';
import { resolveCommit } from '../ipc/git-merge-tree.js';
import { warn as logWarn } from '../log.js';
import { getUserDataDir } from '../user-data-dir.js';
import {
  isServed,
  memoryPromptBlock,
  type MemoryEntry,
  type MemoryView,
} from '../shared/memory.js';
import { readMemory } from './memory.js';
import { memoryStaleness } from './memory-staleness.js';

export interface MemoryProjectContext {
  projectId: string;
  projectPath: string;
  /** The branch new work lands on; unset is the project's main branch. */
  baseBranch?: string;
}

async function baseOf(context: MemoryProjectContext): Promise<string | undefined> {
  if (context.baseBranch) return context.baseBranch;
  return getMainBranch(context.projectPath).catch(() => undefined);
}

/** The base head to record on an entry the user accepts; unset when git cannot tell. */
export async function memoryBaseHead(context: MemoryProjectContext): Promise<string | undefined> {
  const base = await baseOf(context);
  if (!base) return undefined;
  return (await resolveCommit(context.projectPath, base).catch(() => null)) ?? undefined;
}

export async function memoryView(root: string, context: MemoryProjectContext): Promise<MemoryView> {
  const entries = await readMemory(root, context.projectId);
  const base = await baseOf(context);
  if (!base) {
    const staleness: MemoryView['staleness'] = {};
    for (const entry of entries)
      if (entry.status === 'active')
        staleness[entry.id] = entry.citations?.length
          ? { state: 'unknown', reason: 'the base branch could not be found' }
          : { state: 'current' };
    return { entries, staleness };
  }
  return { entries, staleness: await memoryStaleness(context.projectPath, base, entries), base };
}

/** Active entries an agent may see: proposed, superseded, archived and withheld ones never are. */
export async function servedMemory(
  root: string,
  context: MemoryProjectContext,
): Promise<{ entries: MemoryEntry[]; view: MemoryView }> {
  const view = await memoryView(root, context);
  const entries = view.entries.filter(
    (entry) => entry.status === 'active' && isServed(view.staleness[entry.id]),
  );
  return { entries, view };
}

/**
 * The memory block for the first prompt of a task the main process starts (a
 * coordinator sub-task or a delegation attempt), as the renderer adds it to the
 * tasks it starts. Never rejects: a failed or slow read gives '' and the prompt
 * goes without, because the staleness check runs git and must not hold it back.
 */
export async function memoryForFirstPrompt(
  context: MemoryProjectContext,
  timeoutMs = 5000,
  root: () => string = getUserDataDir,
): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`no answer within ${timeoutMs / 1000} seconds`)),
      timeoutMs,
    );
  });
  try {
    const { entries } = await Promise.race([servedMemory(root(), context), late]);
    // Tasks the main process starts always get the app's MCP tools, memory_read included.
    return memoryPromptBlock(entries, { tools: true });
  } catch (err) {
    logWarn('memory', 'Sent the first prompt without project memory', {
      projectId: context.projectId,
      err: err instanceof Error ? err.message : String(err),
    });
    return '';
  } finally {
    clearTimeout(timer);
  }
}
