import { createEffect, createRoot, untrack } from 'solid-js';
import { createStore, produce, reconcile } from 'solid-js/store';
import { IPC } from '../../electron/ipc/channels';
import type {
  DelegationChanged,
  DelegationRequest,
  DelegationState,
  PeerMessage,
  TaskAuthorityInput,
} from '../../electron/shared/delegation-types';
import { invoke } from '../lib/ipc';
import { warn as logWarn } from '../lib/log';
import { store, setStore } from './core';
import { isLandedTaskState } from './landing';
import { isHiddenAgentTaskId, isKanbanAgentTaskId } from '../documents/task-id';
import type { AgentDef } from '../ipc/types';
import type { PersistedTask, Project, Task } from './types';

export const [delegationStates, setDelegationStates] = createStore<Record<string, DelegationState>>(
  {},
);

export function delegationRequest<T>(request: DelegationRequest): Promise<T> {
  return invoke<T>(IPC.DelegationRequest, request);
}

/** Acknowledge the backend policy before displaying or persisting a change. */
export async function setMcpOrchestrationEnabled(enabled: boolean): Promise<void> {
  await delegationRequest({ action: 'orchestrationSetting', enabled });
  setStore('mcpOrchestrationEnabled', enabled);
}

/** Like project peer policies: the main process applies the change before the UI shows it. */
export async function setAllowCrossProjectReads(enabled: boolean): Promise<void> {
  await delegationRequest({ action: 'crossProjectReadSetting', enabled });
  setStore('allowCrossProjectReads', enabled);
}

export async function setAllowCrossProjectTasks(enabled: boolean): Promise<void> {
  await delegationRequest({ action: 'crossProjectTaskSetting', enabled });
  setStore('allowCrossProjectTasks', enabled);
}

export function taskAuthorityInput(
  task: Task | PersistedTask,
  project: Project,
  agent: AgentDef | undefined,
  agentEnvFile?: string,
): TaskAuthorityInput {
  return {
    taskId: task.id,
    name: task.name,
    projectId: project.id,
    projectRoot: project.path,
    worktreePath: task.worktreePath,
    branchName: task.branchName,
    gitIsolation: task.gitIsolation,
    parentTaskId: task.coordinatedBy,
    createdByTaskId: task.createdByTaskId,
    handedToTaskId: task.handedToTaskId,
    coordinatorMode: task.coordinatorMode,
    autoMergeChildren: task.autoMergeChildren,
    autoSendChildUpdates: task.autoSendChildUpdates,
    externalWorktree: task.externalWorktree,
    integrationPolicy: task.integrationPolicy,
    delegationPaused: task.delegationPaused,
    coordinatorMessagesHeld: task.coordinatorMessagesHeld,
    delegationParent: task.delegationParent,
    agentCommand: agent?.command ?? '',
    agentArgs: agent?.args ?? [],
    agentSkipArgs: agent?.skip_permissions_args,
    agentEnvFile,
    dockerMode: task.dockerMode,
    dockerImage: task.dockerImage,
    verifyCommand: project.verifyCommand,
    maxConcurrentTasks: task.maxConcurrentTasks,
    propagateSkipPermissions: task.propagateSkipPermissions,
  };
}

export async function registerTaskAuthority(task: Task, agent?: AgentDef): Promise<void> {
  const project = store.projects.find((p) => p.id === task.projectId);
  if (!project) throw new Error('Project not found');
  const registeredTask = store.tasks[task.id];
  await delegationRequest({
    action: 'register',
    task: taskAuthorityInput(
      task,
      project,
      agent,
      agent ? store.agentEnvFiles[agent.id] : undefined,
    ),
  });
  if (!registeredTask || store.tasks[task.id] !== registeredTask) return;
  void refreshDelegationState(task.id).catch((error: unknown) => {
    logWarn('delegation.hydration', 'Delegation state hydration failed', {
      taskId: task.id,
      error: String(error),
    });
  });
}

let nextStateRevision = 0;
const stateRevisions = new Map<string, number>();

export function applyDelegationChange(change: DelegationChanged): void {
  stateRevisions.set(change.taskId, ++nextStateRevision);
  if ('state' in change) {
    if (!store.tasks[change.taskId]) return;
    setDelegationStates(change.taskId, reconcile(change.state));
    setStore('tasks', change.taskId, 'delegationPaused', change.state.paused);
    setStore(
      'tasks',
      change.taskId,
      'coordinatorMessagesHeld',
      change.state.coordinatorMessagesHeld === true,
    );
    if (change.state.attempts.length > 0)
      setStore('tasks', change.taskId, 'delegationParent', true);
  } else {
    for (const id of change.detachedChildIds) {
      stateRevisions.set(id, ++nextStateRevision);
      if (!store.tasks[id]) continue;
      setStore('tasks', id, {
        coordinatedBy: undefined,
        controlledBy: undefined,
        mcpConfigPath: undefined,
        mcpLaunchArgs: undefined,
        integrationPolicy: undefined,
        delegationPaused: change.paused ?? true,
        mcpStartupStatus: undefined,
        mcpStartupError: undefined,
      });
    }
  }
}

