import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore, produce } from 'solid-js/store';
import type { CardTaskState } from '../components/board/task-state';
import { setStore, store } from './core';
import { removePrChecks, setPrChecks, type PrChecksState } from './pr-checks-state';
import { setPrFollowUp } from './pr-follow-up';
import {
  dismissStagedReports,
  editStagedReports,
  failureInHand,
  REPORT_GATHER_MS,
  reportEvent,
  ROUTINE_REPORT_HOLD_MS,
  sendStagedReports,
  startProjectChatReports,
} from './project-chat-reports';
import { resetProjectChatSendState } from './project-chat-send';
import { clearAgentActivity, markAgentBusy } from './taskStatus';
import type { Task } from './types';
import { PROJECT_CHAT_OUTBOX_LIMITS, type ProjectChatOutboxItem } from '../lib/project-chat-outbox';

const states = vi.hoisted(() => ({ get: (_id: string): string => 'idle' }));
const lastMessage = vi.hoisted(() => ({ text: '', isReply: false }));
vi.mock('./agent-message', () => ({ latestAgentMessage: () => lastMessage }));
vi.mock('../lib/ipc', () => ({ invoke: vi.fn(), Channel: vi.fn() }));
vi.mock('../components/task-board-lanes', () => ({
  boardTaskState: (task: { id: string }) => states.get(task.id),
  boardLaneOf: () => 'working',
  boardLaneTitle: () => 'Working',
}));

const CHAT = 'kanban-agent-proj';
const [cardStates, setCardStates] = createStore<Record<string, CardTaskState>>({});
// Read inside the watcher's effect, which tracks it there.
// eslint-disable-next-line solid/reactivity
states.get = (id) => cardStates[id] ?? 'idle';

function task(id: string, fields: Partial<Task> = {}): Task {
  return {
    id,
    name: `Task ${id}`,
    projectId: 'proj',
    branchName: `task/${id}`,
    worktreePath: `/repo/.worktrees/${id}`,
    agentIds: [],
    shellAgentIds: [],
    notes: '',
    lastPrompt: '',
    gitIsolation: 'worktree',
    createdByTaskId: CHAT,
    ...fields,
  } as Task;
}

const staged = () => store.projects[0]?.projectChatReports;
/** As many of the app's own items as the outbox keeps. */
const fullOutbox = (): ProjectChatOutboxItem[] =>
  Array.from({ length: PROJECT_CHAT_OUTBOX_LIMITS.items }, (_, i) => ({
    id: `schedule-${i}`,
    kind: 'schedule' as const,
    scheduleId: 'sched_00000001',
    name: `Check ${i}`,
    text: 'Check.',
    createdAt: '2026-12-08T10:00:00.000Z',
  }));
const outbox = () => store.projects[0]?.projectChatOutbox ?? [];
let stop: (() => void) | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(lastMessage, { text: '', isReply: false });
  setCardStates({ owned: 'active', other: 'active' });
  setStore(
    produce((s) => {
      // Automatic sending is on by default; these tests stage, so it starts off.
      s.projects = [
        {
          id: 'proj',
          name: 'Acme',
          path: '/repo',
          color: '#fff',
          projectChat: { autoSendReports: false },
        },
      ];
      s.tasks = {
        [CHAT]: task(CHAT, { gitIsolation: 'none', createdByTaskId: undefined }),
        owned: task('owned', {
          prUrl: 'https://github.com/acme/app/pull/7',
          finishItems: { items: ['Update the changelog'], publishedAt: 1 },
          completion: {
            id: 'c1',
            completedAt: '2026-12-08T10:00:00.000Z',
            reviewRevision: 0,
            snapshotState: 'clean',
            result: { summary: 'Login works again. Also tidied the tests.' },
          },
        }),
        other: task('other', { createdByTaskId: undefined }),
      };
    }),
  );
  stop = startProjectChatReports();
});

afterEach(() => {
  stop?.();
  removePrChecks('owned');
  removePrChecks('other');
  vi.useRealTimers();
  resetProjectChatSendState();
  setStore(
    produce((s) => {
      s.projects = [];
      s.tasks = {};
    }),
  );
});

