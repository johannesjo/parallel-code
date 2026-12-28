import { getActiveAgentIds, getAgentMeta } from '../ipc/pty.js';
import type { RemoteAgent, RemoteAttentionState, RemoteTaskContext } from './protocol.js';
import type { RemoteChatSource } from './chat-bridge.js';
import { isGitHubAgentTaskId } from '../shared/github-list.js';
import {
  DOCUMENT_AGENT_TASK_PREFIX,
  isKanbanAgentTaskId,
  kanbanAgentTaskId,
} from '../shared/project-page-agents.js';
import type { StartRemoteServerOptions } from './server-options.js';

/** Build the agent list, deduplicated by taskId (keeps main agent per task). */
export function buildAgentList(
  getTaskName: (taskId: string) => string,
  getAgentStatus: (agentId: string) => {
    status: 'running' | 'exited';
    exitCode: number | null;
    lastLine: string;
  },
  getTaskAttention: (taskId: string) => RemoteAttentionState,
  getTaskContext?: (taskId: string) => RemoteTaskContext | undefined,
  getCollapsedTaskIds?: () => string[],
): RemoteAgent[] {
  const byTask = new Map<string, RemoteAgent>();
  for (const agentId of getActiveAgentIds()) {
    const meta = getAgentMeta(agentId);
    if (!meta) continue;
    // Skip shell/sub-terminals — mobile should only show the main agent
    if (meta.isShell) continue;
    const info = getAgentStatus(agentId);
    const agent: RemoteAgent = {
      agentId,
      taskId: meta.taskId,
      taskName: getTaskName(meta.taskId),
      status: info.status,
      exitCode: info.exitCode,
      lastLine: info.lastLine,
      attention: getTaskAttention(meta.taskId),
      ...getTaskContext?.(meta.taskId),
    };
    // Prefer running agents over exited ones for the same task
    const existing = byTask.get(meta.taskId);
    if (!existing || (agent.status === 'running' && existing.status !== 'running')) {
      byTask.set(meta.taskId, agent);
    }
  }

  if (getCollapsedTaskIds) {
    for (const taskId of getCollapsedTaskIds()) {
      const existing = byTask.get(taskId);
      if (existing) {
        existing.collapsed = true;
      } else {
        const ctx = getTaskContext?.(taskId);
        byTask.set(taskId, {
          agentId: `collapsed:${taskId}`,
          taskId,
          taskName: ctx?.taskName || getTaskName(taskId),
          status: 'exited',
          exitCode: null,
          lastLine: ctx?.lastLine ?? '',
          attention: getTaskAttention(taskId),
          collapsed: true,
          ...ctx,
        });
      }
    }
  }

  return Array.from(byTask.values());
}

/**
 * Add the desktop's running chats. A chat stands in for its task's terminal
 * entry: the terminal only takes the conversation back by ending the chat.
 */
function withChatAgents(
  terminals: RemoteAgent[],
  chats: ReturnType<RemoteChatSource['list']>,
  describe: (taskId: string) => Omit<RemoteAgent, 'agentId' | 'taskId' | 'status' | 'exitCode'>,
): RemoteAgent[] {
  const chatTasks = new Set(chats.map((chat) => chat.taskId));
  return [
    ...terminals.filter((agent) => !chatTasks.has(agent.taskId)),
    ...chats.map(({ agentId, taskId, status }) => ({
      ...describe(taskId),
      agentId,
      taskId,
      status,
      exitCode: null,
      kind: 'chat' as const,
    })),
  ];
}

/**
 * Add the tasks whose agent waits to be resumed. Such a task has no process, so
 * neither the terminals nor the chats list it, and it would vanish from the phone.
 */
