import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { produce } from 'solid-js/store';
import type { AgentDef } from '../ipc/types';
import type { TaskReport } from '../lib/project-chat-outbox';
import { setStore, store } from './core';
import { freshProjectChatBlocker, startFreshProjectChat } from './project-chat-fresh';
import { resetProjectChatSendState } from './project-chat-send';
import type { Agent, Task } from './types';

const mocks = vi.hoisted(() => ({
  restart: vi.fn(),
  save: vi.fn(async () => {}),
  delivering: vi.fn(() => false),
}));
vi.mock('../lib/ipc', () => ({ invoke: vi.fn(), Channel: vi.fn() }));
vi.mock('./agents', () => ({ restartAgent: mocks.restart }));
vi.mock('./persistence', () => ({ saveState: mocks.save }));
vi.mock('./tasks', () => ({ sendPrompt: vi.fn(), setPrefillPrompt: vi.fn() }));
vi.mock('./project-chat-send', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./project-chat-send')>()),
  projectChatDelivering: mocks.delivering,
}));
vi.mock('./created-tasks', () => ({
  createdTaskDetails: (_coordinator: string, ids: string[]) =>
    ids.map((taskId) => ({
      taskId,
      name: `Task ${taskId}`,
      lane: 'Working',
      state: 'working',
      finishRequestPending: false,
    })),
}));

const CHAT = 'kanban-agent-proj';
const claude = { id: 'claude', name: 'Claude', command: 'claude', args: [] } as unknown as AgentDef;

function task(id: string, fields: Partial<Task> = {}): Task {
  return {
    id,
    name: `Task ${id}`,
    projectId: 'proj',
    gitIsolation: 'worktree',
    branchName: `task/${id}`,
    worktreePath: `/repo/.worktrees/${id}`,
    agentIds: [],
    shellAgentIds: [],
    notes: '',
    lastPrompt: '',
    ...fields,
  } as Task;
}

const report = (taskId: string, event: TaskReport['event']): TaskReport => ({
  key: `task:${taskId}`,
  taskId,
  name: `Task ${taskId}`,
  event,
  at: '2026-12-08T10:00:00.000Z',
});

function setup(chat: Partial<Task> = {}) {
  setStore(
    produce((s) => {
      s.projects = [{ id: 'proj', name: 'Acme', path: '/repo', color: '#fff' }];
      s.tasks = {
        [CHAT]: task(CHAT, {
          gitIsolation: 'none',
          agentIds: [CHAT],
          promptedAgentIds: [CHAT],
          ...chat,
        }),
        owned: task('owned', { createdByTaskId: CHAT }),
        handed: task('handed', { handedToTaskId: CHAT }),
        closing: task('closing', { createdByTaskId: CHAT, closingStatus: 'closing' }),
        mine: task('mine'),
      };
      s.agents = {
        [CHAT]: {
          id: CHAT,
          taskId: CHAT,
          def: claude,
          resumed: false,
          status: 'running',
          exitCode: null,
          signal: null,
          lastOutput: [],
          generation: 0,
        } as Agent,
      };
    }),
  );
}

beforeEach(() => {
  mocks.restart.mockReset();
  mocks.save.mockClear();
  mocks.delivering.mockReset().mockReturnValue(false);
  setup();
});

afterEach(() => resetProjectChatSendState());

describe('freshProjectChatBlocker', () => {
  it('allows a start with nothing waiting at the prompt box', () => {
    expect(freshProjectChatBlocker('proj')).toBeNull();
  });

  it('refuses before Project chat has started', () => {
    setStore('tasks', CHAT, undefined as unknown as Task);
    expect(freshProjectChatBlocker('proj')).toBe('Project chat has not started yet.');
  });

  it('refuses what the new session’s first prompt would wait behind', () => {
    setup({ initialPrompt: 'Plan the release' });
    expect(freshProjectChatBlocker('proj')).toMatch(/still waiting to be sent/);
    setup({ terminalInputPending: true });
    expect(freshProjectChatBlocker('proj')).toMatch(/typed into the agent/);
    setup({ promptDraft: 'half a thought' });
    expect(freshProjectChatBlocker('proj')).toMatch(/text in the prompt box/);
    setup({ prefillPrompt: 'Plan a goal: ' });
    expect(freshProjectChatBlocker('proj')).toMatch(/text in the prompt box/);
  });

  it('refuses while a message is being written to Project chat', () => {
    mocks.delivering.mockReturnValue(true);
    expect(freshProjectChatBlocker('proj')).toMatch(/being sent to Project chat/);
  });
});

