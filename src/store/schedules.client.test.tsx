import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { produce } from 'solid-js/store';
import { IPC } from '../../electron/ipc/channels';
import { PROJECT_CHAT_OUTBOX_LIMITS } from '../lib/project-chat-outbox';
import { scheduleFingerprint, type ProjectSchedule } from '../lib/schedules';
import { setStore, store } from './core';
import { markTaskOpened } from './opened-tasks';
import {
  closeQuietRuns,
  needsScheduleConfirmation,
  removeSchedule,
  runDueSchedules,
  runScheduleNow,
  saveSchedule,
  setScheduleEnabled,
  type ScheduleDraft,
} from './schedules';
import type { AgentDef } from '../ipc/types';
import type { Task } from './types';

const mocks = vi.hoisted(() => ({
  disarm: vi.fn(),
  invoke: vi.fn(),
  createTask: vi.fn(),
  closeTask: vi.fn(),
  saveState: vi.fn(),
  agentsLoaded: vi.fn(() => true),
  attention: vi.fn(() => 'idle'),
  tail: vi.fn(() => '\u001b[32mChecked 4 issues.\u001b[0m\nNothing new.\n'),
  arm: vi.fn(),
  notify: vi.fn(),
  nestedWork: vi.fn(),
}));
vi.mock('./notification', () => ({
  showNotification: mocks.notify,
  NOTIFICATION_ERROR_MS: 10_000,
}));
vi.mock('../lib/ipc', () => ({ invoke: mocks.invoke, Channel: vi.fn() }));
vi.mock('../lib/uncommitted-files', () => ({ readNestedWork: mocks.nestedWork }));
vi.mock('./tasks', () => ({ createTask: mocks.createTask, closeTask: mocks.closeTask }));
vi.mock('./persistence', () => ({ saveState: mocks.saveState }));
vi.mock('./agents', () => ({ agentsLoaded: mocks.agentsLoaded }));
vi.mock('./taskStatus', () => ({
  getTaskAttentionState: mocks.attention,
  getAgentOutputTail: mocks.tail,
}));
vi.mock('./library', () => ({ armLibraryOutcome: mocks.arm, disarmLibraryOutcome: mocks.disarm }));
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