export function withSuspendedTasks(
  agents: RemoteAgent[],
  suspendedTaskIds: string[],
  describe: (taskId: string) => Omit<RemoteAgent, 'agentId' | 'taskId' | 'status' | 'exitCode'>,
): RemoteAgent[] {
  // The desktop reports suspension a moment after the process list changes, so
  // a task listed with a process has been resumed already.
  const listed = new Set(agents.map((agent) => agent.taskId));
  return [
    ...agents,
    ...suspendedTaskIds
      .filter((taskId) => !listed.has(taskId))
      .map((taskId) => ({
        ...describe(taskId),
        agentId: `suspended:${taskId}`,
        taskId,
        status: 'exited' as const,
        exitCode: null,
        suspended: true,
      })),
  ];
}

/** The project page agents that run beside the tasks and are not tasks themselves. */
function isPageAgentTaskId(taskId: string): boolean {
  return (
    isGitHubAgentTaskId(taskId) ||
    isKanbanAgentTaskId(taskId) ||
    taskId.startsWith(DOCUMENT_AGENT_TASK_PREFIX)
  );
}

/** The project of a Project chat task id, or undefined for any other task. */
export function projectOfProjectChat(taskId: string): string | undefined {
  const projectId = taskId.slice(kanbanAgentTaskId('').length);
  return isKanbanAgentTaskId(taskId) && projectId ? projectId : undefined;
}

/**
 * Pins each project's Project chat above the tasks and drops the other page
 * agents, which are not tasks: their sessions would otherwise show as tasks
 * named after their project. Project chat is listed while the desktop describes
 * it, which it does while that Project chat is in use.
 */
export function withProjectChats(
  agents: RemoteAgent[],
  projectChatTaskIds: string[],
  describe: (taskId: string) => Omit<RemoteAgent, 'agentId' | 'taskId' | 'status' | 'exitCode'>,
): RemoteAgent[] {
  const live = new Map(agents.map((agent) => [agent.taskId, agent]));
  const chats: RemoteAgent[] = [];
  for (const taskId of new Set(projectChatTaskIds)) {
    const projectId = projectOfProjectChat(taskId);
    if (!projectId) continue;
    const session = live.get(taskId);
    // Its own entry: no lane, and never minimized, since it is not on the board.
    const { lane: _lane, collapsed: _collapsed, kind: _kind, ...context } = describe(taskId);
    chats.push({
      ...context,
      agentId: session?.agentId ?? `project-chat:${taskId}`,
      taskId,
      status: session?.status ?? 'exited',
      exitCode: session?.exitCode ?? null,
      // A native chat has no terminal to stream, so the phone opens the conversation.
      ...(session?.kind && { kind: session.kind }),
      ...(session?.suspended && { suspended: true }),
      projectChat: projectId,
    });
  }
  return [...chats, ...agents.filter((agent) => !isPageAgentTaskId(agent.taskId))];
}

/** The tasks a phone lists: terminals, chats, suspended tasks and each Project chat. */
export function createAgentList(opts: StartRemoteServerOptions): () => RemoteAgent[] {
  // Defensive default for the optional signature: every real caller wires
  // attention via mobileTaskBridge, so 'idle' is only used if a future caller
  // omits it.
  const getTaskAttention: (taskId: string) => RemoteAttentionState =
    opts.getTaskAttention ?? (() => 'idle');
  const describeTask = (taskId: string) => ({
    taskName: opts.getTaskName(taskId),
    lastLine: '',
    attention: getTaskAttention(taskId),
    ...opts.getTaskContext?.(taskId),
  });
  return () => {
    const withProcess = withChatAgents(
      buildAgentList(
        opts.getTaskName,
        opts.getAgentStatus,
        getTaskAttention,
        opts.getTaskContext,
        opts.getCollapsedTaskIds,
      ),
      opts.chats?.list() ?? [],
      describeTask,
    );
    return withProjectChats(
      withSuspendedTasks(withProcess, opts.getSuspendedTaskIds?.() ?? [], describeTask),
      opts.getProjectChatTaskIds?.() ?? [],
      describeTask,
    );
  };
}
