// What the coordinator learns from its agents' terminals: PTY exits, respawns,
// interrupts and submitted prompts, plus lifecycle hook events. Also the
// per-agent output subscription and buffers those events reset.

import type { CoordinatorInternals } from './internals.js';
import { getAgentMeta, onPtyEvent, subscribeToAgent, unsubscribeFromAgent } from '../../ipc/pty.js';
import { onAgentHookEvent, onAgentPrompt } from '../../agent-hooks/events.js';
import { isClaudeCommand } from '../../agent-hooks/launch-args.js';
import { onAgentActivityObservation } from '../../agent-hooks/observations.js';
import type { AgentHookEventPayload } from '../../agent-hooks/status.js';
import type { CoordinatedTask } from '../types.js';
import {
  findTaskByAgentId,
  advanceReviewRevision,
  resolveIdleWaiters,
  withdrawCloseSuggestion,
} from './internals.js';

// Tool hooks of an interrupted turn can still land shortly after the Esc; no
// Stop follows them, so they must not re-arm hook ownership (mirrors the
// renderer's INTERRUPT_SUPPRESS_MS).
const HOOK_INTERRUPT_SUPPRESS_MS = 5_000;
const HOOK_TOOL_EVENTS: ReadonlySet<string> = new Set([
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest',
]);

/** True for a tool hook that belongs to a turn the user has already interrupted.
 *  Turn boundaries (UserPromptSubmit, SessionStart, Stop) end the window early. */
function isToolHookOfInterruptedTurn(c: CoordinatorInternals, evt: AgentHookEventPayload): boolean {
  const since = c.interruptedAt.get(evt.agentId);
  if (since === undefined) return false;
  if (!HOOK_TOOL_EVENTS.has(evt.event) || evt.at - since >= HOOK_INTERRUPT_SUPPRESS_MS) {
    c.interruptedAt.delete(evt.agentId);
    return false;
  }
  return true;
}

/**
 * Track the hook turn a silent ❯ may end if its Stop never arrives (see
 * SILENT_PROMPT_IDLE_MS in prompts.ts). Only a Claude turn working in the
 * foreground qualifies: not one waiting on the user or holding for background
 * work, and not Codex, whose hooks are not the ones checked here.
 */
function trackHookTurn(c: CoordinatorInternals, evt: AgentHookEventPayload): void {
  const claude = isClaudeCommand(getAgentMeta(evt.agentId)?.command ?? '');
  if (evt.state !== 'working' || evt.background || !claude) {
    endHookTurn(c, evt.agentId);
    return;
  }
  const startsForeground = evt.event === 'UserPromptSubmit' || evt.event === 'PermissionAnswered';
  const startedAt = startsForeground ? undefined : c.hookTurnStartedAt.get(evt.agentId);
  c.hookTurnStartedAt.set(evt.agentId, startedAt ?? evt.at);
}

/** Forget the agent's hook turn and cancel the silence check it may have armed. */
function endHookTurn(c: CoordinatorInternals, agentId: string): void {
  c.hookTurnStartedAt.delete(agentId);
  const task = findTaskByAgentId(c, agentId);
  if (task) c.prompts.cancelSilentPromptCheck(task.id);
}

function handleAgentHookEvent(c: CoordinatorInternals, evt: AgentHookEventPayload): void {
  const task = findTaskByAgentId(c, evt.agentId);
  if (!task) return;
  // A hook fired by a session that already exited must not revive its task.
  if (task.status === 'exited' || task.status === 'error') return;
  if (evt.event === 'UserPromptSubmit') advanceReviewRevision(c, task);
  if (isToolHookOfInterruptedTurn(c, evt)) return;
  c.hookLiveAgentIds.add(evt.agentId);
  trackHookTurn(c, evt);
  if (evt.state === 'done') {
    // Stop/StopFailure/SessionStart cannot be prompt echo, so clear (not
    // consume) the echo-suppression window before the shared idle
    // transition. The idle_prompt notification fires ~60 s after the previous
    // turn and can race a prompt sent just now, so it stays subject to it.
    // stableAgentPrompt=false: Stop fires before the TUI repaints its input
    // prompt, so queued prompts go through the delayed, ❯-checked flush.
    if (evt.event !== 'Notification') {
      task.suppressIdleUntil = undefined;
      task.lastPromptEchoText = undefined;
    }
    // A reported interrupt ends the turn like a PTY one, so its stragglers are dropped too.
    if (evt.event === 'Interrupt') c.interruptedAt.set(evt.agentId, evt.at);
    c.prompts.handlePromptDetected(task, false, 'hook');
    return;
  }
  // 'working' and 'waiting' both mean the agent is mid-turn.
  c.prompts.markPromptStarted(task);
  c.promptReadySeenAt.delete(task.id);
  if (task.status === 'idle') {
    task.status = 'running';
    c.notifications.suppressPendingNotificationForTask(task);
  }
}

/** Starts a fresh tail and decoder for the task's agent; returns the callback to subscribe to its output. */
export function startAgentOutputMonitor(
  c: CoordinatorInternals,
  task: CoordinatedTask,
): (encoded: string) => void {
  c.tailBuffers.set(task.agentId, '');
  c.decoders.set(task.agentId, new TextDecoder());
  const outputCb = c.prompts.createAgentOutputMonitor(task);
  c.subscribers.set(task.agentId, outputCb);
  return outputCb;
}

