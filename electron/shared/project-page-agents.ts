import { isGitHubAgentTaskId } from './github-list.js';

export const KANBAN_AGENT_PREFIX = 'kanban-agent-';
/** A document workspace's agent; shared with the MCP server, which shows it no task cards. */
export const DOCUMENT_AGENT_TASK_PREFIX = 'doc-agent-';

/** The Kanban board's planning agent; its own session, apart from the GitHub page's. */
export function kanbanAgentTaskId(projectId: string): string {
  return `${KANBAN_AGENT_PREFIX}${projectId}`;
}

export function isKanbanAgentTaskId(id: string | null): boolean {
  return id?.startsWith(KANBAN_AGENT_PREFIX) === true;
}

/**
 * A project page's agent lives on its page; activating it as a task would close the page.
 * Shared with the main process, which lets these agents create independent tasks.
 */
export function isProjectPageAgentTaskId(id: string | null): boolean {
  return isGitHubAgentTaskId(id) || isKanbanAgentTaskId(id);
}

/**
 * Whether the project coordinator (the Kanban page's agent) follows up on a task:
 * the tasks it created, and those the user handed to it. The one place that
 * decides it.
 */
export function coordinatorFollows(
  coordinatorTaskId: string,
  task: { createdByTaskId?: string; handedToTaskId?: string },
): boolean {
  return (
    isKanbanAgentTaskId(coordinatorTaskId) &&
    (task.createdByTaskId === coordinatorTaskId || task.handedToTaskId === coordinatorTaskId)
  );
}
