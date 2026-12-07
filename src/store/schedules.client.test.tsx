import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { produce } from 'solid-js/store';
import { IPC } from '../../electron/ipc/channels';
import type { ProjectSchedule } from '../lib/schedules';
import { setStore, store } from './core';
import {
  closeQuietRuns,
  needsScheduleConfirmation,
  runDueSchedules,
  runScheduleNow,
  saveSchedule,
  setScheduleEnabled,
  type ScheduleDraft,
} from './schedules';
import type { AgentDef } from '../ipc/types';
import type { Task } from './types';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  createTask: vi.fn(),
  closeTask: vi.fn(),
  saveState: vi.fn(),
  agentsLoaded: vi.fn(() => true),
  attention: vi.fn(() => 'idle'),
  tail: vi.fn(() => '\u001b[32mChecked 4 issues.\u001b[0m\nNothing new.\n'),
  arm: vi.fn(),
}));
vi.mock('../lib/ipc', () => ({ invoke: mocks.invoke, Channel: vi.fn() }));
vi.mock('./tasks', () => ({ createTask: mocks.createTask, closeTask: mocks.closeTask }));
vi.mock('./persistence', () => ({ saveState: mocks.saveState }));
vi.mock('./agents', () => ({ agentsLoaded: mocks.agentsLoaded }));
vi.mock('./taskStatus', () => ({
  getTaskAttentionState: mocks.attention,
  getAgentOutputTail: mocks.tail,
}));
vi.mock('./library', () => ({ armLibraryOutcome: mocks.arm }));
vi.mock('./task-git-defaults', () => ({
  newTaskGitDefaults: async () => ({ gitIsolation: 'worktree', baseBranch: 'main' }),
}));

const claude = {
  id: 'claude',
  name: 'Claude',
  command: 'claude',
  args: [],
  resume_args: [],
  skip_permissions_args: ['--dangerously-skip-permissions'],
  description: '',
} as AgentDef;

function schedule(fields: Partial<ProjectSchedule> = {}): ProjectSchedule {
  return {
    id: 'sched_00000001',
    name: 'Nightly check',
    preset: { kind: 'daily', time: '09:00' },
    prompt: 'Look at what changed since {{lastRun}}.',
    agentId: 'claude',
    skipPermissions: true,
    closeIfUnchanged: true,
    enabled: true,
    activeSince: new Date(2026, 11, 7, 8, 0).toISOString(),
    lastRunAt: '2026-12-06T09:00:00.000Z',
    ...fields,
  };
}

function runTask(id: string, fields: Partial<Task> = {}): Task {
  return {
    id,
    name: 'Nightly check',
    projectId: 'proj',
    branchName: `task/${id}`,
    worktreePath: `/repo/.worktrees/${id}`,
    baseBranch: 'main',
    agentIds: ['agent-1'],
    shellAgentIds: [],
    notes: '',
    lastPrompt: '',
    gitIsolation: 'worktree',
    scheduleId: 'sched_00000001',
    promptHistory: [{ text: 'Look at what changed', sentAt: 1 }],
    ...fields,
  } as Task;
}

function setup(schedules: ProjectSchedule[], tasks: Record<string, Task> = {}) {
  setStore(
    produce((s) => {
      s.projects = [{ id: 'proj', name: 'Acme', path: '/repo', color: '#fff', schedules }];
      s.tasks = tasks;
      s.availableAgents = [claude];
    }),
  );
}

const current = () => store.projects[0]?.schedules?.[0];
const at = (hours: number, minutes = 0) => new Date(2026, 11, 7, hours, minutes);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.agentsLoaded.mockReturnValue(true);
  mocks.attention.mockReturnValue('idle');
  mocks.createTask.mockResolvedValue('new-task');
  mocks.invoke.mockResolvedValue({
    has_commits_ahead: false,
    has_committed_changes: false,
    has_uncommitted_changes: false,
  });
});

