import { createSignal } from 'solid-js';
import { produce } from 'solid-js/store';
import { invoke } from '../lib/ipc';
import { IPC } from '../../electron/ipc/channels';
import { store, setStore } from './core';
import type { AgentDef } from '../ipc/types';
import type { Agent, Task } from './types';
import { refreshTaskStatus, clearAgentActivity, markAgentSpawned } from './taskStatus';
import { forgetAgentPromptTime } from './agentHookStatus';
import { saveState } from './persistence';
import { refreshUsage, usageProviderForAgent } from './usage';
import { assignFreshSessionId } from './session-ids';
import { widenTaskColumnForAgentPanes } from './task-column';
import { forgetAgentPrompts } from '../lib/prompt-history';
import { isTaskTerminalBorrowed } from '../lib/task-terminal-host';
import { canAssignSessionId } from '../../electron/shared/session-resume';
import { sessionAgentForCommand, type SessionRecord } from '../../electron/shared/session-record';
import { warn as logWarn, errMessage } from '../lib/log';

const [agentsLoaded, setAgentsLoaded] = createSignal(false);
const [agentsLoadFailed, setAgentsLoadFailed] = createSignal(false);

/** False until the first agent list arrived, so "none installed" is not shown while it is empty. */
export { agentsLoaded };
/** The listing failed, so an empty agent list says nothing about what is installed. */
export { agentsLoadFailed };

export async function loadAgents(): Promise<void> {
  try {
    const defaults = await invoke<AgentDef[]>(IPC.ListAgents);
    const custom = store.customAgents;
    const customIds = new Set(custom.map((a) => a.id));
    setStore('availableAgents', [...defaults.filter((d) => !customIds.has(d.id)), ...custom]);
    setAgentsLoaded(true);
    setAgentsLoadFailed(false);
  } catch (error) {
    setAgentsLoadFailed(true);
    throw error;
  }
}

/**
 * Pin a first pane that has no session id (a teleported one, where
 * `--teleport` picked its session, or one from before ids were minted) to the
 * newest session in the worktree, which is still its own. Its resume is otherwise positional — "the newest session here" —
 * and would take over the conversation of the pane being added.
 */
async function pinIdlessFirstPane(taskId: string): Promise<void> {
  const task = store.tasks[taskId];
  const first = task?.agentIds[0] ? store.agents[task.agentIds[0]] : undefined;
  if (!task || !first || task.agentSessionIds?.[first.id]) return;
  if (!canAssignSessionId(first.def.command)) return;
  const agent = sessionAgentForCommand(first.def.command);
  try {
    const sessions = await invoke<SessionRecord[]>(IPC.ListSessions, { cwd: task.worktreePath });
    const newest = sessions.find((session) => session.agent === agent);
    if (!newest || !store.tasks[taskId] || store.tasks[taskId].agentSessionIds?.[first.id]) return;
    setStore('tasks', taskId, 'agentSessionIds', (ids) => ({ ...ids, [first.id]: newest.id }));
  } catch (err) {
    logWarn('agents', 'failed to pin the first pane session', { taskId, error: errMessage(err) });
  }
}

export async function addAgentToTask(taskId: string, agentDef: AgentDef): Promise<string | null> {
  if (!store.tasks[taskId]) return null;
  await pinIdlessFirstPane(taskId);
  const task = store.tasks[taskId];
  if (!task) return null;

  const agentId = crypto.randomUUID();
  const agent: Agent = {
    id: agentId,
    taskId,
    def: agentDef,
    resumed: false,
    status: 'running',
    exitCode: null,
    signal: null,
    lastOutput: [],
    generation: 0,
  };

  setStore(
    produce((s) => {
      s.agents[agentId] = agent;
      assignFreshSessionId(s, taskId, agentId, agentDef.command);
      s.tasks[taskId].agentIds.push(agentId);
      s.tasks[taskId].selectedAgentId = agentId;
      if (!isTaskTerminalBorrowed(taskId)) s.activeAgentId = agentId;
      s.lastAgentId = agentDef.id;
    }),
  );

  // The new pane splits the task body; keep every pane workable.
  widenTaskColumnForAgentPanes(taskId);

  // Start the agent as "busy" immediately, before any PTY data arrives.
  markAgentSpawned(agentId);
  void saveState();
  return agentId;
}

/** The primary draft belongs to this terminal launch, including any interrupted paste. */
function resetPrimaryInput(task: Task, pending?: boolean): void {
  task.terminalInputPending = pending;
  task.terminalInputPendingFromQuestion = undefined;
  task.interruptedPromptPaste = undefined;
}

