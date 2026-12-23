/**
 * Project chat proposes a schedule through the `schedule_propose` MCP tool. The
 * app saves it switched off, and only the user turns it on. Shared by the MCP
 * server, the remote route and the renderer.
 */

import { line, prompt } from './task-suggestion.js';

export const SCHEDULE_PROPOSAL_LIMITS = {
  /** Name and prompt of any schedule: the editor takes its limits from here. */
  nameLength: 100,
  promptLength: 20_000,
  /** Proposals of one project waiting for the user; more would bury the prompt box. */
  pending: 5,
  /** A full-length prompt as JSON, with room for escaping. */
  payloadBytes: 128 * 1024,
} as const;

/** The times a schedule can have, in words an agent can act on after a refusal. */
export const SCHEDULE_WHEN_FORMS =
  'when is one of {"kind":"daily","time":"HH:MM"}, {"kind":"weekdays","time":"HH:MM"}, {"kind":"weekly","day":0-6 from Sunday,"time":"HH:MM"}, {"kind":"every-hours","hours":1-168} or {"kind":"once","at":"YYYY-MM-DDTHH:MM"}, in the user’s local time.';

export interface ScheduleProposalInput {
  name: string;
  prompt: string;
  /** The renderer owns the schedule format and checks it there. */
  when: object;
  /** What each run does: start a task, or send the prompt to Project chat. */
  target: 'task' | 'project-chat';
}

export interface ScheduleProposalResult {
  scheduleId: string;
  /** Waiting for the user, or what they already decided about the same schedule. */
  status: 'awaiting_approval' | 'on' | 'off';
}

const FIELDS = ['name', 'when', 'prompt', 'target'];

/**
 * Unknown fields throw, so an agent that asks for skipped permissions or a check
 * command learns that a proposal has neither, instead of believing it was set.
 */
export function parseScheduleProposal(value: unknown): ScheduleProposalInput {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('schedule_propose takes an object {name, when, prompt}.');
  const record = value as Record<string, unknown>;
  const unknown = Object.keys(record).filter((key) => !FIELDS.includes(key));
  if (unknown.length > 0)
    throw new Error(
      `schedule_propose takes only ${FIELDS.join(', ')}. Unknown fields: ${unknown.join(', ')}.`,
    );
  const { when, target = 'task' } = record;
  if (!when || typeof when !== 'object') throw new Error(SCHEDULE_WHEN_FORMS);
  if (target !== 'task' && target !== 'project-chat')
    throw new Error('target must be "task" or "project-chat".');
  const text = prompt(record.prompt);
  if (text.length > SCHEDULE_PROPOSAL_LIMITS.promptLength)
    throw new Error(`prompt must be at most ${SCHEDULE_PROPOSAL_LIMITS.promptLength} characters.`);
  return {
    name: line(record.name, 'name', SCHEDULE_PROPOSAL_LIMITS.nameLength),
    when,
    prompt: text,
    target,
  };
}
