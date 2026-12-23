import type { CardTaskState } from '../components/board/task-state';
import type { TaskReason } from '../store/sidebar-attention';
import type { VizAgent, VizAttention, VizLines, VizSnapshot, VizStatus, VizTask } from './types';

/** The slice of the app a snapshot is built from. */
export interface VizSource {
  projects: readonly { id: string; name: string; color: string }[];
  /** Open tasks, in sidebar order. */
  tasks: readonly {
    id: string;
    name: string;
    projectId: string;
    coordinatedBy?: string;
    agentIds: readonly string[];
  }[];
  taskState(taskId: string): CardTaskState;
  lines(taskId: string): VizLines | undefined;
  /** The task's most pressing reason in the Needs you list, if any. */
  attention(taskId: string): Pick<TaskReason, 'kind' | 'label' | 'since' | 'detail'> | undefined;
  agent(agentId: string): Omit<VizAgent, 'id'> | undefined;
}

const STATUS: Record<CardTaskState, VizStatus> = {
  active: 'working',
  needs_input: 'needs-you',
  error: 'failed',
  // The agent's part is over and the work waits for the user's review.
  review: 'done',
  ready: 'idle',
  idle: 'idle',
};

const ATTENTION: Record<TaskReason['kind'], VizAttention['kind']> = {
  question: 'question',
  project_chat: 'question',
  review: 'review',
  launch_failed: 'problem',
  delivery_failed: 'problem',
  integration_issue: 'problem',
};

/** The reason without its detail, which can hold error text and paths. */
function attentionFor(reason: ReturnType<VizSource['attention']>): VizAttention | undefined {
  if (!reason) return undefined;
  const { kind, label, since } = reason;
  return { kind: ATTENTION[kind], label, ...(since !== undefined ? { since } : {}) };
}

/** What a visualization is told: every project, and every open task with its agents. */
export function buildVizSnapshot(source: VizSource): VizSnapshot {
  const open = new Set(source.tasks.map((task) => task.id));
  const tasks = source.tasks.map((task): VizTask => {
    const parentId = task.coordinatedBy;
    const lines = source.lines(task.id);
    const attention = attentionFor(source.attention(task.id));
    return {
      id: task.id,
      name: task.name,
      projectId: task.projectId,
      // A parent the page was never told about would be a dangling reference.
      ...(parentId !== undefined && open.has(parentId) ? { parentId } : {}),
      status: STATUS[source.taskState(task.id)],
      ...(lines ? { lines } : {}),
      ...(attention ? { attention } : {}),
      agents: task.agentIds.flatMap((id) => {
        const agent = source.agent(id);
        return agent ? [{ id, ...agent }] : [];
      }),
    };
  });
  const projects = source.projects.map(({ id, name, color }) => ({ id, name, color }));
  return { version: 1, projects, tasks };
}