export async function closeAgentInTask(taskId: string, agentId: string): Promise<void> {
  const task = store.tasks[taskId];
  if (!task || task.agentIds.length <= 1 || !task.agentIds.includes(agentId)) return;

  await invoke(IPC.KillAgent, { agentId }).catch(console.error);
  setStore(
    produce((s) => {
      const t = s.tasks[taskId];
      if (!t) return;

      const idx = t.agentIds.indexOf(agentId);
      if (idx === -1 || t.agentIds.length <= 1) return;
      forgetAgentPrompts(t, agentId);

      if (idx === 0) {
        const next = s.agents[t.agentIds[1]];
        resetPrimaryInput(t, next?.terminalInputPending);
        if (next) next.terminalInputPending = undefined;
        t.mainAgentView = undefined;
        t.codexChatThreadId = undefined;
        t.codexChatHandoff = undefined;
        t.claudeChatSessionId = undefined;
        t.chatPermissionMode = undefined;
      }
      t.agentIds.splice(idx, 1);
      const promptedAgentIds = t.promptedAgentIds?.filter((id) => id !== agentId);
      t.promptedAgentIds =
        promptedAgentIds && promptedAgentIds.length > 0 ? promptedAgentIds : undefined;
      delete s.agents[agentId];
      forgetAgentPromptTime(agentId);

      const fallbackAgentId = t.agentIds[Math.min(idx, t.agentIds.length - 1)] ?? null;
      if (s.activeAgentId === agentId) {
        s.activeAgentId = fallbackAgentId;
      }
      if (t.selectedAgentId === agentId) {
        t.selectedAgentId = fallbackAgentId ?? undefined;
      }
    }),
  );

  // Drop the pane before clearing its busy state so queued writes cannot run.
  clearAgentActivity(agentId);
  refreshTaskStatus(taskId);
  void saveState();
}

export function markAgentExited(
  agentId: string,
  exitInfo: { exit_code: number | null; signal: string | null; last_output: string[] },
): void {
  const agent = store.agents[agentId];
  setStore(
    produce((s) => {
      if (s.agents[agentId]) {
        s.agents[agentId].status = 'exited';
        s.agents[agentId].canvasTools = undefined;
        s.agents[agentId].capabilities = undefined;
        s.agents[agentId].sessionInstanceId = undefined;
        s.agents[agentId].exitCode = exitInfo.exit_code;
        s.agents[agentId].signal = exitInfo.signal;
        s.agents[agentId].lastOutput = exitInfo.last_output;
      }
    }),
  );
  if (agent) {
    clearAgentActivity(agentId);
    refreshTaskStatus(agent.taskId);
    // A finished session just moved its agent's meter; the slow poll would lag by minutes.
    const provider = usageProviderForAgent(agent.def.id);
    if (provider) void refreshUsage(provider);
  }
}

function prepareRestart(agent: Agent, task: Task | undefined): void {
  // Effects must never see a running replacement between turns while it is booting.
  markAgentSpawned(agent.id);
  agent.terminalInputPending = undefined;
  if (task?.agentIds[0] === agent.id) resetPrimaryInput(task);
}

export function restartAgent(agentId: string, useResumeArgs: boolean): void {
  setStore(
    produce((s) => {
      if (s.agents[agentId]) {
        prepareRestart(s.agents[agentId], s.tasks[s.agents[agentId].taskId]);
        s.agents[agentId].status = 'running';
        s.agents[agentId].canvasTools = undefined;
        s.agents[agentId].capabilities = undefined;
        s.agents[agentId].sessionInstanceId = undefined;
        s.agents[agentId].exitCode = null;
        s.agents[agentId].signal = null;
        s.agents[agentId].lastOutput = [];
        s.agents[agentId].resumed = useResumeArgs;
        s.agents[agentId].spawnDelayMs = undefined;
        s.agents[agentId].attachExisting = false;
        s.agents[agentId].generation += 1;
        // A resume continues the pane's existing session, so its id stands.
        // A restart without resume is a new conversation and needs a new one.
        if (!useResumeArgs) {
          s.agents[agentId].requireResumeSuccess = undefined;
          const agent = s.agents[agentId];
          assignFreshSessionId(s, agent.taskId, agentId, agent.def.command);
          const task = s.tasks[agent.taskId];
          if (task) forgetAgentPrompts(task, agentId);
        }
      }
    }),
  );
}

/**
 * Records that the launch for the agent's current `generation` succeeded. Restart, switch and
 * expand clear `attachExisting` for the one launch that replaces the old process. Any later mount
 * of the pane, such as Retry after its column crashed, attaches to this session instead of
 * stopping it. A launch that a newer restart overtook leaves the flag to that restart.
 */
export function markAgentLaunched(agentId: string, generation: number | undefined): void {
  const agent = store.agents[agentId];
  if (agent?.attachExisting !== false || agent.generation !== generation) return;
  setStore('agents', agentId, 'attachExisting', true);
}

/**
 * Relaunch a pane, running or exited, with `extraArgs` added to this and every
 * later launch of it (an empty list clears them). It resumes the pane's
 * conversation, because CLI flags such as Claude's `--chrome` only take effect
 * at startup and the point is to keep the history.
 */
export function resumeAgentWithFlags(agentId: string, extraArgs: string[]): void {
  if (!store.agents[agentId]) return;
  setAgentExtraArgs(agentId, extraArgs);
  restartAgent(agentId, true);
  void saveState();
}

