import { beforeEach, describe, expect, it, vi } from 'vitest';
import { produce } from 'solid-js/store';
import type { AgentDef } from '../ipc/types';
import { restoreSchedules } from '../lib/schedules';
import { setStore, store } from './core';
import { proposeSchedule, scheduleProposals } from './schedule-proposals';
import {
  projectSchedules,
  removeSchedule,
  runDueSchedules,
  runScheduleNow,
  saveSchedule,
  setScheduleEnabled,
} from './schedules';
import type { Project, Task } from './types';

const mocks = vi.hoisted(() => ({ createTask: vi.fn(), notify: vi.fn(), onScreen: vi.fn() }));
vi.mock('./notification', () => ({
  showNotification: mocks.notify,
  NOTIFICATION_ERROR_MS: 10_000,
}));
vi.mock('../lib/ipc', () => ({ invoke: vi.fn(), Channel: vi.fn() }));
vi.mock('./tasks', () => ({ createTask: mocks.createTask, closeTask: vi.fn() }));
vi.mock('./persistence', () => ({ saveState: vi.fn() }));
vi.mock('./agents', () => ({ agentsLoaded: () => true }));
vi.mock('./task-git-defaults', () => ({
  newTaskGitDefaults: async () => ({ gitIsolation: 'worktree', baseBranch: 'main' }),
}));
vi.mock('./project-chat', async (original) => ({
  ...(await original<typeof import('./project-chat')>()),
  projectChatOnScreen: mocks.onScreen,
}));

const CHAT = 'kanban-agent-proj';
// A Tuesday, 10:00 local time.
const now = new Date(2026, 11, 22, 10, 0);
const morning = {
  name: 'Morning check',
  when: { kind: 'weekdays', time: '08:30' },
  prompt: 'Look at new issues.',
};
const propose = (fields: object = {}, taskId = CHAT) =>
  proposeSchedule(taskId, { ...morning, ...fields }, now);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.onScreen.mockReturnValue(true);
  const task = (id: string, agentIds: string[]) =>
    ({ id, name: id, projectId: 'proj', agentIds, shellAgentIds: [] }) as unknown as Task;
  setStore(
    produce((s) => {
      s.projects = [{ id: 'proj', name: 'Acme', path: '/repo', color: '' } as Project];
      s.tasks = { [CHAT]: task(CHAT, ['chat-agent']), other: task('other', []) };
      s.agents = { 'chat-agent': { id: 'chat-agent', def: { id: 'codex' } } } as never;
    }),
  );
});

describe('proposeSchedule', () => {
  it('saves it off, with Project chat’s agent and permission prompts on, so nothing runs', async () => {
    const { scheduleId, status } = propose();
    expect(status).toBe('awaiting_approval');
    expect(projectSchedules('proj')).toMatchObject([
      {
        id: scheduleId,
        name: 'Morning check',
        preset: { kind: 'weekdays', time: '08:30' },
        prompt: 'Look at new issues.',
        agentId: 'codex',
        skipPermissions: false,
        enabled: false,
        proposed: true,
      },
    ]);
    expect(projectSchedules('proj')[0]).not.toHaveProperty('confirmed');
    await runDueSchedules(new Date(2026, 11, 23, 8, 31));
    expect(mocks.createTask).not.toHaveBeenCalled();
  });

  it('refuses any other task', () => {
    expect(() => propose({}, 'other')).toThrow('Only Project chat can propose a schedule.');
    expect(projectSchedules('proj')).toEqual([]);
  });

  it('returns the same schedule for a repeated call, with what the user decided', () => {
    const { scheduleId } = propose();
    expect(propose()).toEqual({ scheduleId, status: 'awaiting_approval' });
    const [schedule] = projectSchedules('proj');
    saveSchedule('proj', { ...schedule, enabled: true }, scheduleId, now);
    expect(propose()).toEqual({ scheduleId, status: 'on' });
    setScheduleEnabled('proj', scheduleId, false);
    expect(propose()).toEqual({ scheduleId, status: 'off' });
    expect(projectSchedules('proj')).toHaveLength(1);
  });

  it('replaces a waiting proposal of the same name with a new one', () => {
    const first = propose();
    const second = propose({ when: { kind: 'daily', time: '07:00' } });
    // A new id: a confirmation open for the first cannot turn on the second.
    expect(second.scheduleId).not.toBe(first.scheduleId);
    expect(scheduleProposals('proj').map((s) => s.preset)).toEqual([
      { kind: 'daily', time: '07:00' },
    ]);
  });

  it('replaces a waiting proposal also in a project that holds all the schedules it can', () => {
    for (let i = 1; i < 20; i++)
      saveSchedule(
        'proj',
        {
          name: `Mine ${i}`,
          preset: { kind: 'daily', time: '09:00' },
          prompt: 'Look.',
          agentId: 'codex',
          skipPermissions: false,
          closeIfUnchanged: false,
          enabled: false,
        },
        undefined,
        now,
      );
    propose();
    expect(projectSchedules('proj')).toHaveLength(20);
    const { scheduleId } = propose({ prompt: 'Look at failing CI.' });
    expect(projectSchedules('proj')).toHaveLength(20);
    expect(scheduleProposals('proj')).toMatchObject([
      { id: scheduleId, prompt: 'Look at failing CI.' },
    ]);
  });

  it('leaves a schedule the user already has alone, even with the same name', () => {
    const { scheduleId } = propose();
    saveSchedule('proj', { ...projectSchedules('proj')[0], enabled: true }, scheduleId, now);
    propose({ prompt: 'Something else.' });
    expect(projectSchedules('proj').map((s) => [s.prompt, s.enabled])).toEqual([
      ['Look at new issues.', true],
      ['Something else.', false],
    ]);
  });

  it.each([
    ['a time zone', { when: { ...morning.when, timezone: 'UTC' } }, 'when is one of'],
    ['a cron line', { when: { cron: '0 9 * * *' } }, 'when is one of'],
    ['a past time', { when: { kind: 'once', at: '2026-12-22T09:00' } }, 'That time has passed.'],
  ])('refuses %s', (_case, fields, message) => {
    expect(() => propose(fields)).toThrow(message);
    expect(projectSchedules('proj')).toEqual([]);
  });

  it('keeps at most five waiting', () => {
    for (let i = 0; i < 5; i++) propose({ name: `Check ${i}` });
    expect(() => propose()).toThrow('5 proposed schedules already wait for the user.');
    removeSchedule('proj', scheduleProposals('proj')[0].id);
    expect(propose().status).toBe('awaiting_approval');
  });

  it('tells the user only while Project chat is out of view', () => {
    propose();
    expect(mocks.notify).not.toHaveBeenCalled();
    mocks.onScreen.mockReturnValue(false);
    propose({ name: 'Weekly review' });
    expect(mocks.notify).toHaveBeenCalledWith(
      'Project chat proposes the schedule “Weekly review”',
      expect.anything(),
    );
  });
});

