import { describe, expect, it } from 'vitest';
import {
  appendSpNote,
  buildPromptFromSpTask,
  buildSpDoneNote,
  decideSpFocusAction,
  parseParallelCodeUrl,
  resolveSpNotesSync,
  resolveSpTitleSync,
  shouldLeaveSpToday,
  shouldPlanSpForToday,
  spTodayStr,
  SP_MAX_NOTES_LENGTH,
  SP_MAX_TITLE_LENGTH,
  toLocalDayStr,
  toSpGroupTitle,
  toSpNotes,
  toSpTitle,
  type SpTaskSummary,
} from './super-productivity.js';

function spTask(id: string, extra: Partial<SpTaskSummary> = {}): SpTaskSummary {
  return { id, title: `Task ${id}`, isDone: false, projectId: 'p1', parentId: null, ...extra };
}

describe('decideSpFocusAction', () => {
  const linked = new Set(['own', 'other-pc']);

  it('tracks when nothing is being tracked', () => {
    expect(
      decideSpFocusAction({
        tracking: { current: null, isBreak: false, otherDevice: null },
        ownSpTaskId: 'own',
        ownSpTaskIsDone: false,
        linkedSpTaskIds: linked,
      }),
    ).toEqual({ kind: 'track' });
  });

  it('tracks a not-yet-linked task (it will be created) when nothing is tracked', () => {
    expect(
      decideSpFocusAction({
        tracking: { current: null, isBreak: false, otherDevice: null },
        ownSpTaskId: null,
        ownSpTaskIsDone: false,
        linkedSpTaskIds: linked,
      }),
    ).toEqual({ kind: 'track' });
  });

  it('switches away from another Parallel Code task', () => {
    expect(
      decideSpFocusAction({
        tracking: { current: spTask('other-pc'), isBreak: false, otherDevice: null },
        ownSpTaskId: 'own',
        ownSpTaskIsDone: false,
        linkedSpTaskIds: linked,
      }),
    ).toEqual({ kind: 'track' });
  });

  it('treats a subtask of a linked task as Parallel Code work', () => {
    expect(
      decideSpFocusAction({
        tracking: {
          current: spTask('sub', { parentId: 'other-pc' }),
          isBreak: false,
          otherDevice: null,
        },
        ownSpTaskId: 'own',
        ownSpTaskIsDone: false,
        linkedSpTaskIds: linked,
      }),
    ).toEqual({ kind: 'track' });
  });

  it('does nothing when the task, or one of its subtasks, is already tracked', () => {
    for (const current of [spTask('own'), spTask('sub', { parentId: 'own' })]) {
      expect(
        decideSpFocusAction({
          tracking: { current, isBreak: false, otherDevice: null },
          ownSpTaskId: 'own',
          ownSpTaskIsDone: false,
          linkedSpTaskIds: linked,
        }),
      ).toEqual({ kind: 'none' });
    }
  });

  it('never takes over a task that is not Parallel Code work', () => {
    expect(
      decideSpFocusAction({
        tracking: {
          current: spTask('email', { title: 'Answer email' }),
          isBreak: false,
          otherDevice: null,
        },
        ownSpTaskId: 'own',
        ownSpTaskIsDone: false,
        linkedSpTaskIds: linked,
      }),
    ).toEqual({ kind: 'banner', reason: 'other_task', trackingTitle: 'Answer email' });
  });

  it('asks instead of starting during a break', () => {
    expect(
      decideSpFocusAction({
        tracking: { current: null, isBreak: true, otherDevice: null },
        ownSpTaskId: 'own',
        ownSpTaskIsDone: false,
        linkedSpTaskIds: linked,
      }),
    ).toEqual({ kind: 'banner', reason: 'break' });
  });

  it('asks instead of taking over tracking on another device', () => {
    expect(
      decideSpFocusAction({
        tracking: { current: null, isBreak: false, otherDevice: 'Android' },
        ownSpTaskId: 'own',
        ownSpTaskIsDone: false,
        linkedSpTaskIds: linked,
      }),
    ).toEqual({ kind: 'banner', reason: 'other_device', trackingTitle: 'Android' });
  });

  it('leaves its own task alone even while another device tracks', () => {
    expect(
      decideSpFocusAction({
        tracking: { current: spTask('own'), isBreak: false, otherDevice: 'Android' },
        ownSpTaskId: 'own',
        ownSpTaskIsDone: false,
        linkedSpTaskIds: linked,
      }),
    ).toEqual({ kind: 'none' });
  });

  it('reports a break before another device', () => {
    expect(
      decideSpFocusAction({
        tracking: { current: null, isBreak: true, otherDevice: 'Android' },
        ownSpTaskId: 'own',
        ownSpTaskIsDone: false,
        linkedSpTaskIds: linked,
      }),
    ).toEqual({ kind: 'banner', reason: 'break' });
  });

  it('asks instead of starting a duplicate when the linked task is gone', () => {
    expect(
      decideSpFocusAction({
        tracking: { current: null, isBreak: false, otherDevice: null },
        ownSpTaskId: null,
        ownSpTaskIsDone: false,
        ownSpTaskMissing: true,
        linkedSpTaskIds: linked,
      }),
    ).toEqual({ kind: 'banner', reason: 'missing' });
  });

  it('asks instead of reopening a task completed in Super Productivity', () => {
    expect(
      decideSpFocusAction({
        tracking: { current: null, isBreak: false, otherDevice: null },
        ownSpTaskId: 'own',
        ownSpTaskIsDone: true,
        linkedSpTaskIds: linked,
      }),
    ).toEqual({ kind: 'banner', reason: 'done' });
  });
});