/** Ends a child's link to its parent; both tasks keep their worktrees and keep running. */
export async function detachFromParent(taskId: string): Promise<void> {
  const change = await delegationRequest<DelegationChanged>({ action: 'detachChild', taskId });
  applyDelegationChange(change);
}

async function loadDelegationState(taskId: string, isCurrent: () => boolean): Promise<void> {
  const task = store.tasks[taskId];
  if (!task) return;
  const revision = ++nextStateRevision;
  stateRevisions.set(taskId, revision);
  const state = await delegationRequest<DelegationState>({ action: 'state', taskId });
  if (
    state &&
    isCurrent() &&
    store.tasks[taskId] === task &&
    stateRevisions.get(taskId) === revision
  )
    applyDelegationChange({ taskId, state });
}

export function refreshDelegationState(taskId: string): Promise<void> {
  return loadDelegationState(taskId, () => true);
}

/** Subscribe before reading snapshots; task adoption and restoration need no mounted panel. */
export function startDelegationStateHydration(): () => void {
  let disposed = false;
  const unsubscribe = window.electron.ipcRenderer.on(IPC.DelegationChanged, (data: unknown) => {
    if (!disposed) applyDelegationChange(data as DelegationChanged);
  });
  const dispose = createRoot((dispose) => {
    let previous = new Map<string, Task>();
    createEffect(() => {
      const tasks = new Map(
        Object.entries(store.tasks).filter(
          ([id, task]) =>
            !isHiddenAgentTaskId(id) &&
            store.projects.find((project) => project.id === task.projectId)?.kind !== 'document',
        ),
      );
      untrack(() => {
        for (const taskId of previous.keys()) {
          if (tasks.has(taskId)) continue;
          setDelegationStates(produce((states) => delete states[taskId]));
          stateRevisions.delete(taskId);
        }
        for (const [taskId, task] of tasks) {
          if (previous.get(taskId) === task) continue;
          void loadDelegationState(taskId, () => !disposed).catch((error: unknown) => {
            if (!disposed && store.tasks[taskId] === task)
              logWarn('delegation.hydration', 'Delegation state hydration failed', {
                taskId,
                error: String(error),
              });
          });
        }
        previous = tasks;
      });
    });
    return dispose;
  });
  return () => {
    disposed = true;
    unsubscribe();
    dispose();
  };
}

const peerDeliveriesInFlight = new Set<string>();

/**
 * Why the renderer holds back a queued peer message, or null when main may try
 * to deliver it. Shown on the queued message, so every hold needs a reason.
 */
export function peerDeliveryBlocker(
  message: PeerMessage,
  state: Pick<DelegationState, 'paused' | 'coordinatorMessagesHeld'>,
  now = Date.now(),
): string | null {
  // Drafts and typing hold terminals only, and a chat's session is not in this store.
  if (message.toChat) return null;
  const { taskId, agentId, sessionInstanceId } = message.recipient;
  const task = store.tasks[taskId];
  const agent = store.agents[agentId];
  // The task composer targets the first pane. An explicit handoff to a
  // reviewer in another pane must not wait for that unrelated draft.
  const checkComposerDraft = message.origin !== 'user' || task?.agentIds[0] === agentId;
  if (
    !task ||
    !agent ||
    agent.taskId !== taskId ||
    !task.agentIds.includes(agentId) ||
    agent.status === 'exited' ||
    (agent.sessionInstanceId && agent.sessionInstanceId !== sessionInstanceId)
  )
    return 'Recipient session ended';
  if (
    task.closingStatus === 'closing' ||
    task.closingStatus === 'removing' ||
    isLandedTaskState(task.landingState)
  )
    return 'Task is closing';
  if (task.delegationPaused || state.paused) return 'Delivery is paused';
  if (coordinatorMessageHeld(message, state)) return 'Project chat messages are stopped';
  if (task.controlledBy === 'human' && message.origin !== 'user')
    return 'You are controlling this task';
  return composerInputBlocker(task, checkComposerDraft, now);
}

/** Whether the user stopped the coordinator's messages to this message's recipient. */
function coordinatorMessageHeld(
  message: PeerMessage,
  state: Pick<DelegationState, 'coordinatorMessagesHeld'>,
): boolean {
  return (
    (store.tasks[message.recipient.taskId]?.coordinatorMessagesHeld === true ||
      state.coordinatorMessagesHeld === true) &&
    isKanbanAgentTaskId(message.sender.taskId)
  );
}

/**
 * Why automatic input to a task must wait for the user or another automatic
 * message, or null. `checkComposerDraft` is set when the input goes to the
 * task's first pane, which the task composer targets.
 */