afterEach(() => {
  setStore(
    produce((s) => {
      s.projects = [];
      s.tasks = {};
    }),
  );
});

describe('runDueSchedules', () => {
  it('saves the run before starting its task, then starts it in the background', async () => {
    setup([schedule()]);
    mocks.createTask.mockImplementation(async () => {
      // Saved first, so a reload cannot start the same run again.
      expect(current()?.lastRunAt).toBe(at(9, 2).toISOString());
      expect(mocks.saveState).toHaveBeenCalled();
      return 'new-task';
    });
    await runDueSchedules(at(9, 2));
    expect(mocks.createTask).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Nightly check',
        projectId: 'proj',
        initialPrompt: 'Look at what changed since 2026-12-06T09:00:00.000Z.',
        skipPermissions: true,
        scheduleId: 'sched_00000001',
        activate: false,
        gitIsolation: 'worktree',
      }),
    );
    expect(current()).toMatchObject({
      lastSlotAt: at(9).toISOString(),
      lastTaskId: 'new-task',
    });
    // The next tick finds nothing due.
    await runDueSchedules(at(9, 3));
    expect(mocks.createTask).toHaveBeenCalledOnce();
  });

  it('records a run the app slept through as missed, without starting it', async () => {
    setup([schedule()]);
    await runDueSchedules(at(9, 30));
    expect(mocks.createTask).not.toHaveBeenCalled();
    expect(current()).toMatchObject({ missedAt: at(9).toISOString() });
    // Run now catches it up and clears the note.
    await expect(runScheduleNow('proj', 'sched_00000001')).resolves.toBe('new-task');
    expect(current()?.missedAt).toBeUndefined();
  });

  it('turns a one-off off once it has run', async () => {
    setup([schedule({ preset: { kind: 'once', at: '2026-12-07T09:00' } })]);
    await runDueSchedules(at(9, 1));
    expect(mocks.createTask).toHaveBeenCalledOnce();
    expect(current()?.enabled).toBe(false);
  });

  it('skips a run while the previous one is open, and past the project cap', async () => {
    setup([schedule()], { open: runTask('open') });
    await runDueSchedules(at(9, 1));
    expect(mocks.createTask).not.toHaveBeenCalled();
    expect(current()?.skipped?.reason).toBe('The previous run is still open.');

    const others = Object.fromEntries(
      [1, 2, 3, 4, 5].map((n) => [
        `t${n}`,
        runTask(`t${n}`, { scheduleId: `sched_0000000${n + 1}` }),
      ]),
    );
    setup([schedule({ id: 'sched_000000aa' })], others);
    await runDueSchedules(at(9, 1));
    expect(mocks.createTask).not.toHaveBeenCalled();
    expect(current()?.skipped?.reason).toContain('5 scheduled tasks are already open');
  });

  it('judges an agent missing only once the agent list has loaded', async () => {
    setup([schedule({ agentId: 'gone' })]);
    mocks.agentsLoaded.mockReturnValue(false);
    await runDueSchedules(at(9, 1));
    expect(current()?.lastSlotAt).toBeUndefined();
    mocks.agentsLoaded.mockReturnValue(true);
    await runDueSchedules(at(9, 1));
    expect(current()?.skipped?.reason).toBe('Its agent is not installed.');
    expect(mocks.createTask).not.toHaveBeenCalled();
  });
});

