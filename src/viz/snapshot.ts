import type { CardTaskState } from '../components/board/task-state';
import type { VizAgent, VizLines, VizSnapshot, VizStatus, VizTask } from './types';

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

/** What a visualization is told: every project, and every open task with its agents. */
export function buildVizSnapshot(source: VizSource): VizSnapshot {
  const open = new Set(source.tasks.map((task) => task.id));
  const tasks = source.tasks.map((task): VizTask => {
    const parentId = task.coordinatedBy;
    const lines = source.lines(task.id);
    return {
      id: task.id,
      name: task.name,
      projectId: task.projectId,
      // A parent the page was never told about would be a dangling reference.
      ...(parentId !== undefined && open.has(parentId) ? { parentId } : {}),
      status: STATUS[source.taskState(task.id)],
      ...(lines ? { lines } : {}),
      agents: task.agentIds.flatMap((id) => {
        const agent = source.agent(id);
        return agent ? [{ id, ...agent }] : [];
      }),
    };
  });
  const projects = source.projects.map(({ id, name, color }) => ({ id, name, color }));
  return { version: 1, projects, tasks };
}