export function composerInputBlocker(
  task: Task,
  checkComposerDraft: boolean,
  now = Date.now(),
): string | null {
  if (task.initialPrompt) return 'Waiting for the task prompt to send first';
  if (task.automationWriteInFlight) return 'Waiting for another automatic message';
  if (checkComposerDraft && (task.promptDraftActive || task.promptDraft?.trim()))
    return 'Your draft in the task prompt is unsent';
  if (task.terminalInputPending) return 'Unsent input in the task terminal';
  if ((task.userActivityHoldUntil ?? 0) > now) return 'Waiting for you to stop typing';
  if (checkComposerDraft && task.prefillPrompt) return 'A prefilled prompt is unsent';
  // Manual completion summaries can remain unread indefinitely. Only
  // reserve input for an automatic notification or a user-edited one.
  if (
    checkComposerDraft &&
    task.stagedNotification &&
    ((task.autoSendChildUpdates ?? task.coordinatorMode) || task.stagedNotification.userEdited)
  )
    return 'A subtask notification is waiting to send';
  return null;
}

/** Delivery runs independently of task panels, including for background children. */
export function startPeerMessageDelivery(onDelivered: (message: PeerMessage) => void): () => void {
  let disposed = false;
  const loggedFailures = new Set<string>();
  const timer = setInterval(() => {
    if (!store.mcpOrchestrationEnabled) return;
    const recipients = new Set<string>();
    for (const state of Object.values(delegationStates)) {
      for (const message of state.messages) {
        // Main delivers to chats itself.
        if (message.state !== 'waiting' || message.toChat) continue;
        const { taskId, agentId, sessionInstanceId } = message.recipient;
        if (recipients.has(agentId)) continue;
        // A held coordinator message keeps its place without blocking other senders.
        if (coordinatorMessageHeld(message, state)) continue;
        recipients.add(agentId);
        const agent = store.agents[agentId];
        if (peerDeliveriesInFlight.has(agentId) || !agent || peerDeliveryBlocker(message, state))
          continue;
        const generation = agent.generation;
        peerDeliveriesInFlight.add(agentId);
        void delegationRequest<{
          deliveryId: string;
          state: PeerMessage['state'];
          reason?: string;
        }>({ action: 'deliverMessage', deliveryId: message.deliveryId, agentId, sessionInstanceId })
          .then((result) => {
            if (disposed || !untrack(() => store.tasks[taskId] && delegationStates[taskId])) return;
            setDelegationStates(taskId, 'messages', (m) => m.deliveryId === result.deliveryId, {
              state: result.state,
              reason: result.reason,
            });
            if (result.state === 'delivered' && store.agents[agentId]?.generation === generation)
              onDelivered(message);
          })
          .catch((error: unknown) => {
            if (disposed || loggedFailures.has(message.deliveryId)) return;
            loggedFailures.add(message.deliveryId);
            logWarn('delegation.delivery', 'Peer message delivery failed', {
              deliveryId: message.deliveryId,
              error: String(error),
            });
          })
          .finally(() => peerDeliveriesInFlight.delete(agentId));
      }
    }
  }, 1_000);
  return () => {
    disposed = true;
    clearInterval(timer);
  };
}

export function isSupportedDelegationAgent(agent: AgentDef): boolean {
  return ['claude', 'codex', 'copilot'].includes(agent.command.split('/').pop() ?? '');
}

export function hasUserMcpConfiguration(args: string[]): boolean {
  return args.some(
    (arg) =>
      /^(--mcp-config|--additional-mcp-config|--strict-mcp-config)(=|$)/.test(arg) ||
      /^(?:(?:--config|-c)=)?mcp_servers(?:\.|\[|=)/.test(arg),
  );
}

interface PeerComposer {
  getText(): string;
  setText(value: string): void;
}

/** A composer belongs to the first pane; peer messages never select a different pane. */
export function canUsePeerComposer(
  task: Task,
  message: PeerMessage,
  composer: PeerComposer | undefined,
  enabled: boolean,
): boolean {
  const agentId = task.agentIds[0];
  return (
    enabled &&
    !!composer &&
    message.state === 'waiting' &&
    !peerDeliveriesInFlight.has(agentId) &&
    message.recipient.taskId === task.id &&
    message.recipient.agentId === agentId &&
    !!store.agents[agentId]?.sessionInstanceId &&
    store.agents[agentId].sessionInstanceId === message.recipient.sessionInstanceId &&
    composer.getText() === ''
  );
}

/** Called synchronously by the explicit Review action; never submits terminal input. */
export function usePeerComposer(
  task: Task,
  message: PeerMessage,
  composer: PeerComposer | undefined,
  enabled: boolean,
): boolean {
  if (!composer || !canUsePeerComposer(task, message, composer, enabled)) return false;
  composer.setText(message.prompt);
  setStore('tasks', task.id, 'promptDraftActive', true);
  return true;
}