describe('closeQuietRuns', () => {
  it('closes an idle run with no commits, a clean tree and nothing waiting, and keeps its record', async () => {
    setup([schedule()], { run: runTask('run') });
    await closeQuietRuns();
    expect(mocks.closeTask).not.toHaveBeenCalled();
    await closeQuietRuns();
    expect(mocks.invoke).toHaveBeenCalledWith(IPC.GetWorktreeStatus, {
      worktreePath: '/repo/.worktrees/run',
      baseBranch: 'main',
      forTaskClose: true,
    });
    expect(mocks.arm).toHaveBeenCalledWith('run', 'nothing', {
      lastOutput: ['Checked 4 issues.', 'Nothing new.'],
    });
    expect(mocks.closeTask).toHaveBeenCalledWith('run');
  });

  it.each([
    ['commits ahead', {}, { has_commits_ahead: true, has_uncommitted_changes: false }],
    ['a dirty tree', {}, { has_commits_ahead: false, has_uncommitted_changes: true }],
    [
      'a Finish request',
      {
        finishRequest: {
          headSha: 'abc1234',
          requestedAt: 1,
          closes: [],
          followUps: [],
          userApproved: false,
        },
      },
      undefined,
    ],
    [
      'a pending suggestion',
      {
        taskSuggestions: [
          { id: 'suggestion_1', title: 'Fix', prompt: 'Fix it', status: 'pending', createdAt: 1 },
        ],
      },
      undefined,
    ],
    [
      'a prompt from the user',
      {
        promptHistory: [
          { text: 'Look', sentAt: 1 },
          { text: 'Also this', sentAt: 2 },
        ],
      },
      undefined,
    ],
  ] as const)('keeps a run with %s', async (_label, fields, status) => {
    if (status) mocks.invoke.mockResolvedValue({ has_committed_changes: false, ...status });
    setup([schedule()], { run: runTask('run', fields as Partial<Task>) });
    await closeQuietRuns();
    await closeQuietRuns();
    expect(mocks.closeTask).not.toHaveBeenCalled();
  });

  it('waits while the agent works or asks, and leaves schedules without the option alone', async () => {
    setup([schedule()], { run: runTask('run') });
    mocks.attention.mockReturnValue('active');
    await closeQuietRuns();
    mocks.attention.mockReturnValue('idle');
    await closeQuietRuns();
    mocks.attention.mockReturnValue('needs_input');
    await closeQuietRuns();
    expect(mocks.closeTask).not.toHaveBeenCalled();

    setup([schedule({ closeIfUnchanged: false })], { other: runTask('other') });
    await closeQuietRuns();
    await closeQuietRuns();
    expect(mocks.closeTask).not.toHaveBeenCalled();
  });
});

describe('saving schedules', () => {
  const draft: ScheduleDraft = {
    name: 'Nightly check',
    preset: { kind: 'daily', time: '09:00' },
    prompt: 'Check the build.',
    agentId: 'claude',
    skipPermissions: false,
    closeIfUnchanged: false,
    enabled: true,
  };

  it('asks for confirmation when turned on and again when its run changes', () => {
    setup([]);
    expect(needsScheduleConfirmation(undefined, draft)).toBe(true);
    expect(needsScheduleConfirmation(undefined, { ...draft, enabled: false })).toBe(false);
    const saved = saveSchedule('proj', draft, undefined, at(8));
    expect(saved.activeSince).toBe(at(8).toISOString());
    expect(needsScheduleConfirmation(saved, draft)).toBe(false);
    expect(needsScheduleConfirmation(saved, { ...draft, name: 'Renamed' })).toBe(false);
    expect(needsScheduleConfirmation(saved, { ...draft, prompt: 'Deploy.' })).toBe(true);
    expect(needsScheduleConfirmation(saved, { ...draft, skipPermissions: true })).toBe(true);
    expect(needsScheduleConfirmation(saved, { ...draft, agentId: 'codex' })).toBe(true);
  });

  it('refuses to turn on a schedule nobody confirmed', () => {
    setup([schedule({ enabled: false, confirmed: undefined })]);
    expect(() => setScheduleEnabled('proj', 'sched_00000001', true)).toThrow('Confirm');
    setScheduleEnabled('proj', 'sched_00000001', false);
    expect(current()?.enabled).toBe(false);
  });

  it('counts runs from when it was turned on, so none starts at once', async () => {
    setup([]);
    saveSchedule('proj', draft, undefined, at(9, 5));
    await runDueSchedules(at(9, 6));
    expect(mocks.createTask).not.toHaveBeenCalled();
  });
});
