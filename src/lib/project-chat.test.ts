import { describe, expect, it } from 'vitest';
import { restoreProjectChatSettings, withProjectChatSetting } from './project-chat';

describe('restoreProjectChatSettings', () => {
  it('keeps only known choices that differ from their default', () => {
    expect(
      restoreProjectChatSettings({
        closed: true,
        keepRunning: false,
        autoSendReports: 'yes',
        confirmTasks: false,
        unknown: true,
      }),
    ).toEqual({ closed: true, confirmTasks: false });
  });

  it('drops confirming tasks when it is on, its default', () => {
    expect(restoreProjectChatSettings({ confirmTasks: true })).toBeUndefined();
    expect(restoreProjectChatSettings({ closed: true, confirmTasks: true })).toEqual({
      closed: true,
    });
  });

  it('keeps the hidden setting offers across a restart', () => {
    const hidden = {
      autoSendHintHidden: true,
      keepRunningHintHidden: true,
      confirmTasksHintHidden: true,
    };
    expect(restoreProjectChatSettings(JSON.parse(JSON.stringify(hidden)))).toEqual(hidden);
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

  it('stores confirming tasks only once it is turned off', () => {
    const off = withProjectChatSetting(undefined, 'confirmTasks', false);
    expect(off).toEqual({ confirmTasks: false });
    expect(withProjectChatSetting(off, 'confirmTasks', true)).toBeUndefined();
  });
});