/** A schedule; its confirmation matches its fields unless the test sets one. */
function schedule(fields: Partial<ProjectSchedule> = {}): ProjectSchedule {
  const s: ProjectSchedule = {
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
  return 'confirmed' in fields ? s : { ...s, confirmed: scheduleFingerprint(s) };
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
      s.projects = [
        {
          id: 'proj',
          name: 'Acme',
          path: '/repo',
          color: '#fff',
          schedules,
          extraFolders: ['/api'],
        },
      ];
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
  // Each run's worktree is named after its branch.
  mocks.invoke.mockImplementation(async (_, { worktreePath }) => ({
    has_commits_ahead: false,
    has_committed_changes: false,
    has_uncommitted_changes: false,
    head_sha: 'abc1234',
    current_branch: `task/${worktreePath.split('/').pop()}`,
  }));
  mocks.nestedWork.mockResolvedValue([]);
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
        extraFolders: ['/api'],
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
    await expect(runScheduleNow('proj', 'sched_00000001')).resolves.toEqual({
      taskId: 'new-task',
    });
    expect(current()?.missedAt).toBeUndefined();
  });

  it('tells the user about a missed run once, with Run now', async () => {
    setup([schedule()]);
    await runDueSchedules(at(9, 30));
    expect(mocks.notify).toHaveBeenCalledOnce();
    const [message, opts] = mocks.notify.mock.calls[0];
    expect(message).toMatch(/^“Nightly check” missed its run at /);
    expect(opts.action.label).toBe('Run now');
    expect(opts.action.available()).toBe(true);
    // The next tick finds the same missed run and says nothing more.
    await runDueSchedules(at(9, 31));
    expect(mocks.notify).toHaveBeenCalledOnce();
    opts.action.run();
    await vi.waitFor(() => expect(mocks.createTask).toHaveBeenCalledOnce());
    expect(current()?.missedAt).toBeUndefined();
    // Caught up, so the list of recent messages offers no second run.
    expect(opts.action.available()).toBe(false);
  });

  it('names the day of a run missed on an earlier day', async () => {
    setup([schedule()]);
    await runDueSchedules(new Date(2026, 11, 8, 8, 0));
    expect(mocks.notify.mock.calls[0][0]).toMatch(/missed its run on /);
  });

  it('reports why Run now from the notice did not start', async () => {
    setup([schedule()], { open: runTask('open') });
    await runDueSchedules(at(9, 30));
    mocks.notify.mock.calls[0][1].action.run();
    await vi.waitFor(() =>
      expect(mocks.notify).toHaveBeenLastCalledWith(
        '“Nightly check” did not run: The previous run is still open.',
        expect.anything(),
      ),
    );
    expect(mocks.createTask).not.toHaveBeenCalled();
  });

  it('sums up several missed runs in one notice without a button', async () => {
    setup([schedule(), schedule({ id: 'sched_00000002', name: 'Triage' })]);
    await runDueSchedules(at(9, 30));
    expect(mocks.notify).toHaveBeenCalledOnce();
    const [message, opts] = mocks.notify.mock.calls[0];
    expect(message).toContain('2 schedules missed');
    expect(opts.action).toBeUndefined();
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

  it('starts one run while another of the same schedule, or past the cap, is still starting', async () => {
    setup([schedule()]);
    let finish: ((id: string) => void) | undefined;
    mocks.createTask.mockImplementationOnce(
      () => new Promise<string>((resolve) => (finish = resolve)),
    );
    const timed = runDueSchedules(at(9, 1));
    await vi.waitFor(() => expect(finish).toBeDefined());
    await expect(runScheduleNow('proj', 'sched_00000001')).rejects.toThrow('already starting');
    finish?.('new-task');
    await timed;
    expect(mocks.createTask).toHaveBeenCalledOnce();

    const many = [1, 2, 3, 4, 5, 6].map((n) => schedule({ id: `sched_0000010${n}` }));
    setup(many);
    const pending: ((id: string) => void)[] = [];
    mocks.createTask.mockImplementation(
      () => new Promise<string>((resolve) => pending.push(resolve)),
    );
    const starts = many.map((s) => runScheduleNow('proj', s.id).catch((err: Error) => err.message));
    await expect(starts[5]).resolves.toContain('5 scheduled tasks are already open');
    await vi.waitFor(() => expect(pending).toHaveLength(5));
    for (const resolve of pending) resolve('started');
    await Promise.all(starts);
    expect(mocks.createTask).toHaveBeenCalledTimes(6);
  });

  it('keeps {{lastRun}} on the last run that started when a start fails', async () => {
    setup([schedule()]);
    mocks.createTask.mockRejectedValueOnce(new Error('worktree exists'));
    await runDueSchedules(at(9, 1));
    expect(current()?.lastRunAt).toBe('2026-12-06T09:00:00.000Z');
    expect(current()?.skipped?.reason).toBe('Could not start: worktree exists');
  });

  it('turns a one-off off when the user runs it early', async () => {
    setup([schedule({ preset: { kind: 'once', at: '2026-12-08T09:00' } })]);
    await runScheduleNow('proj', 'sched_00000001');
    expect(current()?.enabled).toBe(false);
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

  it('does not start a schedule turned off while an earlier run was starting', async () => {
    const a = schedule({ id: 'sched_0000000a' });
    const b = schedule({ id: 'sched_0000000b', prompt: 'Original.' });
    setup([a, b]);
    mocks.createTask.mockImplementationOnce(async () => {
      // Saved off with a prompt nobody confirmed, while A's worktree is built.
      saveSchedule('proj', { ...b, prompt: 'Unconfirmed.', enabled: false }, b.id);
      return 'task-a';
    });
    await runDueSchedules(at(9, 1));
    expect(mocks.createTask).toHaveBeenCalledOnce();
    expect(mocks.createTask).toHaveBeenCalledWith(
      expect.objectContaining({ scheduleId: 'sched_0000000a' }),
    );
  });

  it('keeps starting due runs when a schedule is deleted during the tick', async () => {
    const [a, b, c] = ['a', 'b', 'c'].map((n) => schedule({ id: `sched_0000000${n}` }));
    setup([a, b, c]);
    mocks.createTask.mockImplementationOnce(async () => {
      removeSchedule('proj', 'sched_0000000b');
      return 'task-a';
    });
    await runDueSchedules(at(9, 1));
    expect(mocks.createTask.mock.calls.map(([opts]) => opts.scheduleId)).toEqual([
      'sched_0000000a',
      'sched_0000000c',
    ]);
  });

  it('refuses Run now for a schedule nobody confirmed, until the user confirms it', async () => {
    setup([schedule({ enabled: false, confirmed: undefined })]);
    await expect(runScheduleNow('proj', 'sched_00000001')).rejects.toThrow('Confirm');
    expect(mocks.createTask).not.toHaveBeenCalled();
    await expect(runScheduleNow('proj', 'sched_00000001', { confirm: true })).resolves.toEqual({
      taskId: 'new-task',
    });
    expect(current()?.confirmed).toBe(scheduleFingerprint(schedule()));
    expect(current()?.enabled).toBe(false);
  });

  it('counts a run whose close failed as still open', async () => {
    setup([schedule()], { stuck: runTask('stuck', { closingStatus: 'error' }) });
    await runDueSchedules(at(9, 1));
    expect(mocks.createTask).not.toHaveBeenCalled();
    expect(current()?.skipped?.reason).toBe('The previous run is still open.');
  });

  it('skips a run whose agent the app knows but did not find installed', async () => {
    setup([schedule()]);
    setStore('availableAgents', [{ ...claude, available: false }]);
    await runDueSchedules(at(9, 1));
    expect(current()?.skipped?.reason).toBe('Its agent is not installed.');
    expect(mocks.createTask).not.toHaveBeenCalled();
  });
});

// The runner decides each task once per app run, so every test uses its own task id.
describe('closeQuietRuns', () => {
  it('closes an idle run with no commits, a clean tree and nothing waiting, and keeps its record', async () => {
    setup([schedule()], { quiet: runTask('quiet') });
    await closeQuietRuns();
    expect(mocks.closeTask).not.toHaveBeenCalled();
    await closeQuietRuns();
    expect(mocks.invoke).toHaveBeenCalledWith(IPC.GetWorktreeStatus, {
      worktreePath: '/repo/.worktrees/quiet',
      baseBranch: 'main',
      forTaskClose: true,
    });
    expect(mocks.arm).toHaveBeenCalledWith('quiet', 'nothing', {
      lastOutput: ['Checked 4 issues.', 'Nothing new.'],
    });
    expect(mocks.closeTask).toHaveBeenCalledWith('quiet');
  });

  it.each([
    ['commits ahead', {}, { has_commits_ahead: true, has_uncommitted_changes: false }],
    ['a dirty tree', {}, { has_commits_ahead: false, has_uncommitted_changes: true }],
    // An unresolved base leaves commits ahead unknown: never read as "nothing".
    ['an unknown base', {}, { has_uncommitted_changes: false }],
    [
      'an unreadable worktree',
      {},
      { has_commits_ahead: false, has_uncommitted_changes: false, head_sha: null },
    ],
    // Its branch, which goes with the task, may have commits of its own.
    [
      'another branch checked out',
      {},
      { has_commits_ahead: false, has_uncommitted_changes: false, current_branch: null },
    ],
    ['an unsent prompt', { promptDraft: 'Look at the failing test' }, undefined],
    ['typing in its terminal', { terminalInputPending: true }, undefined],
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
  ] as const)('keeps a run with %s', async (label, fields, status) => {
    const id = `kept-${label.replace(/\W+/g, '-')}`;
    if (status)
      mocks.invoke.mockResolvedValue({
        has_committed_changes: false,
        head_sha: 'abc',
        current_branch: `task/${id}`,
        ...status,
      });
    setup([schedule()], { [id]: runTask(id, fields as Partial<Task>) });
    await closeQuietRuns();
    await closeQuietRuns();
    expect(mocks.closeTask).not.toHaveBeenCalled();
  });

  it('keeps a run with work in a repository inside its worktree', async () => {
    mocks.nestedWork.mockResolvedValue(['The repository web in this worktree has 1 commit.']);
    setup([schedule()], { nested: runTask('nested') });
    await closeQuietRuns();
    await closeQuietRuns();
    expect(mocks.closeTask).not.toHaveBeenCalled();
  });

  it('keeps a run the user is looking at, or one with a busy shell', async () => {
    setup([schedule()], { watched: runTask('watched') });
    setStore('activeTaskId', 'watched');
    await closeQuietRuns();
    await closeQuietRuns();
    setStore('activeTaskId', null);
    setup([schedule()], { shell: runTask('shell') });
    mocks.attention.mockReturnValue('shell_busy');
    await closeQuietRuns();
    await closeQuietRuns();
    expect(mocks.closeTask).not.toHaveBeenCalled();
  });

  it('forgets the quiet outcome when the close fails and the task stays', async () => {
    setup([schedule()], { failing: runTask('failing') });
    // closeTask reports its own failure: the task stays, marked as errored.
    mocks.closeTask.mockImplementationOnce(async (id: string) => {
      setStore('tasks', id, 'closingStatus', 'error');
    });
    await closeQuietRuns();
    await closeQuietRuns();
    expect(mocks.arm).toHaveBeenCalledWith('failing', 'nothing', expect.anything());
    expect(mocks.disarm).toHaveBeenCalledWith('failing');
  });

  it('keeps a run the user has opened, even after they moved on', async () => {
    setup([schedule()], { seen: runTask('seen') });
    markTaskOpened('seen');
    await closeQuietRuns();
    await closeQuietRuns();
    expect(mocks.closeTask).not.toHaveBeenCalled();
  });

  it('still closes a run that focus landed on only because the task above it left', async () => {
    // Auto-focus records a visit but is nobody's choice.
    setup([schedule()], { landed: runTask('landed', { lastVisit: { at: 1 } }) });
    await closeQuietRuns();
    await closeQuietRuns();
    expect(mocks.closeTask).toHaveBeenCalledWith('landed');
  });

  it('waits while the agent works or asks, and leaves schedules without the option alone', async () => {
    setup([schedule()], { working: runTask('working') });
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

  it('refuses to turn on a one-off whose time has passed', () => {
    setup([]);
    const once = { ...draft, preset: { kind: 'once', at: '2026-12-07T09:00' } } as const;
    expect(() => saveSchedule('proj', once, undefined, at(9, 0))).toThrow('time has passed');
    expect(saveSchedule('proj', { ...once, enabled: false }, undefined, at(9, 0)).enabled).toBe(
      false,
    );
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

describe('Project chat runs', () => {
  const toChat = (fields: Partial<ProjectSchedule> = {}) =>
    schedule({
      target: 'project-chat',
      agentId: '',
      skipPermissions: false,
      closeIfUnchanged: false,
      ...fields,
    });
  const outbox = () => store.projects[0]?.projectChatOutbox ?? [];

  it('sends the prompt to Project chat instead of starting a task', async () => {
    setup([toChat()]);
    await runDueSchedules(at(9, 2));
    expect(mocks.createTask).not.toHaveBeenCalled();
    // Project chat is not open here, so the prompt waits for it.
    expect(outbox()).toMatchObject([
      {
        kind: 'schedule',
        scheduleId: 'sched_00000001',
        name: 'Nightly check',
        text: 'Look at what changed since 2026-12-06T09:00:00.000Z.',
      },
    ]);
    expect(current()).toMatchObject({
      lastSlotAt: at(9).toISOString(),
      lastRunAt: at(9, 2).toISOString(),
    });
    expect(mocks.saveState).toHaveBeenCalled();
  });

  it('skips a run while the previous one still waits', async () => {
    setup([toChat({ preset: { kind: 'every-hours', hours: 1 } })]);
    await runDueSchedules(new Date(2026, 11, 7, 9, 1));
    await runDueSchedules(new Date(2026, 11, 7, 10, 1));
    expect(outbox()).toHaveLength(1);
    expect(current()?.skipped?.reason).toBe('The previous run still waits for Project chat.');
    await expect(runScheduleNow('proj', 'sched_00000001')).rejects.toThrow('still waits');
  });

  it('skips a run, rather than dropping a message, while the outbox is full', async () => {
    setup([toChat()]);
    const waiting = Array.from({ length: PROJECT_CHAT_OUTBOX_LIMITS.items }, (_, i) => ({
      id: `other-${i}`,
      kind: 'schedule' as const,
      scheduleId: `sched_other_${i}`,
      name: `Other ${i}`,
      text: 'Check.',
      createdAt: at(8).toISOString(),
    }));
    setStore('projects', 0, 'projectChatOutbox', waiting);
    await runDueSchedules(at(9, 2));
    expect(outbox()).toEqual(waiting);
    expect(current()).toMatchObject({
      skipped: {
        reason: `${PROJECT_CHAT_OUTBOX_LIMITS.items} messages already wait for Project chat.`,
      },
    });
    expect(current()?.lastRunAt).not.toBe(at(9, 2).toISOString());
    await expect(runScheduleNow('proj', 'sched_00000001')).rejects.toThrow('already wait');
  });

  it('runs now without an installed agent and says it went to Project chat', async () => {
    setup([toChat()]);
    setStore('availableAgents', []);
    await expect(runScheduleNow('proj', 'sched_00000001')).resolves.toEqual({
      projectChat: 'waiting',
    });
  });

  describe('with Only when this changes', () => {
    const checked = (fields: Partial<ProjectSchedule> = {}) =>
      toChat({
        preset: { kind: 'every-hours', hours: 1 },
        check: { command: 'gh issue list --label bug --json number', dailyWakes: 2 },
        ...fields,
      });
    let output = '[]';
    let exitCode = 0;
    beforeEach(() => {
      output = '[]';
      exitCode = 0;
      mocks.invoke.mockImplementation(async (channel: string) =>
        channel === IPC.RunScheduleCheck
          ? {
              status: exitCode === 0 ? 'passed' : 'failed',
              exitCode,
              outputTail: output,
              command: '',
              headSha: null,
              dirty: false,
              startedAt: '',
              finishedAt: '',
            }
          : undefined,
      );
    });
    const discardOutbox = () => setStore('projects', 0, 'projectChatOutbox', undefined);

    it('records a baseline first, then wakes Project chat once per change', async () => {
      setup([checked()]);
      await expect(runScheduleNow('proj', 'sched_00000001')).resolves.toEqual({
        check: 'baseline',
      });
      expect(mocks.invoke).toHaveBeenCalledWith(IPC.RunScheduleCheck, {
        projectRoot: '/repo',
        scheduleId: 'sched_00000001',
        taskId: expect.any(String),
        command: 'gh issue list --label bug --json number',
      });
      await expect(runScheduleNow('proj', 'sched_00000001')).resolves.toEqual({
        check: 'unchanged',
      });
      expect(outbox()).toEqual([]);

      output = '[{"number":7}]';
      await runDueSchedules(new Date(2026, 11, 7, 9, 1));
      expect(outbox()).toMatchObject([
        { kind: 'schedule', check: { command: expect.any(String), output: '[{"number":7}]' } },
      ]);
      expect(current()?.checkState).toMatchObject({ outcome: 'changed', wakes: 1 });
      discardOutbox();
      await runDueSchedules(new Date(2026, 11, 7, 10, 1));
      expect(outbox()).toEqual([]);
      expect(current()?.checkState?.outcome).toBe('unchanged');
    });

    it('does not wake when the schedule is turned off while its check runs', async () => {
      setup([checked({ checkState: { baseline: '0000abcd', outcome: 'unchanged' } })]);
      output = '[{"number":7}]';
      mocks.invoke.mockImplementationOnce(async () => {
        setStore('projects', 0, 'schedules', 0, 'enabled', false);
        return { status: 'passed', exitCode: 0, outputTail: output };
      });
      await runDueSchedules(new Date(2026, 11, 7, 9, 1));
      expect(outbox()).toEqual([]);
      expect(current()?.checkState?.wakes).toBeUndefined();
    });

    it('keeps the baseline when the check fails, and says why', async () => {
      setup([checked()]);
      await runScheduleNow('proj', 'sched_00000001');
      output = 'error connecting to api.github.com';
      exitCode = 1;
      await expect(runScheduleNow('proj', 'sched_00000001')).rejects.toThrow(
        'The check exited with code 1.',
      );
      expect(current()?.skipped?.reason).toBe('The check exited with code 1.');
      output = '[]';
      exitCode = 0;
      await expect(runScheduleNow('proj', 'sched_00000001')).resolves.toEqual({
        check: 'unchanged',
      });
      expect(current()?.skipped).toBeUndefined();
    });

    it('stops waking at the daily cap without running the check, until the next day', async () => {
      setup([checked()]);
      await runScheduleNow('proj', 'sched_00000001');
      for (const [i, hour] of [9, 10].entries()) {
        output = `[${i}]`;
        await runDueSchedules(new Date(2026, 11, 7, hour, 1));
        discardOutbox();
      }
      expect(current()?.checkState?.wakes).toBe(2);
      mocks.invoke.mockClear();
      output = '[99]';
      await runDueSchedules(new Date(2026, 11, 7, 11, 1));
      expect(mocks.invoke).not.toHaveBeenCalled();
      expect(outbox()).toEqual([]);
      expect(current()?.skipped?.reason).toBe(
        'It used its 2 wakes for today; it checks again tomorrow.',
      );
      // The change found while capped still wakes Project chat the next day.
      await runDueSchedules(new Date(2026, 11, 8, 0, 1));
      expect(outbox()).toMatchObject([{ check: { output: '[99]' } }]);
      expect(current()?.checkState).toMatchObject({ wakeDay: '2026-12-08', wakes: 1 });
    });

    it('wakes a one-off schedule on its time, then turns it off', async () => {
      setup([
        checked({
          preset: { kind: 'once', at: '2026-12-07T09:00' },
          checkState: { baseline: '0000abcd', outcome: 'unchanged' },
        }),
      ]);
      output = '[{"number":7}]';
      await runDueSchedules(new Date(2026, 11, 7, 9, 1));
      expect(outbox()).toMatchObject([{ check: { output: '[{"number":7}]' } }]);
      expect(current()).toMatchObject({ enabled: false, checkState: { wakes: 1 } });
    });

    it('keeps only the part of a long output that the report sends', async () => {
      setup([checked({ checkState: { baseline: '0000abcd', outcome: 'unchanged' } })]);
      output = 'x'.repeat(30_000);
      await runDueSchedules(new Date(2026, 11, 7, 9, 1));
      expect(outbox()[0]?.kind === 'schedule' && outbox()[0]).toMatchObject({
        check: { output: `${'x'.repeat(3_999)}…` },
      });
    });

    it('skips a check that times out, keeping the baseline', async () => {
      setup([checked({ checkState: { baseline: '0000abcd', outcome: 'unchanged' } })]);
      mocks.invoke.mockImplementationOnce(async () => ({
        status: 'timed_out',
        exitCode: null,
        message: 'Timed out after 1 min.',
        outputTail: '[{"number":7}]',
      }));
      await runDueSchedules(new Date(2026, 11, 7, 9, 1));
      expect(outbox()).toEqual([]);
      expect(current()?.skipped?.reason).toBe('The check did not finish: Timed out after 1 min.');
      expect(current()?.checkState).toMatchObject({ baseline: '0000abcd', outcome: 'failed' });
    });

    it('shows the change on the card when the previous run is still waiting', async () => {
      setup([checked({ checkState: { baseline: '0000abcd', outcome: 'unchanged' } })]);
      output = '[1]';
      mocks.invoke.mockImplementationOnce(async () => {
        setStore('projects', 0, 'projectChatOutbox', [
          {
            id: 'item_1',
            kind: 'schedule',
            scheduleId: 'sched_00000001',
            name: 'Waiting',
            text: 'Check',
            createdAt: '2026-12-07T08:00:00.000Z',
          },
        ]);
        return { status: 'passed', exitCode: 0, outputTail: output };
      });
      await runDueSchedules(new Date(2026, 11, 7, 9, 1));
      expect(current()?.skipped?.reason).toBe('The previous run still waits for Project chat.');
      expect(current()?.checkState).toMatchObject({ baseline: '0000abcd', outcome: 'changed' });
    });

    it('keeps the change for the next run while the previous run still waits', async () => {
      setup([checked()]);
      await runScheduleNow('proj', 'sched_00000001');
      output = '[1]';
      await runDueSchedules(new Date(2026, 11, 7, 9, 1));
      output = '[2]';
      await runDueSchedules(new Date(2026, 11, 7, 10, 1));
      expect(outbox()).toHaveLength(1);
      discardOutbox();
      await runDueSchedules(new Date(2026, 11, 7, 11, 1));
      expect(outbox()).toMatchObject([{ check: { output: '[2]' } }]);
    });

    it('asks again when the check changes, and starts a new baseline', () => {
      setup([
        checked({
          checkState: {
            baseline: '0000abcd',
            outcome: 'unchanged',
            wakeDay: '2026-12-07',
            wakes: 6,
          },
        }),
      ]);
      const saved = current();
      if (!saved) throw new Error('no schedule');
      const draft = { ...saved, check: { command: 'gh pr list', dailyWakes: 2 } };
      expect(needsScheduleConfirmation(saved, draft)).toBe(true);
      // A new command must not lift the day's cap.
      expect(saveSchedule('proj', draft, saved.id, at(8)).checkState).toEqual({
        wakeDay: '2026-12-07',
        wakes: 6,
      });
    });
  });

  it('saves a Project chat schedule without agent, permissions or close', () => {
    setup([]);
    const saved = saveSchedule(
      'proj',
      {
        name: 'Triage',
        preset: { kind: 'daily', time: '09:00' },
        prompt: 'Triage new issues.',
        target: 'project-chat',
        agentId: 'claude',
        skipPermissions: true,
        closeIfUnchanged: true,
        enabled: true,
      },
      undefined,
      at(8),
    );
    expect(saved).toMatchObject({
      target: 'project-chat',
      skipPermissions: false,
      closeIfUnchanged: false,
      confirmed: scheduleFingerprint({ ...saved }),
    });
    // Back to a task: the target goes, and the run must be confirmed again.
    const back = { ...saved, target: undefined, enabled: true };
    expect(needsScheduleConfirmation(saved, back)).toBe(true);
    expect(saveSchedule('proj', back, saved.id, at(8))).not.toHaveProperty('target');
  });
});