describe('startFreshProjectChat', () => {
  it('restarts Project chat without its conversation, with the brief as its first prompt', () => {
    expect(startFreshProjectChat('proj')).toBeNull();
    expect(mocks.restart).toHaveBeenCalledWith(CHAT, false);
    const chat = store.tasks[CHAT];
    expect(chat?.initialPrompt).toMatch(/^The user started this Project chat session fresh/);
    // Only the open tasks it follows.
    expect(chat?.initialPrompt).toContain('“Task owned” (task owned), Working, working.\n');
    expect(chat?.initialPrompt).toContain(
      '“Task handed” (task handed), Working, working. The user handed it to you.',
    );
    expect(chat?.initialPrompt).not.toContain('Task closing');
    expect(chat?.initialPrompt).not.toContain('Task mine');
    // Not prompted yet, so the brief carries the memory as a first prompt does.
    expect(chat?.promptedAgentIds).toBeUndefined();
    expect(mocks.save).toHaveBeenCalled();
  });

  it('lists what it asked for that has not started in the brief, not what was answered', () => {
    const proposal = (
      id: string,
      status: 'pending' | 'dismissed',
      title: string,
      queuedAt?: number,
    ) => ({
      id,
      title,
      tldr: '',
      prompt: status === 'pending' ? 'Do it' : '',
      createdAt: 1,
      status,
      requestId: `r-${id}`,
      ...(queuedAt !== undefined && { queuedAt }),
    });
    setup({
      taskSuggestions: [
        proposal('suggestion_00000001', 'pending', 'Fix auth'),
        proposal('suggestion_00000002', 'dismissed', 'Drop the cache'),
        proposal('suggestion_00000003', 'pending', 'Signup form', 9),
        proposal('suggestion_00000004', 'pending', 'Retry logic', 5),
      ],
    });
    expect(startFreshProjectChat('proj')).toBeNull();
    const brief = store.tasks[CHAT]?.initialPrompt ?? '';
    const [proposed, queued] = brief.split('Tasks that wait in line');
    expect(proposed).toContain('Do not propose them again');
    expect(proposed).toContain('- “Fix auth”.');
    expect(queued).toContain('- “Retry logic”.\n- “Signup form”.');
    expect(queued).not.toContain('Fix auth');
    expect(brief).not.toContain('Drop the cache');
  });

  it('lists the schedules it proposed that still wait in the brief, not the user’s own', () => {
    const schedule = (id: string, name: string, proposed: boolean) => ({
      id,
      name,
      preset: { kind: 'daily', time: '09:00' } as const,
      prompt: 'Look at new issues.',
      agentId: 'claude',
      skipPermissions: false,
      closeIfUnchanged: false,
      enabled: !proposed,
      activeSince: '2026-12-08T10:00:00.000Z',
      ...(proposed && { proposed: true as const }),
    });
    setStore('projects', 0, 'schedules', [
      schedule('sched_00000001', 'Triage', true),
      schedule('sched_00000002', 'Release notes', false),
    ]);
    expect(startFreshProjectChat('proj')).toBeNull();
    const brief = store.tasks[CHAT]?.initialPrompt ?? '';
    expect(brief).toContain('- “Triage”, Every day at 09:00.');
    expect(brief).not.toContain('Release notes');
  });

  it('puts the reports it had not seen into the brief, keeping scheduled prompts queued', () => {
    setStore('projects', 0, {
      projectChatOutbox: [
        {
          id: 'r1',
          kind: 'reports',
          reports: [report('owned', 'turn-done')],
          createdAt: '2026-12-08T10:00:00.000Z',
        },
        {
          id: 's1',
          kind: 'schedule',
          scheduleId: 'daily',
          name: 'Daily',
          text: 'Check the board',
          createdAt: '2026-12-08T10:00:00.000Z',
        },
      ],
      projectChatReports: {
        reports: [report('owned', 'waiting'), report('gone', 'exited')],
        createdAt: '2026-12-08T10:01:00.000Z',
      },
    });
    startFreshProjectChat('proj');
    const brief = store.tasks[CHAT]?.initialPrompt ?? '';
    // The staged report is newer than the one that waited, and replaces it.
    expect(brief).toContain('“Task owned” is waiting for an answer from the user;');
    expect(brief).not.toContain('finished a turn');
    expect(brief).toContain('“Task gone”: its agent exited.');
    expect(store.projects[0]?.projectChatReports).toBeUndefined();
    expect(store.projects[0]?.projectChatOutbox?.map((item) => item.id)).toEqual(['s1']);
  });

  it('words the carried reports by the project’s setting for answering routine questions', () => {
    setStore('projects', 0, {
      projectChat: { answerTaskQuestions: true },
      projectChatReports: {
        reports: [report('owned', 'waiting')],
        createdAt: '2026-12-08T10:01:00.000Z',
      },
    });
    startFreshProjectChat('proj');
    expect(store.tasks[CHAT]?.initialPrompt).toContain('Never answer it yourself');
  });

  it('changes nothing when refused', () => {
    setup({ promptDraft: 'half a thought' });
    expect(startFreshProjectChat('proj')).toMatch(/text in the prompt box/);
    expect(mocks.restart).not.toHaveBeenCalled();
    expect(store.tasks[CHAT]?.initialPrompt).toBeUndefined();
  });
});