describe('reportEvent', () => {
  const read = (
    state: CardTaskState,
    fields: { finishRequestAt?: number; exited?: boolean } = {},
  ) => ({
    state,
    exited: false,
    ...fields,
  });

  it('reports a finished turn only after work', () => {
    expect(reportEvent(read('active'), read('idle'))).toBe('turn-done');
    expect(reportEvent(read('active'), read('ready'))).toBe('turn-done');
    expect(reportEvent(read('idle'), read('ready'))).toBeNull();
  });

  it('reports questions, failures, reviews, exits and Finish requests', () => {
    expect(reportEvent(read('active'), read('needs_input'))).toBe('waiting');
    expect(reportEvent(read('active'), read('error'))).toBe('failed');
    expect(reportEvent(read('idle'), read('review'))).toBe('review');
    expect(reportEvent(read('active'), read('idle', { exited: true }))).toBe('exited');
    expect(reportEvent(read('review'), read('review', { finishRequestAt: 5 }))).toBe(
      'finish-request',
    );
    expect(
      reportEvent(read('review', { finishRequestAt: 5 }), read('review', { finishRequestAt: 5 })),
    ).toBeNull();
  });
});

describe('the watcher', () => {
  it('gathers what happens to followed tasks for 30 seconds, then stages one batch', async () => {
    setCardStates({ owned: 'idle', other: 'idle' });
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS - 1);
    expect(staged()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(staged()?.reports).toEqual([
      {
        key: 'task:owned',
        taskId: 'owned',
        name: 'Task owned',
        lane: 'Working',
        event: 'turn-done',
        at: expect.any(String),
        prUrl: 'https://github.com/acme/app/pull/7',
        summary: 'Login works again.',
        looseEnds: 1,
      },
    ]);
    // Staged for the user, not sent.
    expect(outbox()).toEqual([]);
  });

  it('reports nothing for a project without a chat, and leaves a failure to the user', async () => {
    setStore('tasks', CHAT, undefined as never);
    setCardStates('owned', 'error');
    await vi.advanceTimersByTimeAsync(0);
    expect(failureInHand('owned')).toBe(false);
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    expect(staged()).toBeUndefined();
  });

  it('quotes the agent’s last reply in a finished turn, never a screen snapshot', async () => {
    Object.assign(lastMessage, {
      text: `Fixed the login.\n${'More detail. '.repeat(40)}`,
      isReply: true,
    });
    setCardStates({ owned: 'idle' });
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    const summary = staged()?.reports[0]?.summary ?? '';
    expect(summary).toMatch(/^Fixed the login\. More detail\. .*…$/);
    expect(summary.length).toBeLessThanOrEqual(PROJECT_CHAT_OUTBOX_LIMITS.summary);

    // A screen snapshot is no reply: the completion report's first sentence stays.
    dismissStagedReports('proj');
    Object.assign(lastMessage, { text: '$ npm test', isReply: false });
    setCardStates({ owned: 'active' });
    await vi.advanceTimersByTimeAsync(0);
    setCardStates({ owned: 'idle' });
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    expect(staged()?.reports[0]?.summary).toBe('Login works again.');
  });

  it('keeps the question a finished turn ends with, read from the whole reply', async () => {
    Object.assign(lastMessage, {
      text: `Fixed the login.\n${'More detail. '.repeat(40)}\n\nShould I also update the docs?`,
      isReply: true,
    });
    setCardStates({ owned: 'idle' });
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    // The excerpt quotes the reply's opening; the question is its end.
    expect(staged()?.reports[0]?.summary).not.toContain('docs');
    expect(staged()?.reports[0]?.question).toBe('Should I also update the docs?');
  });

  it('records no question for a task waiting at a prompt, however its last reply ends', async () => {
    Object.assign(lastMessage, { text: 'Run the migration now?', isReply: true });
    setCardStates({ owned: 'needs_input' });
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    expect(staged()?.reports[0]).toMatchObject({ event: 'waiting' });
    expect(staged()?.reports[0]).not.toHaveProperty('question');
  });

  it('lets Project chat answer the question only with the project’s setting on', async () => {
    Object.assign(lastMessage, { text: 'Done. Should I also update the docs?', isReply: true });
    setCardStates({ owned: 'idle' });
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    const reports = staged()?.reports ?? [];
    const question =
      '“Task owned” (Working) finished a turn with a question: “Done. Should I also update the docs?”';
    editStagedReports('proj');
    expect(store.tasks[CHAT]?.prefillPrompt).toContain(question);
    expect(store.tasks[CHAT]?.prefillPrompt).toContain('do not answer it yourself');

    setStore('projects', 0, 'projectChat', { autoSendReports: false, answerTaskQuestions: true });
    setStore('projects', 0, 'projectChatReports', { reports, createdAt: new Date().toISOString() });
    setStore('tasks', CHAT, 'prefillPrompt', undefined);
    editStagedReports('proj');
    expect(store.tasks[CHAT]?.prefillPrompt).toContain(question);
    expect(store.tasks[CHAT]?.prefillPrompt).toContain('Answer it yourself only if');
  });

  // Project chat's own tasks are top-level: they never send a completion report.
  it("carries a top-level task's Bottom line verdict as its report", async () => {
    const verdict = { type: 'line' as const, text: 'Ready to merge. Retries now back off.' };
    setStore('tasks', 'owned', 'completion', undefined);
    setStore('tasks', 'owned', 'cards', { 'bottom-line': { values: { verdict }, at: 1 } });
    setCardStates({ owned: 'idle', other: 'idle' });
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    expect(staged()?.reports[0]?.summary).toBe('Ready to merge. Retries now back off.');
  });

  it('skips a Bottom line published before the task was last prompted', async () => {
    const verdict = { type: 'line' as const, text: 'Ready to merge.' };
    setStore('tasks', 'owned', 'completion', undefined);
    setStore('tasks', 'owned', 'cards', { 'bottom-line': { values: { verdict }, at: 1_000 } });
    setStore('tasks', 'owned', 'lastInputAt', new Date(2_000).toISOString());
    setCardStates({ owned: 'idle', other: 'idle' });
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    expect(staged()?.reports[0]?.summary).toBeUndefined();
  });

  it('says nothing about a task it has only just seen', async () => {
    setStore('tasks', 'fresh', task('fresh'));
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    expect(staged()).toBeUndefined();
  });

  it('keeps the newest state per task and drops a turn the task resumed', async () => {
    setCardStates('owned', 'needs_input');
    await vi.advanceTimersByTimeAsync(1_000);
    setCardStates('owned', 'active');
    await vi.advanceTimersByTimeAsync(1_000);
    setCardStates('owned', 'idle');
    await vi.advanceTimersByTimeAsync(1_000);
    setCardStates('owned', 'active');
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    // Its question and its turn are both over: it works again.
    expect(staged()).toBeUndefined();
  });

  it('merges a newer batch into a staged one', async () => {
    setCardStates('owned', 'idle');
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    setStore('tasks', 'owned', 'finishRequest', {
      headSha: 'abc1234',
      requestedAt: 2,
      closes: [],
      followUps: [],
      userApproved: false,
    });
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    expect(staged()?.reports.map((r) => r.event)).toEqual(['finish-request']);
  });

  it.each([
    // An app restart drops the reply a terminal agent's hooks reported.
    ['can no longer be read', { text: '', isReply: false }],
    // The reply of the selected pane's agent is the one read.
    ['gives way to another pane’s', { text: 'Done. All tests pass.', isReply: true }],
  ])('keeps a staged question whose reply %s', async (_case, reply) => {
    Object.assign(lastMessage, { text: 'Should I also update the docs?', isReply: true });
    setCardStates('owned', 'idle');
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    Object.assign(lastMessage, reply);
    setStore('tasks', 'other', 'createdByTaskId', CHAT);
    setCardStates('other', 'error');
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    expect(staged()?.reports).toMatchObject([
      { event: 'turn-done', question: 'Should I also update the docs?' },
      { event: 'failed' },
    ]);
  });

  it('drops a staged question once the task finishes a later turn without one', async () => {
    Object.assign(lastMessage, { text: 'Should I also update the docs?', isReply: true });
    setCardStates('owned', 'idle');
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    setCardStates('owned', 'active');
    await vi.advanceTimersByTimeAsync(0);
    Object.assign(lastMessage, { text: 'Done. The docs are up to date.', isReply: true });
    setCardStates('owned', 'idle');
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    expect(staged()?.reports.map((r) => r.event)).toEqual(['turn-done']);
    expect(staged()?.reports[0]).not.toHaveProperty('question');
  });

  it('sends batches through the outbox with Send task reports automatically', async () => {
    setCardStates('owned', 'idle');
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    expect(staged()).toBeDefined();
    // Back to the default, which sends automatically.
    setStore('projects', 0, 'projectChat', undefined);
    setCardStates('owned', 'error');
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    // The staged batch went with it: one stream.
    expect(staged()).toBeUndefined();
    expect(outbox()).toMatchObject([{ kind: 'reports', reports: [{ event: 'failed' }] }]);
  });

  it('has a failure in hand until Project chat ends the turn it reads of it in', async () => {
    setStore('projects', 0, 'projectChat', undefined);
    setCardStates('owned', 'idle');
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    expect(failureInHand('owned')).toBe(false);
    setCardStates('owned', 'error');
    await vi.advanceTimersByTimeAsync(0);
    // Gathered with others, then on its way.
    expect(failureInHand('owned')).toBe(true);
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    expect(outbox()).toHaveLength(1);
    expect(failureInHand('owned')).toBe(true);
    // Read: the chat works on it, and once it stops the task is the user's.
    setStore('tasks', CHAT, 'agentIds', ['chat-agent']);
    setStore('agents', 'chat-agent', {
      id: 'chat-agent',
      taskId: CHAT,
      status: 'running',
    } as never);
    markAgentBusy('chat-agent');
    setStore('projects', 0, 'projectChatOutbox', []);
    expect(failureInHand('owned')).toBe(true);
    clearAgentActivity('chat-agent');
    expect(failureInHand('owned')).toBe(false);
  });

  it('holds routine reports in the tray instead of waking Project chat', async () => {
    setStore('projects', 0, 'projectChat', undefined);
    setCardStates('owned', 'idle');
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    expect(staged()?.reports.map((r) => r.event)).toEqual(['turn-done']);
    expect(outbox()).toEqual([]);
    // A decision takes the held report with it.
    setStore('tasks', 'other', 'createdByTaskId', CHAT);
    setCardStates('other', 'error');
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    expect(staged()).toBeUndefined();
    expect(outbox()).toMatchObject([
      { kind: 'reports', reports: [{ event: 'turn-done' }, { event: 'failed' }] },
    ]);
  });

  it('sends held routine reports after 10 minutes if the task is still idle', async () => {
    setStore('projects', 0, 'projectChat', undefined);
    setCardStates('owned', 'idle');
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    await vi.advanceTimersByTimeAsync(10 * 60_000 - 1);
    expect(outbox()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(staged()).toBeUndefined();
    expect(outbox()).toMatchObject([{ kind: 'reports', reports: [{ event: 'turn-done' }] }]);
  });

  it('sends a finished turn’s question at once when Project chat may answer it', async () => {
    Object.assign(lastMessage, { text: 'Done. Should I also update the docs?', isReply: true });
    setStore('projects', 0, 'projectChat', { autoSendReports: true, answerTaskQuestions: true });
    setCardStates('owned', 'idle');
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    expect(staged()).toBeUndefined();
    expect(outbox()).toMatchObject([
      {
        kind: 'reports',
        reports: [{ event: 'turn-done', question: 'Done. Should I also update the docs?' }],
      },
    ]);
  });

  it('sends a finished turn’s question at once for the user to answer with the setting off', async () => {
    Object.assign(lastMessage, { text: 'Done. Should I also update the docs?', isReply: true });
    setStore('projects', 0, 'projectChat', undefined);
    setCardStates('owned', 'idle');
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    expect(staged()).toBeUndefined();
    expect(outbox()).toMatchObject([
      {
        kind: 'reports',
        reports: [{ event: 'turn-done', question: 'Done. Should I also update the docs?' }],
      },
    ]);
  });

  it('holds a finished turn whose reply ends without a question', async () => {
    Object.assign(lastMessage, { text: 'Done. The docs are up to date.', isReply: true });
    setStore('projects', 0, 'projectChat', undefined);
    setCardStates('owned', 'idle');
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    expect(staged()?.reports.map((r) => r.event)).toEqual(['turn-done']);
    expect(outbox()).toEqual([]);
  });

  it('drops held routine reports of a task working again', async () => {
    setStore('projects', 0, 'projectChat', undefined);
    setCardStates('owned', 'idle');
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    setCardStates('owned', 'active');
    await vi.advanceTimersByTimeAsync(ROUTINE_REPORT_HOLD_MS);
    expect(staged()).toBeUndefined();
    expect(outbox()).toEqual([]);
  });

  it('drops a held report of a task working again when a decision goes out', async () => {
    setStore('projects', 0, 'projectChat', undefined);
    setCardStates('owned', 'idle');
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    setCardStates('owned', 'active');
    setStore('tasks', 'other', 'createdByTaskId', CHAT);
    setCardStates('other', 'error');
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    expect(outbox()).toMatchObject([{ kind: 'reports', reports: [{ event: 'failed' }] }]);
    expect(outbox()[0]).toMatchObject({ reports: { length: 1 } });
  });

  it('leaves a held batch for the user once automatic sending is turned off', async () => {
    setStore('projects', 0, 'projectChat', undefined);
    setCardStates('owned', 'idle');
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    setStore('projects', 0, 'projectChat', { autoSendReports: false });
    await vi.advanceTimersByTimeAsync(ROUTINE_REPORT_HOLD_MS);
    expect(staged()?.reports.map((r) => r.event)).toEqual(['turn-done']);
    expect(outbox()).toEqual([]);
  });

  it('holds a staged batch from when automatic sending is turned on', async () => {
    setCardStates('owned', 'idle');
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    setStore('projects', 0, 'projectChat', undefined);
    await vi.advanceTimersByTimeAsync(ROUTINE_REPORT_HOLD_MS);
    expect(outbox()).toMatchObject([{ kind: 'reports', reports: [{ event: 'turn-done' }] }]);
  });

  it('holds a batch the full outbox kept back for another 10 minutes', async () => {
    setStore('projects', 0, { projectChat: undefined, projectChatOutbox: fullOutbox() });
    setCardStates('owned', 'idle');
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS + ROUTINE_REPORT_HOLD_MS);
    expect(staged()?.reports.map((r) => r.event)).toEqual(['turn-done']);
    setStore('projects', 0, 'projectChatOutbox', []);
    await vi.advanceTimersByTimeAsync(ROUTINE_REPORT_HOLD_MS);
    expect(outbox()).toMatchObject([{ kind: 'reports', reports: [{ event: 'turn-done' }] }]);
  });

  it('sends a batch held before a restart once its hold is over', async () => {
    stop?.();
    setStore('projects', 0, {
      projectChat: undefined,
      projectChatReports: {
        reports: [
          { key: 'task:owned', taskId: 'owned', name: 'Task owned', event: 'turn-done', at: '' },
        ],
        createdAt: new Date(Date.now() - ROUTINE_REPORT_HOLD_MS).toISOString(),
      },
    });
    setCardStates('owned', 'idle');
    stop = startProjectChatReports();
    await vi.advanceTimersByTimeAsync(0);
    expect(staged()).toBeUndefined();
    expect(outbox()).toMatchObject([{ kind: 'reports', reports: [{ event: 'turn-done' }] }]);
  });

  it('keeps a batch staged in the tray while the outbox is full', async () => {
    setStore('projects', 0, 'projectChatOutbox', fullOutbox());
    // Back to the default, which sends automatically.
    setStore('projects', 0, 'projectChat', undefined);
    setCardStates('owned', 'error');
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    expect(staged()?.reports.map((r) => r.event)).toEqual(['failed']);
    expect(outbox().every((item) => item.kind === 'schedule')).toBe(true);
  });
});

