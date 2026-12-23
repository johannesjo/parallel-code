// What an agent can do with project memory: read the entries its task may see
// and propose new ones. The project comes from the authenticated task id, never
// from the agent; the renderer, which owns tasks, says which project that is.

import { validatePath } from '../ipc/validate.js';
import { validateBranchName } from '../mcp/validation.js';
import type { AgentMemoryEntry, MemoryEntry, MemoryProposalInput } from '../shared/memory.js';
import { proposeMemory } from './memory.js';
import { servedMemory, type MemoryProjectContext } from './memory-service.js';
import { validateProjectId } from './storage.js';

export interface TaskMemoryContext extends MemoryProjectContext {
  taskName: string;
}

/** Checks the renderer's answer as untrusted input before any path is built from it. */
export function parseTaskMemoryContext(raw: unknown): TaskMemoryContext {
  if (!raw || typeof raw !== 'object') throw new Error('This task has no project memory.');
  const context = raw as Record<string, unknown>;
  validatePath(context.projectPath, 'projectPath');
  if (typeof context.taskName !== 'string') throw new Error('taskName must be a string.');
  return {
    projectId: validateProjectId(context.projectId),
    projectPath: context.projectPath as string,
    taskName: context.taskName.slice(0, 200),
    ...(context.baseBranch !== undefined && {
      baseBranch: validateBranchName(context.baseBranch, 'baseBranch'),
    }),
  };
}

/** `note` says what the agent has to mind about the entry. */
function agentEntry(entry: MemoryEntry, note?: string): AgentMemoryEntry {
  return {
    id: entry.id,
    kind: entry.kind,
    summary: entry.summary,
    text: entry.text,
    ...(entry.citations && { citations: entry.citations }),
    ...(note && { note }),
  };
}

export function createAgentMemoryOps(options: {
  root: () => string;
  /** The project of a task, as the renderer knows it; throws for an unknown task. */
  resolveTask: (taskId: string) => Promise<unknown>;
  onChanged: (projectId: string) => void;
}) {
  const context = async (taskId: string) =>
    parseTaskMemoryContext(await options.resolveTask(taskId));
  return {
    readMemory: async (taskId: string): Promise<{ entries: AgentMemoryEntry[] }> => {
      const { entries, view } = await servedMemory(options.root(), await context(taskId));
      const accepted = entries.map((entry) =>
        agentEntry(
          entry,
          view.staleness[entry.id]?.state === 'changed'
            ? 'Cited code changed since the user accepted this; check it still holds.'
            : undefined,
        ),
      );
      // So it does not propose them again. Other tasks' proposals stay out: nobody vouched for them.
      const waiting = view.entries
        .filter(
          ({ status, source }) =>
            status === 'proposed' && source.kind === 'agent' && source.taskId === taskId,
        )
        .map((entry) =>
          agentEntry(
            entry,
            'Your proposal, which still waits for the user: do not follow it yet or propose it again.',
          ),
        );
      return { entries: [...accepted, ...waiting] };
    },
    proposeMemory: async (taskId: string, input: MemoryProposalInput) => {
      const task = await context(taskId);
      const entry = await proposeMemory(
        options.root(),
        task.projectId,
        input,
        { taskId, taskName: task.taskName },
        task.projectPath,
      );
      options.onChanged(task.projectId);
      return {
        id: entry.id,
        status: 'proposed' as const,
        message:
          'Saved as a proposal. The user reviews it in the app; it reaches new tasks only once accepted.',
      };
    },
  };
}
