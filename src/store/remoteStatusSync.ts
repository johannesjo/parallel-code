// Pushes the desktop's per-task attention state (working, needs input, ready,
// error, …) to the main process so the mobile overview can show a richer
// status, prioritizing unanswered questions. The renderer owns this
// computation because it depends on reactive terminal/git/steps state; main
// simply caches the latest snapshot and re-broadcasts it to connected phones.
//
// See electron/ipc/register-remote.ts (Remote_UpdateTaskStatus handler) for the
// main-side cache, and electron/remote/agent-list.ts buildAgentList for how the
// cached attention is attached to each RemoteAgent.

import { projectChatDecision } from './project-chat-decision';
import { projectChatWaitForPhones } from './project-chat-send';
import { createEffect, createRoot, onCleanup, untrack } from 'solid-js';
import { store } from './store';
import {
  getTaskAttentionState,
  getTaskOpenQuestion,
  getAgentOutputTail,
  taskPrBoardStatus,
  stripAnsi,
} from './taskStatus';
import { leadChatState, taskUsesAgentChat } from './agent-chat';
import { remoteThreads } from './remote-threads';
import { isAgentSuspended } from './agent-suspend';
import { getPrChecks } from './pr-checks-state';
import { hasOpenTaskPr } from './pr-babysit';
import { taskLeadPr, taskLinkedPrUrl } from './task-prs';
import { fireAndForget } from '../lib/ipc';
import { plainMarkdownText } from '../lib/plain-markdown';
import { kanbanAgentTaskId } from '../../electron/shared/project-page-agents';
import { boardLaneOf } from '../components/task-board-lanes';
import { IPC } from '../../electron/ipc/channels';
import type {
  RemoteAttentionState,
  RemoteAgent,
  RemoteCiStatus,
  RemoteTaskPr,
} from '../../electron/remote/protocol';
import type { AgentChatState } from '../../electron/shared/agent-chat-types';
import type { Task } from './types';

