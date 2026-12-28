import { createStore, reconcile } from 'solid-js/store';
import { IPC } from '../../electron/ipc/channels';
import { askCodeEnvFile } from '../../electron/shared/ask-code-models';
import type { ConsultAgent, ConsultView } from '../../electron/shared/consult';
import { isHiddenAgentTaskId } from '../documents/task-id';
import { invoke } from '../lib/ipc';
import { errMessage, warn as logWarn } from '../lib/log';
import { store } from './core';
import { composerInputBlocker } from './delegation';
import { projectChatStrategist } from './project-chat-models';
import { runsInDocker } from './docker-task';

const [consultsByTask, setConsultsByTask] = createStore<Record<string, ConsultView[] | undefined>>(
  {},
);

/** The task's consults, newest last, as the main process reports them. */
export function taskConsults(taskId: string): ConsultView[] {
  return consultsByTask[taskId] ?? [];
}

export function cancelConsult(taskId: string, consultId: string): Promise<unknown> {
  return invoke(IPC.ConsultRequest, { action: 'cancel', taskId, consultId });
}

/** Where a consult runs, and for Project chat who answers it with which model. */
export interface ConsultContextReply {
  cwd: string;
  projectId: string;
  envFile?: string;
  provider?: ConsultAgent;
  model?: string;
  effort?: string;
}

/**
 * Where a consult for this task runs. Refuses when the user has not turned consults on,
 * or the task cannot host one: a Docker task's agent would read the host, a page agent
 * has no worktree. Project chat always may: its strategist answers, read-only in the
 * project checkout, since a fast front desk needs someone to escalate to.
 */
export function consultContext(taskId: string, agent: ConsultAgent): ConsultContextReply {
  const task = store.tasks[taskId];
  const strategist = projectChatStrategist(taskId);
  if (task && !task.closingStatus && strategist)
    return {
      cwd: task.worktreePath,
      projectId: task.projectId,
      envFile: askCodeEnvFile(strategist.agent, store.agentEnvFiles),
      provider: strategist.agent,
      model: strategist.model || undefined,
      effort: strategist.effort || undefined,
    };
  if (!store.consultEnabled)
    throw new Error('Consults are turned off in Settings › Orchestration.');
  // A closing task's cleanup may already have run; nothing would stop a consult started now.
  if (!task || task.closingStatus || isHiddenAgentTaskId(taskId))
    throw new Error('This task cannot run consults.');
  if (runsInDocker(task)) throw new Error('Consults are not available in Docker tasks.');
  return {
    cwd: task.worktreePath,
    projectId: task.projectId,
    envFile: askCodeEnvFile(agent, store.agentEnvFiles),
  };
}

// Why the notice must wait in the renderer, or null. Main checks the terminal itself.
function noticeBlocker(consult: ConsultView): string | null {
  const task = store.tasks[consult.taskId];
  const caller = store.agents[consult.callerAgentId];
  // A close stops the agent too: it is told once the task stays and it runs again. A chat asks
  // under a session that is no agent here; main finds out whether it runs.
  if (consult.cancelledBy === 'close') {
    if (task?.closingStatus && task.closingStatus !== 'error') return 'The task is closing.';
    if (caller && caller.status !== 'running') return 'The agent is not running.';
  }
  if (!task || !caller) return null;
  return composerInputBlocker(task, task.agentIds[0] === consult.callerAgentId);
}

const DELIVERY_INTERVAL_MS = 500;

function deliverPendingNotices(inFlight: Set<string>): void {
  for (const consults of Object.values(consultsByTask)) {
    for (const consult of consults ?? []) {
      if (consult.notice !== 'pending' || inFlight.has(consult.id) || noticeBlocker(consult))
        continue;
      inFlight.add(consult.id);
      void invoke(IPC.ConsultRequest, { action: 'deliver', consultId: consult.id })
        .catch((error: unknown) =>
          logWarn('consult', 'Consult notice delivery failed', {
            consultId: consult.id,
            err: errMessage(error),
          }),
        )
        .finally(() => inFlight.delete(consult.id));
    }
  }
}

function replyToMain(reqId: string, ok: boolean, data?: unknown, error?: string): void {
  invoke(IPC.Remote_RendererReply, { reqId, ok, data, error }).catch((err: unknown) =>
    logWarn('consult', 'Consult context reply failed', { err: errMessage(err) }),
  );
}

/** Call once at app start: mirrors consult state, answers context requests, delivers notices. */
export function startConsults(): () => void {
  const offChanged = window.electron.ipcRenderer.on(IPC.ConsultChanged, (data: unknown) => {
    const { taskId, consults } = (data ?? {}) as { taskId?: unknown; consults?: unknown };
    if (typeof taskId !== 'string' || !Array.isArray(consults)) return;
    if (consults.length) setConsultsByTask(taskId, reconcile(consults as ConsultView[]));
    else setConsultsByTask(taskId, undefined);
  });
  const offContext = window.electron.ipcRenderer.on(
    IPC.MCP_ConsultContextRequest,
    (data: unknown) => {
      const { reqId, taskId, agent } = (data ?? {}) as Record<string, unknown>;
      if (typeof reqId !== 'string') return;
      try {
        if (typeof taskId !== 'string' || (agent !== 'claude' && agent !== 'codex'))
          throw new Error('Invalid consult context request');
        replyToMain(reqId, true, consultContext(taskId, agent));
      } catch (error) {
        replyToMain(reqId, false, undefined, errMessage(error));
      }
    },
  );
  const inFlight = new Set<string>();
  const timer = setInterval(() => deliverPendingNotices(inFlight), DELIVERY_INTERVAL_MS);
  return () => {
    offChanged();
    offContext();
    clearInterval(timer);
  };
}