describe('what a finished turn came to', () => {
  const kept = () => store.tasks.owned?.finishedTurn;
  const prompt = () => setStore('tasks', 'owned', 'lastInputAt', new Date().toISOString());
  /** The task works, then stops in `state`. */
  async function turn(state: CardTaskState = 'idle'): Promise<void> {
    setCardStates({ owned: 'active' });
    await vi.advanceTimersByTimeAsync(1000);
    setCardStates({ owned: state });
    await vi.advanceTimersByTimeAsync(1000);
  }

  beforeEach(() => {
    // A top-level task sends no completion report.
    setStore('tasks', 'owned', 'completion', undefined);
  });

  it('is kept with the task at once, as plain text of the agent’s reply', async () => {
    Object.assign(lastMessage, {
      text: '## Done\n\nRetries now **back off**, see `retry.ts`.',
      isReply: true,
    });
    prompt();
    await turn();
    expect(kept()).toEqual({
      at: expect.any(Number),
      result: 'Retries now back off, see retry.ts.',
    });
  });

  it('is the line the agent published for the user, where it did', async () => {
    Object.assign(lastMessage, { text: 'I changed retry.ts and its tests.', isReply: true });
    prompt();
    await vi.advanceTimersByTimeAsync(1000);
    setStore('tasks', 'owned', 'cards', {
      'tl-dr': {
        at: Date.now(),
        values: { gist: { type: 'line', text: 'Retries back off now; ready to merge.' } },
      },
    });
    await turn('ready');
    expect(kept()?.result).toBe('Retries back off now; ready to merge.');
  });

  it('is kept when the turn ends on a Finish request, and notes a question', async () => {
    Object.assign(lastMessage, {
      text: 'Tags are per project.\n\nShould they be global?',
      isReply: true,
    });
    prompt();
    setCardStates({ owned: 'active' });
    await vi.advanceTimersByTimeAsync(1000);
    setStore(
      produce((s) => {
        s.tasks.owned.finishRequest = {
          closes: [],
          followUps: [],
          userApproved: false,
          headSha: 'abc1234',
          requestedAt: Date.now(),
        };
      }),
    );
    setCardStates({ owned: 'ready' });
    await vi.advanceTimersByTimeAsync(0);
    expect(kept()).toMatchObject({ asks: true });
    // The next turn's result replaces it whole.
    Object.assign(lastMessage, { text: 'Tags are global.' });
    await vi.advanceTimersByTimeAsync(1000);
    prompt();
    await turn('ready');
    expect(kept()).toEqual({ at: expect.any(Number), result: 'Tags are global.' });
  });

  it('is not made up for an agent that only resumed after a restart', async () => {
    Object.assign(lastMessage, { text: 'Retries back off now.', isReply: true });
    // Nobody prompted it since the app started.
    await turn();
    expect(kept()).toBeUndefined();

    const hidden = { at: Date.now(), result: 'Another turn’s result.', hidden: true as const };
    setStore('tasks', 'owned', { finishedTurn: hidden });
    await turn();
    expect(kept()).toEqual(hidden);
  });

  it('follows an agent that goes on by itself only when it says something new', async () => {
    Object.assign(lastMessage, { text: 'The tests still run.', isReply: true });
    prompt();
    await turn();
    setStore('tasks', 'owned', 'finishedTurn', { hidden: true });
    const first = kept();
    await turn();
    expect(kept()).toEqual(first);
    Object.assign(lastMessage, { text: '', isReply: false });
    await turn();
    expect(kept()).toEqual(first);
    Object.assign(lastMessage, { text: 'All tests pass.', isReply: true });
    await turn();
    expect(kept()).toEqual({ at: expect.any(Number), result: 'All tests pass.' });
  });

  it.each(['needs_input', 'error'] as const)('is not kept for a turn that stops on %s', (state) => {
    prompt();
    setCardStates({ owned: 'active' });
    setCardStates({ owned: state });
    expect(kept()).toBeUndefined();
  });

  it('is not kept for a task Project chat does not follow', async () => {
    setStore('tasks', 'other', 'lastInputAt', new Date().toISOString());
    setCardStates({ other: 'active' });
    await vi.advanceTimersByTimeAsync(1000);
    setCardStates({ other: 'idle' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(store.tasks.other?.finishedTurn).toBeUndefined();
  });
});

describe('the staged batch', () => {
  beforeEach(async () => {
    setCardStates('owned', 'idle');
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
  });

  it('Send queues it for Project chat', () => {
    sendStagedReports('proj');
    expect(staged()).toBeUndefined();
    expect(outbox()).toMatchObject([{ kind: 'reports', reports: [{ key: 'task:owned' }] }]);
  });

  it('Send keeps it staged, and says why, while the outbox is full', () => {
    setStore('projects', 0, 'projectChatOutbox', fullOutbox());
    sendStagedReports('proj');
    expect(staged()?.reports.map((r) => r.key)).toEqual(['task:owned']);
    expect(store.notification).toContain('messages already wait for Project chat');
  });

  it('Edit moves it into the prompt box after a draft there', () => {
    setStore('tasks', CHAT, 'promptDraft', 'And then plan the next step.');
    expect(editStagedReports('proj')).toBe(true);
    expect(staged()).toBeUndefined();
    const prefill = store.tasks[CHAT]?.prefillPrompt ?? '';
    expect(prefill.startsWith('And then plan the next step.\n\nTask reports from the app')).toBe(
      true,
    );
    expect(prefill).toContain('“Task owned” (Working) finished a turn and is idle');
  });

  it('Dismiss drops it', () => {
    dismissStagedReports('proj');
    expect(staged()).toBeUndefined();
    expect(outbox()).toEqual([]);
  });
});

describe('a task that can be merged', () => {
  const checks = (over: Partial<PrChecksState>): PrChecksState => ({
    overall: 'success',
    passing: 1,
    pending: 0,
    failing: 0,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    checks: [],
    checkedAt: '2026-12-08T10:00:00.000Z',
    ...over,
  });

  /** GitHub reports the commit, then Babysit notes that it can be merged. */
  function readyAt(headSha: string, taskId = 'owned'): void {
    setPrChecks(taskId, checks({ headSha }));
    const followUp = { sentFeedback: [], rounds: 0, readyHeads: headSha };
    setStore('tasks', taskId, 'prFollowUp', followUp);
  }

  const events = () => staged()?.reports.map((r) => r.event);

  it('is reported beside its other news, once per commit', async () => {
    setCardStates('owned', 'idle');
    readyAt('a');
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    expect(events()?.sort()).toEqual(['pr-ready', 'turn-done']);

    dismissStagedReports('proj');
    setCardStates('owned', 'active');
    setCardStates('owned', 'idle');
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    expect(events()).toEqual(['turn-done']);

    dismissStagedReports('proj');
    readyAt('b');
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    expect(events()).toEqual(['pr-ready']);
  });

  it.each([
    ['is merged', { headSha: 'a', merged: true }],
    ['has a newer commit', { headSha: 'b', overall: 'pending' }],
    ['is asked for changes', { headSha: 'a', reviewDecision: 'CHANGES_REQUESTED' }],
  ] satisfies [string, Partial<PrChecksState>][])(
    'is not reported any more once it %s',
    async (_, over) => {
      readyAt('a');
      setPrChecks('owned', checks(over));
      await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
      expect(staged()).toBeUndefined();
    },
  );

  it('is not reported any more once Babysit takes it back', async () => {
    readyAt('a');
    setPrFollowUp('owned', { readyHeads: undefined });
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    expect(staged()).toBeUndefined();

    setPrFollowUp('owned', { readyHeads: 'a' });
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    expect(events()).toEqual(['pr-ready']);
  });

  it('is not reported any more once the task was merged and closed', async () => {
    setStore('projects', 0, 'projectChat', undefined);
    readyAt('a');
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    expect(events()).toEqual(['pr-ready']);

    setStore(produce((s) => void delete s.tasks.owned));
    await vi.advanceTimersByTimeAsync(ROUTINE_REPORT_HOLD_MS);
    expect(outbox()).toEqual([]);
    expect(staged()).toBeUndefined();
  });

  it.each([
    ['its checks have not loaded since a restart', () => removePrChecks('owned')],
    [
      'its checks run again on the same commit',
      () => setPrChecks('owned', checks({ headSha: 'a', overall: 'pending' })),
    ],
    [
      'GitHub works out anew whether it can merge',
      () => setPrChecks('owned', checks({ headSha: 'a', mergeStateStatus: 'UNKNOWN' })),
    ],
  ])('stays reported while %s', async (_, happens) => {
    setStore('projects', 0, 'projectChat', undefined);
    readyAt('a');
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    happens();
    await vi.advanceTimersByTimeAsync(ROUTINE_REPORT_HOLD_MS);
    expect(outbox()).toMatchObject([{ kind: 'reports', reports: [{ event: 'pr-ready' }] }]);
  });

  it('does not wake Project chat by itself: the user was told', async () => {
    setStore('projects', 0, 'projectChat', undefined);
    readyAt('a');
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    expect(events()).toEqual(['pr-ready']);
    expect(outbox()).toEqual([]);
    await vi.advanceTimersByTimeAsync(ROUTINE_REPORT_HOLD_MS);
    expect(outbox()).toMatchObject([{ kind: 'reports', reports: [{ event: 'pr-ready' }] }]);
  });

  it('is not reported again after a restart, nor when Project chat does not follow it', async () => {
    stop?.();
    readyAt('a');
    stop = startProjectChatReports();
    readyAt('a', 'other');
    await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);
    expect(staged()).toBeUndefined();
  });
});
