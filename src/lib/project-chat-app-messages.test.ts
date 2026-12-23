import { describe, expect, it } from 'vitest';
import { appMessageLabel, isUsersMessage } from './project-chat-app-messages';
import { freshProjectChatBrief, HANDOVER_PROMPT } from './project-chat-fresh';
import { outboxItemText, taskReportsText } from './project-chat-outbox';
import { projectSetupText } from './project-setup';

describe('appMessageLabel', () => {
  it('counts the reports in a batch', () => {
    const text = taskReportsText([
      { key: 'task:a', taskId: 'a', name: 'A', lane: 'In progress', event: 'turn-done', at: 'x' },
    ]);
    expect(appMessageLabel(text)).toBe('1 task report');
  });

  it('names a scheduled prompt', () => {
    const text = outboxItemText({
      id: 'o',
      kind: 'schedule',
      scheduleId: 'sched_00000001',
      name: 'Morning triage',
      text: 'Triage.',
      createdAt: '2026-12-09T00:00:00.000Z',
    });
    expect(appMessageLabel(text)).toBe('Scheduled: Morning triage');
  });

  it("knows a fresh session's brief", () => {
    const brief = freshProjectChatBrief({
      tasks: [],
      proposals: [],
      queued: [],
      schedules: [],
      reports: [],
    });
    expect(appMessageLabel(brief)).toBe('Fresh session brief');
  });

  it('knows the request for a handover note', () => {
    expect(appMessageLabel(HANDOVER_PROMPT)).toBe('Handover note request');
  });

  it("leaves the user's own words alone, even when they start the same way", () => {
    for (const text of [
      'Task reports look noisy, can we fix that?',
      'Task reports from the app keep repeating',
      'Scheduled prompt Morning triage keeps failing, why?',
      'Scheduled prompt “Morning triage” failed',
      'The user started this Project chat session fresh and lost context',
      'Set up this project: add ESLint and a test runner',
      'Please look at the reports',
    ])
      expect(appMessageLabel(text)).toBeUndefined();
  });
});

describe('isUsersMessage', () => {
  const report = { key: 'task:a', taskId: 'a', name: 'A', lane: 'In progress', at: 'x' };

  it('is true for what the user wrote, also when it only starts like an app message', () => {
    for (const text of ['Add a dark mode', 'Task reports look noisy, can we fix that?'])
      expect(isUsersMessage(text)).toBe(true);
  });

  // What asks for confirmation must not take a missing message for the user's request.
  it('is false for every message the app sends, and without a message', () => {
    for (const text of [
      '',
      ' \n',
      taskReportsText([{ ...report, event: 'turn-done' }]),
      outboxItemText({
        id: 'o',
        kind: 'schedule',
        scheduleId: 'sched_00000001',
        name: 'Morning triage',
        text: 'Add a dark mode',
        createdAt: '2026-12-09T00:00:00.000Z',
      }),
      projectSetupText([]),
      freshProjectChatBrief({ tasks: [], proposals: [], queued: [], schedules: [], reports: [] }),
      HANDOVER_PROMPT,
    ])
      expect(isUsersMessage(text)).toBe(false);
  });
});