describe('resolveSpTitleSync', () => {
  it('does nothing when nothing changed', () => {
    expect(resolveSpTitleSync('a', 'a', 'a')).toEqual({ kind: 'none' });
  });
  it('pulls a rename made in Super Productivity', () => {
    expect(resolveSpTitleSync('a', 'a', 'b')).toEqual({ kind: 'pull', title: 'b' });
  });
  it('pushes a rename made in Parallel Code', () => {
    expect(resolveSpTitleSync('a', 'b', 'a')).toEqual({ kind: 'push', title: 'b' });
  });
  it('lets Parallel Code win when both changed', () => {
    expect(resolveSpTitleSync('a', 'b', 'c')).toEqual({ kind: 'push', title: 'b' });
  });
  it('only moves the base when both made the same rename', () => {
    expect(resolveSpTitleSync('a', 'b', 'b')).toEqual({ kind: 'rebase', title: 'b' });
  });
});

describe('toSpNotes', () => {
  it('leaves notes within limits untouched', () => {
    expect(toSpNotes('')).toBe('');
    expect(toSpNotes('line 1\nline 2\n\n# Header')).toBe('line 1\nline 2\n\n# Header');
  });

  it('caps notes longer than SP_MAX_NOTES_LENGTH', () => {
    const long = 'a'.repeat(SP_MAX_NOTES_LENGTH + 50);
    const cut = toSpNotes(long);
    expect(cut.length).toBe(SP_MAX_NOTES_LENGTH - 1);
  });

  it('does not split surrogate pairs at the cut boundary', () => {
    const prefix = 'a'.repeat(SP_MAX_NOTES_LENGTH - 2);
    const withEmoji = `${prefix}🔥xx`;
    const cut = toSpNotes(withEmoji);
    expect(cut).toBe(prefix);
  });
});