/** Pick recent content rather than terminal UI chrome for the phone's task cards. */
export function remoteOutputPreview(rawTail: string): string {
  // Preserve row boundaries before stripping cursor movement. DEC line-drawing
  // characters otherwise appear as literal q's when their charset escapes vanish.
  /* eslint-disable no-control-regex */
  const text = stripAnsi(
    rawTail
      .replace(/\x1b\(0[\s\S]*?\x1b\(B/g, '\n')
      .replace(/\x1b\[(?:\d+;)?\d*[Hf]|\x1b\[\d*[ABEF]/g, '\n'),
  )
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .replace(
      /You\s+have\s+\d+\s+usage\s+limit\s+resets?\s+available\.\s*Run\s+\/usage\s+to\s+use\s+one\./g,
      '',
    );
  /* eslint-enable no-control-regex */
  const lines = text.split(/\r\n?|\n/).map((line) => line.trim());
  const content = lines.filter(
    (line) =>
      line &&
      !/^(?:q\s*)+$/.test(line) &&
      !/^[›❯─━═│┌┐└┘├┤┬┴┼╭╮╰╯\s]+$/.test(line) &&
      !/^[│┃║]?\s*[›❯>]?\s*Ask\s+Codex\s+to\s+do\s+anything(?:…|\.{3})?\s*[│┃║]?$/i.test(line) &&
      !/^gpt-\S+[ \t]+[^\r\n]*[·•][ \t]+(?:\/|~\/)[^\r\n]*$/.test(line),
  );
  return (content.at(-1) ?? '').slice(0, 300);
}

/** How long after its last message a Project chat stays listed on the phone. */
const PROJECT_CHAT_PHONE_RECENT_MS = 24 * 60 * 60 * 1000;

/** Whether a message went to this Project chat within the last day, typed or sent by the app. */
function projectChatUsedRecently(chat: Task, now = Date.now()): boolean {
  const sentAt = chat.promptHistory?.at(-1)?.sentAt ?? 0;
  return now - sentAt < PROJECT_CHAT_PHONE_RECENT_MS;
}

// The line that opens or closes a code block.
const CODE_FENCE = /^\s*(?:`{3,}[^`]*|~{3,}.*)$/;

/** The last line the agent wrote in a chat, as the phone's task card preview: plain text,
 *  since a card shows no Markdown. */
export function remoteChatPreview(state: AgentChatState | undefined): string {
  const reply = state?.items.findLast((item) => item.kind === 'assistant' && item.text.trim());
  const last = reply?.text
    .split('\n')
    .findLast((line) => !CODE_FENCE.test(line) && plainMarkdownText(line));
  return plainMarkdownText(last ?? '').slice(0, 300);
}

/** The preview on a task's card: the last line of its chat, or of its agent's terminal. */
function agentPreview(task: Task, agentId: string | undefined): string {
  // Untracked like the terminal tail: a streaming reply changes every frame.
  if (taskUsesAgentChat(task)) return untrack(() => remoteChatPreview(leadChatState(task)));
  return agentId ? remoteOutputPreview(getAgentOutputTail(agentId)) : '';
}

/** A merged PR no longer gates anything, and 'none' means GitHub reported no checks.
 *  The phone reads success as "Ready to merge", so green CI that GitHub would not
 *  merge yet is left out; the PR row names what holds it back. */
function remoteCiStatus(task: Task): RemoteCiStatus | undefined {
  const lead = taskLeadPr(task);
  const checks = lead && getPrChecks(lead.watchId);
  if (!checks || checks.merged || checks.overall === 'none') return undefined;
  if (checks.overall === 'success' && taskPrBoardStatus(task.id, lead.watchId)?.kind !== 'ready')
    return undefined;
  return checks.overall;
}

/** The board card's PR row: the PR, the checks' status line, and whether babysitting is on. */
function remotePr(task: Task): RemoteTaskPr | undefined {
  const url = taskLinkedPrUrl(task);
  if (!url) return undefined;
  const lead = taskLeadPr(task);
  const status = lead && taskPrBoardStatus(task.id, lead.watchId);
  return {
    url,
    ...(status && { label: status.label, kind: status.kind }),
    // Babysit outlives a closed PR while the task's other PRs are not all known.
    ...(task.prBabysit && hasOpenTaskPr(task.id) && { babysit: true }),
  };
}

export function startRemoteStatusSync(): () => void {
  // Serialized snapshot of the last push, so we only send on actual change.
  let lastSerialized = '';

  // createRoot gives the effect an explicit owner whose disposer we return, so
  // the sync actually stops when the caller invokes it. Called from an async
  // onMount past the first await, the ambient owner is already gone, so relying
  // on onCleanup/owner-disposal alone would leave the effect running forever.
  return createRoot((dispose) => {
    const sync = () => {
      // Only sync while the remote (Connect phone) server is running — otherwise
      // no phone is listening and the push is wasted. Reading `enabled` here also
      // makes the effect re-run (and resume syncing) when the server starts.
      if (!store.remoteAccess.enabled) {
        lastSerialized = '';
        return;
      }

      const statuses: Record<string, RemoteAttentionState> = {};
      const contexts: Record<
        string,
        Pick<
          RemoteAgent,
          | 'projectName'
          | 'projectColor'
          | 'projectIcon'
          | 'agentName'
          | 'lastLine'
          | 'taskName'
          | 'collapsed'
          | 'suspended'
          | 'ci'
          | 'lane'
          | 'pr'
          | 'waiting'
          | 'waitReason'
          | 'threads'
        >
      > = {};
      for (const taskId of [...store.taskOrder, ...store.collapsedTaskOrder]) {
        // Like the desktop attention tray, surface unanswered questions even
        // when a review flag or another agent's failure masks the task status.
        statuses[taskId] = getTaskOpenQuestion(taskId)
          ? 'needs_input'
          : getTaskAttentionState(taskId);
        const task = store.tasks[taskId];
        if (!task) continue;
        const agentId =
          task.agentIds.find((id) => store.agents[id]?.status === 'running') ?? task.agentIds[0];
        const agent = store.agents[agentId];
        const project = store.projects.find((project) => project.id === task.projectId);
        contexts[taskId] = {
          taskName: task.name,
          collapsed: Boolean(task.collapsed),
          suspended: isAgentSuspended(agent),
          ci: remoteCiStatus(task),
          lane: boardLaneOf(task),
          projectName: project?.name ?? '',
          projectColor: project?.color ?? '',
          projectIcon: project?.icon ?? '',
          pr: remotePr(task),
          agentName: agent?.def.name ?? task.savedAgentDef?.name ?? '',
          lastLine: agentPreview(task, agentId),
        };
      }

      // Each project's Project chat, which phones pin above the tasks. It is not
      // on the board, so it has no lane. Listed only while it is in use: it
      // keeps running in every project it was ever opened in, which would pin
      // one per project.
      for (const project of store.projects) {
        if (project.kind === 'document') continue;
        const chatId = kanbanAgentTaskId(project.id);
        const chat = store.tasks[chatId];
        if (!chat) continue;
        const agentId = chat.agentIds[0];
        const agent = agentId ? store.agents[agentId] : undefined;
        const wait = projectChatWaitForPhones(project.id);
        const status = getTaskOpenQuestion(chatId) ? 'needs_input' : getTaskAttentionState(chatId);
        const decision = projectChatDecision(chatId);
        if (!wait.waiting && status !== 'needs_input' && !projectChatUsedRecently(chat)) continue;
        statuses[chatId] = status;
        contexts[chatId] = {
          taskName: 'Project chat',
          projectName: project.name,
          projectColor: project.color ?? '',
          projectIcon: project.icon ?? '',
          agentName: agent?.def.name ?? '',
          suspended: isAgentSuspended(agent),
          // The decision Project chat flagged says what it waits on better than its last words.
          lastLine: decision ? plainMarkdownText(decision.question) : agentPreview(chat, agentId),
          ...wait,
          // Untracked: what a working task says changes every frame, and the timer reads it.
          threads: untrack(() => remoteThreads(project.id)),
        };
      }

      const serialized = JSON.stringify({ statuses, contexts });
      if (serialized === lastSerialized) return;
      lastSerialized = serialized;
      fireAndForget(IPC.Remote_UpdateTaskStatus, { statuses, contexts });
    };
    createEffect(sync);
    // Output tails are non-reactive; keep previews current even during a long turn.
    const timer = setInterval(sync, 2000);
    onCleanup(() => clearInterval(timer));

    return dispose;
  });
}
