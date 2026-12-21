// Schedules Project chat proposes with its schedule_propose tool. One is saved
// like any other schedule, but off, unconfirmed and marked, so it never runs on
// its own: the user turns it on from its card beside the chat, changes it on
// the Schedules tab, or dismisses it.

import { isKanbanAgentTaskId } from '../../electron/shared/project-page-agents';
import {
  parseScheduleProposal,
  SCHEDULE_PROPOSAL_LIMITS,
  SCHEDULE_WHEN_FORMS,
  type ScheduleProposalResult,
} from '../../electron/shared/schedule-proposal';
import {
  nextRunAfter,
  parseSchedulePreset,
  type ProjectSchedule,
  type SchedulePreset,
} from '../lib/schedules';
import { store } from './core';
import { showNotification } from './notification';
import { openProjectChat, projectChatOnScreen } from './project-chat';
import {
  projectSchedules,
  removeSchedule,
  saveProposedSchedule,
  scheduleRunStarting,
} from './schedules';

/** The project's schedules that still wait for the user's decision. */
export function scheduleProposals(projectId: string): ProjectSchedule[] {
  return projectSchedules(projectId).filter((schedule) => schedule.proposed);
}

/** Extra fields throw: a `timezone` dropped in silence would run at another hour. */
function parseWhen(when: object, now: Date): SchedulePreset {
  const preset = parseSchedulePreset(when);
  if (!preset || Object.keys(when).length !== Object.keys(preset).length)
    throw new Error(SCHEDULE_WHEN_FORMS);
  if (!nextRunAfter(preset, now)) throw new Error('That time has passed. Choose a later one.');
  return preset;
}

/**
 * Leaves a proposed schedule for the user. One the project already has, waiting
 * or decided, is returned as it stands, so a repeated call adds nothing.
 */
export function proposeSchedule(
  chatTaskId: string,
  value: unknown,
  now = new Date(),
): ScheduleProposalResult {
  const chat = store.tasks[chatTaskId];
  if (!chat || !isKanbanAgentTaskId(chatTaskId))
    throw new Error('Only Project chat can propose a schedule.');
  const input = parseScheduleProposal(value);
  const { name, prompt, target } = input;
  const preset = parseWhen(input.when, now);
  const { projectId } = chat;
  const same = projectSchedules(projectId).find(
    (schedule) =>
      schedule.name === name &&
      schedule.prompt === prompt &&
      (schedule.target ?? 'task') === target &&
      JSON.stringify(schedule.preset) === JSON.stringify(preset),
  );
  if (same) {
    const decided = same.enabled ? 'on' : 'off';
    return { scheduleId: same.id, status: same.proposed ? 'awaiting_approval' : decided };
  }
  const waiting = scheduleProposals(projectId);
  // A corrected version takes the place of the one it corrects. It is a new
  // schedule, so a confirmation the user has open is not carried over to it. One the
  // user is running right now stays, as it does once that run has started.
  const older = waiting.find(
    (schedule) => schedule.name === name && !scheduleRunStarting(schedule.id),
  );
  if (!older && waiting.length >= SCHEDULE_PROPOSAL_LIMITS.pending)
    throw new Error(
      `${waiting.length} proposed schedules already wait for the user. Wait until they decide before proposing more.`,
    );
  const agentId = store.agents[chat.agentIds[0]]?.def.id ?? '';
  // Removed first, so a project that holds all the schedules it can still takes the correction.
  if (older) removeSchedule(projectId, older.id);
  const schedule = saveProposedSchedule(projectId, { name, preset, prompt, target, agentId }, now);
  if (!projectChatOnScreen(projectId))
    showNotification(`Project chat proposes the schedule “${name}”`, {
      action: { label: 'Open Project chat', run: () => openProjectChat(projectId) },
    });
  return { scheduleId: schedule.id, status: 'awaiting_approval' };
}