// --- Per-task teardown helpers ---
// Shared by cleanupLandedTaskResources, removeCoordinatedTask, cleanupTask,
// and deregisterCoordinator so the four paths can't drift apart.

/** Stop receiving PTY output for an agent and drop its subscriber callback. */
export function unsubscribeAgentOutput(c: CoordinatorInternals, agentId: string): void {
  const cb = c.subscribers.get(agentId);
  if (cb) {
    unsubscribeFromAgent(agentId, cb);
    c.subscribers.delete(agentId);
  }
}

/** Drop the per-agent output buffers (tail, bracketed-paste flag, decoder) and hook state. */
export function clearAgentBuffers(c: CoordinatorInternals, agentId: string): void {
  c.tailBuffers.delete(agentId);
  c.bracketedPasteAgentIds.delete(agentId);
  c.decoders.delete(agentId);
  c.hookLiveAgentIds.delete(agentId);
  c.hookTurnStartedAt.delete(agentId);
  c.interruptedAt.delete(agentId);
}

export function clearAgentOutputState(c: CoordinatorInternals, task: CoordinatedTask): void {
  unsubscribeAgentOutput(c, task.agentId);
  clearAgentBuffers(c, task.agentId);
}

/**
 * Subscribes to PTY and hook events for the lifetime of the app. The Coordinator
 * calls this once, from its constructor.
 */
export function listenToAgentEvents(c: CoordinatorInternals): void {
  // Listen for PTY exits to update task status when agents are killed externally
  // (e.g., user closes a child task from the UI).
  onPtyEvent('exit', (agentId, data) => {
    c.hookLiveAgentIds.delete(agentId);
    endHookTurn(c, agentId);
    c.interruptedAt.delete(agentId);
    for (const task of c.tasks.values()) {
      if (task.agentId === agentId) {
        const { exitCode } = (data ?? {}) as { exitCode?: number };
        task.status = 'exited';
        task.exitCode = exitCode ?? null;
        // Resolve any idle waiters so they don't hang
        resolveIdleWaiters(c, task.id, 'exited');
        // Closing and archiving stop the agent on purpose; neither is a result to report.
        if (c.closingTaskIds.has(task.id) || task.archived) break;
        c.signalWaits.deliverExitToSignalWaiter(task);
        c.notifications.maybeQueueReviewNotification(task, 'exited', exitCode ?? null);
        break;
      }
    }
  });

  // Re-subscribe our output callback when the renderer reattaches to, or explicitly
  // replaces, a managed agent. Without this, our outputCb is lost and we can never
  // detect idle for that sub-task.
  onPtyEvent('spawn', (agentId, data) => {
    const outputCb = c.subscribers.get(agentId);
    if (!outputCb) return; // not a coordinated agent, or initial spawn (not yet subscribed)
    const reattached = (data as { reattached?: boolean } | undefined)?.reattached === true;
    if (!reattached) {
      c.hookLiveAgentIds.delete(agentId);
      endHookTurn(c, agentId);
      c.tailBuffers.set(agentId, '');
    }
    for (const task of c.tasks.values()) {
      if (task.agentId === agentId && task.status === 'exited') {
        task.status = 'running';
        task.exitCode = null;
      }
      if (task.agentId === agentId) {
        if (!reattached) {
          // Only the user restoring the collapsed task respawns an archived child's agent;
          // they want it back, so the parent's waits count it again.
          if (task.archived) {
            task.archived = undefined;
            withdrawCloseSuggestion(c, task);
          }
          // A fresh process has an empty input line.
          task.unsubmittedPrompt = false;
          // Its empty prompt says nothing about prompts the old process took.
          task.promptSubmittedAt = undefined;
          task.promptStartedAt = undefined;
          advanceReviewRevision(c, task);
        }
        c.prompts.updateTailFromScrollback(task);
      }
    }
    subscribeToAgent(agentId, outputCb);
  });

  // A bare Esc/Ctrl+C ends the turn without a Stop hook, so hand idle
  // detection back to the ❯-regex path until the next hook event.
  onPtyEvent('interrupt', (agentId) => {
    c.hookLiveAgentIds.delete(agentId);
    endHookTurn(c, agentId);
    c.interruptedAt.set(agentId, Date.now());
  });

  // Hookless native and renderer submissions must also cancel an in-flight
  // report capture. Focus, draft edits and secondary panes do not advance it.
  onPtyEvent('prompt-submitted', (agentId) => {
    const task = findTaskByAgentId(c, agentId);
    if (!task) return;
    // Any Enter, the human's included, submits a body whose own Enter failed.
    task.unsubmittedPrompt = false;
    advanceReviewRevision(c, task);
  });

  // Hook events (Claude Code lifecycle hooks) are the authoritative state
  // channel for agents that emit them; see handleAgentHookEvent.
  onAgentHookEvent((evt) => handleAgentHookEvent(c, evt));
  onAgentPrompt(({ taskId, agentId, prompt }) =>
    c.notifications.reportPrompt(taskId, agentId, prompt),
  );

  // An answered permission starts a new period of foreground work even when
  // neither the tool result nor Stop arrives. Only a later prompt may end it.
  onAgentActivityObservation((observation) => {
    if (
      observation.kind === 'terminal' &&
      observation.event === 'PermissionAnswered' &&
      c.hookLiveAgentIds.has(observation.agentId)
    ) {
      trackHookTurn(c, observation);
    }
  });
}