describe('resolveSpNotesSync', () => {
  it('does nothing when local, remote and base agree', () => {
    expect(resolveSpNotesSync('notes', 'notes', 'notes')).toEqual({ kind: 'none' });
  });

  it('pulls changes made in Super Productivity', () => {
    expect(resolveSpNotesSync('a', 'a', 'b')).toEqual({ kind: 'pull', notes: 'b' });
  });

  it('pushes changes made in Parallel Code', () => {
    expect(resolveSpNotesSync('a', 'b', 'a')).toEqual({ kind: 'push', notes: 'b' });
  });

  it('lets Parallel Code win when both changed', () => {
    expect(resolveSpNotesSync('a', 'b', 'c')).toEqual({ kind: 'push', notes: 'b' });
  });

  it('rebases when both made identical edits', () => {
    expect(resolveSpNotesSync('a', 'b', 'b')).toEqual({ kind: 'rebase', notes: 'b' });
  });

  it('pulls remote notes when base is undefined and local is empty', () => {
    expect(resolveSpNotesSync(undefined, '', 'remote notes')).toEqual({
      kind: 'pull',
      notes: 'remote notes',
    });
  });

  it('pushes local notes when base is undefined and local has content', () => {
    expect(resolveSpNotesSync(undefined, 'local notes', '')).toEqual({
      kind: 'push',
      notes: 'local notes',
    });
    expect(resolveSpNotesSync(undefined, 'local notes', 'remote notes')).toEqual({
      kind: 'push',
      notes: 'local notes',
    });
  });
});

describe('buildSpDoneNote / appendSpNote', () => {
  it('describes a merge', () => {
    expect(
      buildSpDoneNote({
        kind: 'merged',
        branchName: 'task/fix-abc123',
        baseBranch: 'main',
        linesAdded: 12,
        linesRemoved: 3,
      }),
    ).toBe('Merged `task/fix-abc123` into `main` in Parallel Code (+12 −3).');
  });
  it('keeps only the PR link for a close', () => {
    expect(
      buildSpDoneNote({
        kind: 'closed',
        branchName: 'task/fix',
        prUrl: 'https://github.com/o/r/pull/1',
      }),
    ).toBe('PR: https://github.com/o/r/pull/1');
  });
  it('leaves no note for a close without a PR', () => {
    expect(buildSpDoneNote({ kind: 'closed', branchName: 'task/fix' })).toBeUndefined();
  });
  it('appends below existing notes', () => {
    expect(appendSpNote('', 'x')).toBe('x');
    expect(appendSpNote('notes\n\n', 'x')).toBe('notes\n\nx');
  });
});

describe('parseParallelCodeUrl', () => {
  it('accepts the new-task link', () => {
    expect(parseParallelCodeUrl('parallelcode://new-task?spTaskId=abc_DEF-123')).toEqual({
      action: 'new-task',
      spTaskId: 'abc_DEF-123',
    });
    expect(parseParallelCodeUrl('parallelcode://new-task/?spTaskId=x')).toEqual({
      action: 'new-task',
      spTaskId: 'x',
    });
    expect(parseParallelCodeUrl('parallelcode:new-task?spTaskId=x')).toEqual({
      action: 'new-task',
      spTaskId: 'x',
    });
  });
  it('rejects anything else', () => {
    for (const url of [
      'parallelcode://new-task',
      'parallelcode://new-task?spTaskId=',
      'parallelcode://new-task?spTaskId=../../etc',
      'parallelcode://new-task?spTaskId=a%20b',
      'parallelcode://run?spTaskId=abc',
      'parallelcode://new-task/anything/else?spTaskId=abc',
      'parallelcode://user:pw@new-task?spTaskId=abc',
      'parallelcode://new-task:99?spTaskId=abc',
      'parallelcode:/new-task?spTaskId=abc',
      'https://new-task?spTaskId=abc',
      'not a url',
    ]) {
      expect(parseParallelCodeUrl(url)).toBeNull();
    }
  });
});

describe('buildPromptFromSpTask', () => {
  it('joins title, notes and issue link', () => {
    expect(
      buildPromptFromSpTask({
        title: ' Fix login ',
        notes: 'Steps to reproduce',
        issueUrl: 'https://github.com/o/r/issues/7',
      }),
    ).toBe('Fix login\n\nSteps to reproduce\n\nhttps://github.com/o/r/issues/7');
  });
  it('does not repeat an issue link already in the notes', () => {
    expect(
      buildPromptFromSpTask({
        title: 'Fix',
        notes: 'See https://github.com/o/r/issues/7',
        issueUrl: 'https://github.com/o/r/issues/7',
      }),
    ).toBe('Fix\n\nSee https://github.com/o/r/issues/7');
  });
});

