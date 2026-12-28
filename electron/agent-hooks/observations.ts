import { error as logError } from '../log.js';
import {
  activityEvidenceFromHook,
  terminalPermissionAnswer,
  transitionAgentHookStatus,
  type ActivityEvidence,
  type AgentActivityObservation,
  type AgentActivitySnapshot,
  type AgentHookEventPayload,
  type AgentHookStatusUpdate,
  type ReducedAgentHookStatus,
} from './status.js';

interface LiveObservation {
  observation: AgentActivityObservation;
  status?: ReducedAgentHookStatus;
  /** Undefined until this Codex launch reports its own approval UI over OSC 7501. */
  codexPermissionOpen?: boolean;
}

// One entry per live PTY, never a history of retired launches or hook events.
const live = new Map<string, LiveObservation>();
let sequence = 0;
const listeners = new Set<(observation: AgentActivityObservation) => void>();

function publish(observation: AgentActivityObservation): void {
  for (const listener of listeners) {
    try {
      listener(observation);
    } catch (err) {
      logError('agent-hooks', 'activity observation listener threw', err);
    }
  }
}

export function onAgentActivityObservation(
  listener: (observation: AgentActivityObservation) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function registerAgentLaunch(launch: {
  agentId: string;
  taskId: string;
  launchId: string;
  /** Its hooks report the text of each prompt it is sent. */
  reportsPrompts?: boolean;
}): void {
  const observation: AgentActivityObservation = {
    kind: 'launch',
    ...launch,
    sequence: ++sequence,
    at: Date.now(),
  };
  live.set(launch.agentId, { observation });
  publish(observation);
}

export function isCurrentAgentLaunch(agentId: string, taskId: string, launchId: string): boolean {
  const current = live.get(agentId)?.observation;
  return !!launchId && current?.launchId === launchId && current.taskId === taskId;
}

/** An old process exit must never retire its same-ID replacement. */
export function retireAgentLaunch(agentId: string, launchId: string): void {
  const current = live.get(agentId)?.observation;
  if (current?.launchId !== launchId) return;
  live.delete(agentId);
  publish({
    kind: 'retired',
    agentId,
    taskId: current.taskId,
    launchId,
    sequence: ++sequence,
    at: Date.now(),
  });
}

/** Input submission invalidates a finished-turn fact without claiming hook activity. */
export function invalidateAgentActivity(agentId: string, launchId: string): void {
  const current = live.get(agentId);
  if (current?.observation.launchId !== launchId || current.status?.state !== 'done') return;
  const observation: AgentActivityObservation = {
    kind: 'invalidated',
    agentId,
    taskId: current.observation.taskId,
    launchId,
    sequence: ++sequence,
    at: Date.now(),
    reportsPrompts: current.observation.reportsPrompts,
  };
  live.set(agentId, { ...current, observation, status: undefined });
  publish(observation);
}

/** Codex runs PermissionRequest before choosing a human, automatic review or cached approval. */
export function reconcileCodexHook(
  agentId: string,
  update: AgentHookStatusUpdate,
): AgentHookStatusUpdate | null {
  const current = live.get(agentId);
  if (current?.codexPermissionOpen === undefined) return update;
  if (update.event === 'PermissionRequest' && update.prompt === 'permission') return null;
  if (
    current.codexPermissionOpen &&
    update.state === 'working' &&
    (update.event === 'PreToolUse' || update.event === 'PostToolUse')
  )
    return null;
  if (update.state === 'done' || update.event === 'UserPromptSubmit')
    current.codexPermissionOpen = false;
  return update;
}

/** For a hooked Codex, only the opening and closing of an approval dialog come from the TUI. */
export function reconcileCodexPermissionReport(
  agentId: string,
  update: AgentHookStatusUpdate,
): AgentHookStatusUpdate | null {
  const current = live.get(agentId);
  if (!current) return null;
  const open = update.prompt === 'permission';
  current.codexPermissionOpen = open;
  const previous = current.status;
  // The dialog has no hook call ID. Only its own report can name the command.
  if (open || (previous?.state === 'waiting' && previous.prompt === 'permission')) return update;
  return null;
}

export function observeAgentHook(
  event: AgentHookEventPayload,
): AgentActivityObservation | undefined {
  return observeActivity(event, 'hook');
}

/** True when input went to a reported dialog. A permission answer resumes its
 * tool while the user's underlying composer draft stays pending. */
export function observeAgentDialogInput(
  agentId: string,
  launchId: string,
  data: string,
  codex: boolean,
  readScreen: (inspect: (screen: string) => void) => void,
): boolean {
  const current = live.get(agentId);
  if (current?.observation.launchId !== launchId || current.status?.state !== 'waiting')
    return false;
  const status = current.status;
  const answer = terminalPermissionAnswer(status, data, codex);
  const resume = () => {
    // A newer hook or a replacement PTY can arrive while the screen is being parsed.
    if (live.get(agentId) !== current) return;
    observeActivity(
      {
        ...status,
        agentId,
        taskId: current.observation.taskId,
        launchId,
        state: 'working',
        event: 'PermissionAnswered',
        prompt: undefined,
        at: Date.now(),
      },
      'terminal',
    );
  };
  if (typeof answer === 'function') {
    readScreen((screen) => {
      if (answer(screen)) resume();
    });
  } else if (answer) resume();
  return true;
}

function observeActivity(
  event: AgentHookEventPayload,
  kind: 'hook' | 'terminal',
): AgentActivityObservation | undefined {
  if (!event.launchId || !isCurrentAgentLaunch(event.agentId, event.taskId, event.launchId)) return;
  const previous = live.get(event.agentId);
  const status = transitionAgentHookStatus(previous?.status, event);
  if (status === previous?.status) return;
  const observation: AgentActivityObservation = {
    ...event,
    ...status,
    kind,
    launchId: event.launchId,
    sequence: ++sequence,
    at: status.updatedAt,
    reportsPrompts: previous?.observation.reportsPrompts,
  };
  live.set(event.agentId, { ...previous, observation, status });
  publish(observation);
  return observation;
}

export function getAgentActivitySnapshot(): AgentActivitySnapshot {
  return {
    sequence,
    observations: [...live.values()].map(({ observation }) => ({ ...observation })),
  };
}

export function getAgentActivityEvidence(
  agentId: string,
  now = Date.now(),
): ActivityEvidence | undefined {
  const current = live.get(agentId);
  if (!current) return;
  if (current.status)
    return activityEvidenceFromHook(
      agentId,
      current.observation.launchId,
      current.status,
      now,
      current.observation.kind === 'terminal' ? 'terminal' : 'hook',
    );
  return {
    agentId,
    launchId: current.observation.launchId,
    source: 'process',
    activity: 'unknown',
    event: current.observation.kind === 'invalidated' ? 'PromptSubmitted' : 'ProcessStarted',
    freshness: 'unknown',
  };
}
