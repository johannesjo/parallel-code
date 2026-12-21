import { describe, expect, it } from 'vitest';
import { appMessageLabel } from './project-chat-app-messages';
import { freshProjectChatBrief } from './project-chat-fresh';
import { outboxItemText, taskReportsText } from './project-chat-outbox';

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
    const brief = freshProjectChatBrief({ tasks: [], proposals: [], schedules: [], reports: [] });
    expect(appMessageLabel(brief)).toBe('Fresh session brief');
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
