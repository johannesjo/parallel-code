// Fresh Project chat: ends Project chat's session and starts a new one whose
// first prompt is a brief built from app state, for when its conversation has
// grown long or gone astray. The old conversation stays in the session history.

import { batch } from 'solid-js';
import { produce } from 'solid-js/store';
import { coordinatorFollows, kanbanAgentTaskId } from '../../electron/shared/project-page-agents';
import type { TaskSuggestion } from '../../electron/shared/task-suggestion';
import { UNSENT_TERMINAL_INPUT } from '../lib/plan-handoff';
import {
  cleanHandoverNote,
  freshProjectChatBrief,
  type BriefProposal,
} from '../lib/project-chat-fresh';
import { mergeReports } from '../lib/project-chat-outbox';
import { isAgentChat } from './agent-chat';
import { restartAgent } from './agents';
import { setStore, store } from './core';
import { createdTaskDetails } from './created-tasks';
import { saveState } from './persistence';
import { dismissStagedReports, stagedTaskReports } from './project-chat-reports';
import { projectChatDelivering, takeOutboxReports, taskReportsOptions } from './project-chat-send';
import { scheduleProposals } from './schedule-proposals';
import { taskProposals } from './task-proposals';
import { queuedTasks } from './task-queue';

/**
 * Why Project chat cannot start fresh now, or null. The brief goes out as the
 * new session's first prompt, which the prompt box sends only while it is
 * empty, so anything waiting there refuses the start, as for a plan handoff.
 */
export function freshProjectChatBlocker(projectId: string): string | null {
  const task = store.tasks[kanbanAgentTaskId(projectId)];
  const agentId = task?.agentIds[0];
  if (!task || !agentId || !store.agents[agentId]) return 'Project chat has not started yet.';
  if (isAgentChat(task, agentId)) return 'Only available for agents running in a terminal.';
  if (task.initialPrompt?.trim())
    return 'A prompt is still waiting to be sent. Wait until it has gone out.';
  if (task.terminalInputPending) return UNSENT_TERMINAL_INPUT;
  if (task.promptDraft?.trim() || task.prefillPrompt?.trim())
    return 'Send or clear the text in the prompt box first; it would block the brief.';
  if (projectChatDelivering(projectId))
    return 'A message is being sent to Project chat. Try again in a moment.';
  return null;
}

function briefProposal({ title, card, projectId }: TaskSuggestion): BriefProposal {
  const project = store.projects.find((p) => p.id === projectId)?.name;
  return { title, ...(card !== undefined && { card }), ...(project && { project }) };
}

/**
 * Restarts Project chat without its conversation; the brief is the new
 * session's first prompt. Reports it had not seen go into the brief instead
 * of waiting, as does the old session's handover note when it wrote one.
 * Returns why nothing happened, or null once it is restarting.
 */
export function startFreshProjectChat(projectId: string, handoverNote?: string): string | null {
  const blocked = freshProjectChatBlocker(projectId);
  if (blocked) return blocked;
  const taskId = kanbanAgentTaskId(projectId);
  const agentId = store.tasks[taskId].agentIds[0];
  const followed = Object.values(store.tasks).flatMap((task) =>
    task && task.projectId === projectId && !task.closingStatus && coordinatorFollows(taskId, task)
      ? [task.id]
      : [],
  );
  batch(() => {
    const reports = mergeReports(
      takeOutboxReports(projectId),
      stagedTaskReports(projectId)?.reports ?? [],
    );
    dismissStagedReports(projectId);
    const brief = freshProjectChatBrief({
      tasks: createdTaskDetails(taskId, followed).map((detail) => ({
        ...detail,
        handedOver: store.tasks[detail.taskId]?.createdByTaskId !== taskId,
      })),
      // So the new session does not ask for them again in other words.
      proposals: taskProposals(taskId).map(briefProposal),
      queued: queuedTasks(taskId).map(briefProposal),
      schedules: scheduleProposals(projectId),
      reports,
      reportsOptions: taskReportsOptions(projectId),
      handoverNote: handoverNote && cleanHandoverNote(handoverNote),
    });
    // One update: the prompt box's auto-send must first see the brief on the
    // new launch, never on the session that is about to be stopped.
    setStore(
      produce((s) => {
        const t = s.tasks[taskId];
        if (!t) return;
        t.initialPrompt = brief;
        // The new launch has not had its first prompt, which carries the memory.
        const prompted = t.promptedAgentIds?.filter((id) => id !== agentId);
        t.promptedAgentIds = prompted?.length ? prompted : undefined;
        // Otherwise a later resume reopens the old chat's Codex thread.
        t.codexChatHandoff = undefined;
      }),
    );
    restartAgent(agentId, false);
  });
  void saveState();
  return null;
}
