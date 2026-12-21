import { createSignal } from 'solid-js';
import type { AgentChatState, ChatItem } from '../../../electron/shared/agent-chat-types';
import { chatWorkingSince, leadChatState } from '../../store/agent-chat';
import { store } from '../../store/core';
import { getAgentHookStatus } from '../../store/agentHookStatus';
import { isCheckSuiteBusy } from '../../store/check-suite-state';
import { computeAttentionEntries, jumpToWaitingTask } from '../../store/sidebar-attention';
import { getReadyLabel, getTaskAttentionState, isAgentHookWorking } from '../../store/taskStatus';
import type { Task } from '../../store/types';
import { isUserVerifyRunning } from '../../store/verification';
import { plainMarkdownLine } from '../../lib/plain-markdown';
import { isQueuedRun } from '../../lib/verification-run';

/** How a linked task is doing, from the card's point of view. */
export type CardTaskState = 'needs_input' | 'error' | 'review' | 'active' | 'ready' | 'idle';

const [now, setNow] = createSignal(Date.now());
/** The minute clock's reading; ticks only while `useBoardClock` has users. */
export const boardNow = now;
let clockUsers = 0;
let clock: ReturnType<typeof setInterval> | undefined;

/** A minute clock for "working 3m" labels, running only while a board is open. */
export function useBoardClock(): () => void {
  clockUsers++;
  if (!clock) clock = setInterval(() => setNow(Date.now()), 30_000);
  return () => {
    clockUsers--;
    if (clockUsers === 0 && clock) {
      clearInterval(clock);
      clock = undefined;
    }
  };
}

export function cardTaskState(task: Task): CardTaskState {
  const state = getTaskAttentionState(task.id);
  if (state === 'needs_input' || state === 'error' || state === 'review' || state === 'active') {
    return state;
  }
  if (task.signalDoneReceived || task.landingState === 'landed_pending_review') return 'review';
  return state === 'ready' ? 'ready' : 'idle';
}

/** A check started from Finish, as a card names it. */
export interface FinishCheck {
  label: string;
  /** Waits for a free slot: in flight like a running one, but nothing works yet. */
  queued: boolean;
}

/**
 * What a check started from Finish is doing, or undefined when none runs. The
 * verify command's background run after each turn doesn't count: it would
 * hold every finished task back from Needs you until its tests end.
 */
export function finishCheck(task: Task): FinishCheck | undefined {
  if (task.reviewStatus?.state === 'running') return { label: 'Reviewing', queued: false };
  const suite = task.evidence && isCheckSuiteBusy(task.evidence) ? task.evidence : undefined;
  const verifying = isUserVerifyRunning(task.id);
  // Suite checks run one at a time, so a queued one means none of them is running.
  const suiteQueued = suite?.checks.some(isQueuedRun);
  if (suite && !suiteQueued) return { label: 'Running checks', queued: false };
  // A verify run started by hand can hold a slot while the suite waits for one.
  if (verifying && !isQueuedRun(task.verificationRun))
    return { label: 'Running verify', queued: false };
  if (suite) return { label: 'Checks queued', queued: true };
  return verifying ? { label: 'Verify queued', queued: true } : undefined;
}

export function stateLabel(task: Task, state: CardTaskState): string {
  switch (state) {
    case 'needs_input':
      return 'Needs input';
    case 'error':
      return 'Failed';
    case 'review':
      return 'Ready for review';
    case 'active':
      return 'Working';
    case 'ready':
      return getReadyLabel(task.id);
    default:
      return 'Idle';
  }
}

/** The first line of `text` with any text, trimmed; '' when there is none. */
export function firstLine(text: string | undefined): string {
  return (
    (text ?? '')
      .split('\n')
      .find((line) => line.trim())
      ?.trim() ?? ''
  );
}

/** One line about what the task's agent is doing or last said. */
export function activityLine(task: Task): { text: string; since?: number } {
  const hookAgentId = task.agentIds.find((id) => getAgentHookStatus(id) !== null);
  const hook = hookAgentId === undefined ? null : getAgentHookStatus(hookAgentId);
  // A stalled turn's last tool is not running, whatever the hook still claims.
  if (hookAgentId !== undefined && hook?.toolName && isAgentHookWorking(hookAgentId)) {
    return {
      text: [hook.toolName, firstLine(hook.detail)].filter(Boolean).join(' · '),
      since: hook.since,
    };
  }
  // A chat lead sends no hook reports, so a hook above is another agent's.
  const chat = leadChatState(task);
  if (chat) return chatActivityLine(task, chat);
  // A preview shows no Markdown, so its markup would read as stray symbols.
  const said = plainMarkdownLine(firstLine(hook?.lastAssistantMessage));
  if (said) return { text: said, since: hook?.since };
  // Nothing reported yet: name the agent rather than echo the prompt, which
  // starts with the card's own title.
  return { text: agentName(task), since: hook?.since };
}

/** `activityLine` from the chat's own record, since a chat sends no hook reports. */
function chatActivityLine(task: Task, chat: AgentChatState): { text: string; since?: number } {
  const since = chatWorkingSince(chat);
  const running = since === undefined ? undefined : chat.items.findLast(isRunning);
  const doing = firstLine(running?.activity?.label);
  if (doing) return { text: doing, since };
  const reply = chat.items.findLast((item) => item.kind === 'assistant' && item.text.trim());
  return { text: plainMarkdownLine(firstLine(reply?.text)) || agentName(task), since };
}

const isRunning = (item: ChatItem): boolean => item.activity?.status === 'running';

/** The name of the task's agent, or '' before one is known. */
export function agentName(task: Task): string {
  return task.agentIds.map((id) => store.agents[id]?.def?.name).find(Boolean) ?? '';
}

/** The pane of the task's agent that is asking a question, if any. */
export function askingPanel(taskId: string): string | null {
  const question = computeAttentionEntries().find(
    (entry) => entry.taskId === taskId && entry.kind === 'question',
  );
  return question?.panel ?? null;
}

/** Opens the task on the panel that is asking, if one is. */
export function openTask(task: Task, panel = askingPanel(task.id)): void {
  jumpToWaitingTask(task.id, panel);
}