/** Set `extraArgs` for every later launch of the pane (an empty list clears them); callers save. */
export function setAgentExtraArgs(agentId: string, extraArgs: string[]): void {
  if (!store.agents[agentId]) return;
  setStore(
    produce((s) => {
      // A fresh object: the pane's def may be the shared default's object, and
      // assigning (not merging) is what lets an empty list remove the flags.
      const def: AgentDef = { ...s.agents[agentId].def, extra_args: extraArgs };
      if (!extraArgs.length) delete def.extra_args;
      s.agents[agentId].def = def;
    }),
  );
}

export function switchAgent(agentId: string, newDef: AgentDef): void {
  setStore(
    produce((s) => {
      if (s.agents[agentId]) {
        prepareRestart(s.agents[agentId], s.tasks[s.agents[agentId].taskId]);
        // Switching CLI starts a fresh conversation, and the new CLI may not
        // take an assigned id at all — so re-decide rather than carry over.
        assignFreshSessionId(s, s.agents[agentId].taskId, agentId, newDef.command);
        const task = s.tasks[s.agents[agentId].taskId];
        if (task) forgetAgentPrompts(task, agentId);
        s.agents[agentId].def = newDef;
        s.agents[agentId].status = 'running';
        s.agents[agentId].canvasTools = undefined;
        s.agents[agentId].capabilities = undefined;
        s.agents[agentId].sessionInstanceId = undefined;
        s.agents[agentId].exitCode = null;
        s.agents[agentId].signal = null;
        s.agents[agentId].lastOutput = [];
        s.agents[agentId].resumed = false;
        s.agents[agentId].spawnDelayMs = undefined;
        s.agents[agentId].attachExisting = false;
        s.agents[agentId].generation += 1;
      }
    }),
  );
}

export function addCustomAgent(agent: AgentDef): void {
  setStore(
    produce((s) => {
      s.customAgents.push(agent);
    }),
  );
  void refreshAvailableAgents();
}

/** The fields a custom agent's editor sets; its id never changes. */
export type CustomAgentFields = Pick<
  AgentDef,
  'name' | 'command' | 'args' | 'resume_args' | 'skip_permissions_args'
>;

/** Same def with the edited fields, keeping what a pane added to its own copy. */
function withCustomAgentFields(def: AgentDef, fields: CustomAgentFields): AgentDef {
  return { ...def, ...fields, description: `Custom agent: ${fields.name}` };
}

/**
 * Change a custom agent in place. The id stays, so its env file and the tasks
 * that use it stay linked. Tasks keep their own copy of the def (it is saved
 * with them), so those copies are updated too: the change applies the next
 * time any of them starts. A running agent keeps the launch it has.
 */
export function updateCustomAgent(agentId: string, fields: CustomAgentFields): void {
  setStore(
    produce((s) => {
      const index = s.customAgents.findIndex((a) => a.id === agentId);
      if (index === -1) return;
      s.customAgents[index] = withCustomAgentFields(s.customAgents[index], fields);
      for (const agent of Object.values(s.agents)) {
        if (agent.def.id === agentId) agent.def = withCustomAgentFields(agent.def, fields);
      }
      for (const task of Object.values(s.tasks)) {
        if (task.savedAgentDef?.id === agentId)
          task.savedAgentDef = withCustomAgentFields(task.savedAgentDef, fields);
        if (task.savedAgentDefs?.some((def) => def.id === agentId))
          task.savedAgentDefs = task.savedAgentDefs.map((def) =>
            def.id === agentId ? withCustomAgentFields(def, fields) : def,
          );
      }
    }),
  );
  void refreshAvailableAgents();
  void saveState();
}

export function removeCustomAgent(agentId: string): void {
  setStore(
    produce((s) => {
      s.customAgents = s.customAgents.filter((a) => a.id !== agentId);
      // Custom agent ids are slugs of the name, so a later agent with the same
      // name would otherwise silently inherit this one's env file.
      delete s.agentEnvFiles[agentId];
    }),
  );
  void refreshAvailableAgents();
}

/** Point an agent at a `KEY=VALUE` env file, or clear it with an empty path.
 *  Applies to built-in and custom agents alike, and takes effect on the next
 *  spawn — the file itself is read by the main process, never by the renderer. */
export function setAgentEnvFile(agentId: string, filePath: string): void {
  const trimmed = filePath.trim();
  setStore(
    produce((s) => {
      if (trimmed) s.agentEnvFiles[agentId] = trimmed;
      else delete s.agentEnvFiles[agentId];
    }),
  );
}

/** Rebuild availableAgents from backend defaults + custom agents. */
async function refreshAvailableAgents(): Promise<void> {
  const defaults = await invoke<AgentDef[]>(IPC.ListAgents);
  const custom = store.customAgents;
  const customIds = new Set(custom.map((a) => a.id));
  setStore('availableAgents', [...defaults.filter((d) => !customIds.has(d.id)), ...custom]);
}

/** Capability comes from the completed launch, including reattachment to an existing PTY. */
export function setAgentCanvasTools(agentId: string, available: boolean): void {
  if (store.agents[agentId]?.status === 'running')
    setStore('agents', agentId, 'canvasTools', available);
}
