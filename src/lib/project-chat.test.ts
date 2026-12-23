import { describe, expect, it } from 'vitest';
import {
  projectChatSettingOn,
  restoreProjectChatSettings,
  withProjectChatSetting,
} from './project-chat';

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
    ).toEqual({ closed: true, keepRunning: false, confirmTasks: false });
  });

  it('drops confirming tasks when it is on, its default', () => {
    expect(restoreProjectChatSettings({ confirmTasks: true })).toBeUndefined();
    expect(restoreProjectChatSettings({ closed: true, confirmTasks: true })).toEqual({
      closed: true,
    });
  });

  it('drops sending reports and keeping Project chat running when they are on, their default', () => {
    // Saved by a version where both were off by default: the same choice now.
    expect(
      restoreProjectChatSettings({ autoSendReports: true, keepRunning: true }),
    ).toBeUndefined();
  });

  it('keeps the hidden setting offers across a restart', () => {
    const hidden = {
      autoSendHintHidden: true,
      keepRunningHintHidden: true,
      confirmTasksHintHidden: true,
    };
    expect(restoreProjectChatSettings(JSON.parse(JSON.stringify(hidden)))).toEqual(hidden);
  });

  it('keeps answering routine questions only when the user turned it on, off by default', () => {
    expect(projectChatSettingOn(undefined, 'answerTaskQuestions')).toBe(false);
    expect(restoreProjectChatSettings({ answerTaskQuestions: true })).toEqual({
      answerTaskQuestions: true,
    });
    expect(restoreProjectChatSettings({ answerTaskQuestions: false })).toBeUndefined();
  });

  it('leaves Codex’s requests to the user until they turn its automatic review on', () => {
    expect(projectChatSettingOn(undefined, 'codexAutoReview')).toBe(false);
    expect(restoreProjectChatSettings({ codexAutoReview: true })).toEqual({
      codexAutoReview: true,
    });
    expect(restoreProjectChatSettings({ codexAutoReview: 'yes' })).toBeUndefined();
  });

  it('babysits the pull requests of its tasks unless the user turned that off', () => {
    expect(projectChatSettingOn(undefined, 'babysitTasks')).toBe(true);
    expect(restoreProjectChatSettings({ babysitTasks: false })).toEqual({ babysitTasks: false });
    expect(restoreProjectChatSettings({ babysitTasks: true })).toBeUndefined();
  });

  it('reads nothing from a missing or malformed value', () => {
    for (const value of [undefined, null, 'closed', 1, [], [true], {}, { closed: false }])
      expect(restoreProjectChatSettings(value)).toBeUndefined();
  });
});

describe('withProjectChatSetting', () => {
  it('changes one choice and drops the object once all are back at their default', () => {
    const off = withProjectChatSetting(undefined, 'keepRunning', false);
    expect(off).toEqual({ keepRunning: false });
    const both = withProjectChatSetting(off, 'closed', true);
    expect(both).toEqual({ keepRunning: false, closed: true });
    expect(off).toEqual({ keepRunning: false });
    expect(withProjectChatSetting(both, 'keepRunning', true)).toEqual({ closed: true });
    expect(withProjectChatSetting({ closed: true }, 'closed', false)).toBeUndefined();
  });

  it('stores confirming tasks only once it is turned off', () => {
    const off = withProjectChatSetting(undefined, 'confirmTasks', false);
    expect(off).toEqual({ confirmTasks: false });
    expect(withProjectChatSetting(off, 'confirmTasks', true)).toBeUndefined();
  });
});

describe('projectChatSettingOn', () => {
  it('reads reports, keeping running and confirming as on, the rest as off, until changed', () => {
    expect(projectChatSettingOn(undefined, 'autoSendReports')).toBe(true);
    expect(projectChatSettingOn({}, 'keepRunning')).toBe(true);
    expect(projectChatSettingOn({}, 'confirmTasks')).toBe(true);
    expect(projectChatSettingOn({}, 'closed')).toBe(false);
    expect(projectChatSettingOn({ keepRunning: false }, 'keepRunning')).toBe(false);
    expect(projectChatSettingOn({ closed: true }, 'closed')).toBe(true);
  });
});
