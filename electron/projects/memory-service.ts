// Memory as the app serves it: the entries with their staleness against a base
// branch, for the Memory page, agents and new tasks' first prompts.

import { getMainBranch } from '../ipc/git.js';
import { resolveCommit } from '../ipc/git-merge-tree.js';
import { isServed, type MemoryEntry, type MemoryView } from '../shared/memory.js';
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