describe('the proposal mark', () => {
  it('survives a restart, and never makes a schedule run', () => {
    propose();
    const saved = JSON.parse(JSON.stringify(store.projects[0].schedules));
    expect(restoreSchedules(saved)?.[0]).toMatchObject({ proposed: true, enabled: false });
    // On without the user's confirmation, as an edited state file could claim.
    expect(restoreSchedules([{ ...saved[0], enabled: true }])?.[0].enabled).toBe(false);
  });

  it('goes once the user saves the schedule, on or off', () => {
    const { scheduleId } = propose();
    saveSchedule('proj', { ...projectSchedules('proj')[0], name: 'Mine' }, scheduleId, now);
    expect(scheduleProposals('proj')).toEqual([]);
    expect(projectSchedules('proj')).toMatchObject([{ name: 'Mine', enabled: false }]);
  });

  it('stays when a run cannot start, and goes with the next one that does', async () => {
    setStore('availableAgents', []);
    const { scheduleId } = propose();
    await expect(runScheduleNow('proj', scheduleId, { confirm: true })).rejects.toThrow(
      'Its agent is not installed.',
    );
    expect(scheduleProposals('proj')).toMatchObject([{ id: scheduleId, enabled: false }]);
    setStore('availableAgents', [{ id: 'codex', name: 'Codex', command: 'codex' } as AgentDef]);
    mocks.createTask.mockResolvedValue('new-task');
    // Confirmed by the first try, so the app does not ask again.
    await runScheduleNow('proj', scheduleId);
    expect(scheduleProposals('proj')).toEqual([]);
  });

  it('keeps a schedule whose run is still starting when a corrected version arrives', async () => {
    setStore('availableAgents', [{ id: 'codex', name: 'Codex', command: 'codex' } as AgentDef]);
    let started = (_taskId: string): void => undefined;
    mocks.createTask.mockReturnValue(
      new Promise<string>((resolve) => {
        started = resolve;
      }),
    );
    const { scheduleId } = propose();
    const run = runScheduleNow('proj', scheduleId, { confirm: true });
    propose({ prompt: 'Look at failing CI.' });
    await vi.waitFor(() => expect(mocks.createTask).toHaveBeenCalledOnce());
    started('new-task');
    await run;
    expect(projectSchedules('proj')).toMatchObject([
      { id: scheduleId, prompt: 'Look at new issues.', lastTaskId: 'new-task' },
      { prompt: 'Look at failing CI.', proposed: true },
    ]);
  });

  it('goes once the user ran it, so a corrected version no longer deletes it', async () => {
    setStore('availableAgents', [{ id: 'codex', name: 'Codex', command: 'codex' } as AgentDef]);
    mocks.createTask.mockResolvedValue('new-task');
    const { scheduleId } = propose();
    await runScheduleNow('proj', scheduleId, { confirm: true });
    expect(scheduleProposals('proj')).toEqual([]);
    propose({ prompt: 'Look at failing CI.' });
    expect(projectSchedules('proj')).toMatchObject([
      { id: scheduleId, prompt: 'Look at new issues.', lastTaskId: 'new-task' },
      { prompt: 'Look at failing CI.', proposed: true },
    ]);
  });
});