describe('toSpTitle', () => {
  it('trims and keeps short names', () => {
    expect(toSpTitle('  Fix login  ')).toBe('Fix login');
  });
  it('never leaves half an emoji before the ellipsis', () => {
    const title = toSpTitle(`${'x'.repeat(SP_MAX_TITLE_LENGTH - 2)}😀${'z'.repeat(10)}`);
    expect(title.endsWith('x…')).toBe(true);
    expect(/[\uD800-\uDBFF]…$/.test(title)).toBe(false);
  });

  it('shortens names over the limit', () => {
    const title = toSpTitle('x'.repeat(SP_MAX_TITLE_LENGTH + 20));
    expect(title).toHaveLength(SP_MAX_TITLE_LENGTH);
    expect(title.endsWith('…')).toBe(true);
  });
});

describe('shouldLeaveSpToday', () => {
  const today = '2026-11-11';
  it('takes tasks planned for today or an earlier day off Today', () => {
    expect(shouldLeaveSpToday({ dueDay: today }, today)).toBe(true);
    expect(shouldLeaveSpToday({ dueDay: '2026-11-09' }, today)).toBe(true);
  });
  it('keeps tasks planned for a later day, for a time, done, or not planned', () => {
    expect(shouldLeaveSpToday({ dueDay: '2026-11-12' }, today)).toBe(false);
    expect(shouldLeaveSpToday({ dueWithTime: 1, dueDay: null }, today)).toBe(false);
    expect(shouldLeaveSpToday({ dueDay: today, isDone: true }, today)).toBe(false);
    expect(shouldLeaveSpToday({ dueDay: null }, today)).toBe(false);
    expect(shouldLeaveSpToday({}, today)).toBe(false);
  });
});

describe('toLocalDayStr', () => {
  it('formats the local calendar day', () => {
    expect(toLocalDayStr(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
  });
});

describe('shouldPlanSpForToday', () => {
  const today = '2026-11-11';
  it('plans an open task that is not planned for today', () => {
    expect(shouldPlanSpForToday({ dueDay: null }, today)).toBe(true);
    expect(shouldPlanSpForToday({ dueDay: '2026-11-10' }, today)).toBe(true);
    expect(shouldPlanSpForToday({ dueDay: '2026-11-12' }, today)).toBe(true);
  });
  it('only plans an unplanned task when asked to', () => {
    expect(shouldPlanSpForToday({ dueDay: null }, today, true)).toBe(true);
    expect(shouldPlanSpForToday({ dueDay: '2026-11-20' }, today, true)).toBe(false);
  });
  it('leaves tasks planned for today, for a time, or done', () => {
    expect(shouldPlanSpForToday({ dueDay: today }, today)).toBe(false);
    expect(shouldPlanSpForToday({ dueWithTime: 1 }, today)).toBe(false);
    expect(shouldPlanSpForToday({ isDone: true }, today)).toBe(false);
  });
});

describe('toSpGroupTitle', () => {
  it('names the group after the project', () => {
    expect(toSpGroupTitle(' web ')).toBe('web');
  });
});

describe('spTodayStr', () => {
  const now = new Date(2026, 10, 12, 1);
  it("prefers Super Productivity's logical day", () => {
    expect(spTodayStr({ todayStr: '2026-11-11' }, now)).toBe('2026-11-11');
  });
  it('falls back to the local date', () => {
    expect(spTodayStr({}, now)).toBe('2026-11-12');
    expect(spTodayStr({ todayStr: 'nope' }, now)).toBe('2026-11-12');
    expect(spTodayStr(null, now)).toBe('2026-11-12');
  });
});
