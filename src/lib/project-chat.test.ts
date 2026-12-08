import { describe, expect, it } from 'vitest';
import { restoreProjectChatSettings, withProjectChatSetting } from './project-chat';

describe('restoreProjectChatSettings', () => {
  it('keeps only known choices that are on', () => {
    expect(
      restoreProjectChatSettings({
        closed: true,
        keepRunning: false,
        autoSendReports: 'yes',
        confirmTasks: true,
        unknown: true,
      }),
    ).toEqual({ closed: true, confirmTasks: true });
  });

  it('reads nothing from a missing or malformed value', () => {
    for (const value of [undefined, null, 'closed', 1, [], [true], {}, { closed: false }])
      expect(restoreProjectChatSettings(value)).toBeUndefined();
  });
});

describe('withProjectChatSetting', () => {
  it('turns one choice on or off and drops the object once all are off', () => {
    const on = withProjectChatSetting(undefined, 'keepRunning', true);
    expect(on).toEqual({ keepRunning: true });
    const both = withProjectChatSetting(on, 'closed', true);
    expect(both).toEqual({ keepRunning: true, closed: true });
    expect(on).toEqual({ keepRunning: true });
    expect(withProjectChatSetting(both, 'keepRunning', false)).toEqual({ closed: true });
    expect(withProjectChatSetting({ closed: true }, 'closed', false)).toBeUndefined();
  });
});
