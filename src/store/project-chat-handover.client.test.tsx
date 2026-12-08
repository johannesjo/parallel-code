import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { produce } from 'solid-js/store';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { setStore, store } from './core';
import {
  handOverBlocker,
  handTaskToProjectChat,
  handedToProjectChat,
  takeTaskBack,
} from './project-chat-handover';
import {
  REPORT_GATHER_MS,
  reportToProjectChat,
  startProjectChatReports,
  taskReport,
} from './project-chat-reports';
import type { Task } from './types';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(async () => ({})), Channel: vi.fn() }));
vi.mock('./persistence', () => ({ saveState: vi.fn(async () => {}) }));
vi.mock('./projects', async () => {
  const { store } = await import('./core');
  return { isPlannableProject: (id: string) => store.projects.some((p) => p.id === id) };
});
vi.mock('../components/task-board-lanes', () => ({
  boardTaskState: () => 'idle',
  boardLaneOf: () => 'working',
  boardLaneTitle: () => 'Working',
}));

const CHAT = 'kanban-agent-proj';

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

const staged = () => store.projects[0]?.projectChatReports?.reports ?? [];
let stop: (() => void) | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(invoke).mockReset().mockResolvedValue({});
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
        mine: task('mine'),
        owned: task('owned', { createdByTaskId: CHAT }),
        sub: task('sub', { coordinatedBy: 'mine' }),
        [CHAT]: task(CHAT, { gitIsolation: 'none' }),
      };
    }),
  );
});

afterEach(() => {
  stop?.();
  stop = undefined;
  vi.useRealTimers();
});

describe('handing a task to Project chat', () => {
  it('records the hand-over in the main process first, then follows it and reports it', async () => {
    stop = startProjectChatReports();
    await handTaskToProjectChat('mine');
    expect(invoke).toHaveBeenCalledWith(IPC.DelegationRequest, {
      action: 'handOver',
      taskId: 'mine',
      to: CHAT,
    });
    expect(store.tasks.mine?.handedToTaskId).toBe(CHAT);
    expect(handedToProjectChat(store.tasks.mine as Task)).toBe(true);
    // A turn ending meanwhile is reported apart from the hand-over, not in its place.
    reportToProjectChat('proj', taskReport(store.tasks.mine as Task, 'turn-done'));
    vi.advanceTimersByTime(REPORT_GATHER_MS);
    expect(staged().map((report) => [report.key, report.event])).toEqual([
      ['handover:mine', 'handed-over'],
      ['task:mine', 'turn-done'],
    ]);
  });

  it('refuses sub-tasks, page agents and tasks it already follows, asking nothing of the main process', async () => {
    expect(handOverBlocker(store.tasks.sub as Task)).toBe('A sub-task belongs to its parent task.');
    expect(handOverBlocker(store.tasks[CHAT] as Task)).toBe('A page agent cannot be handed over.');
    expect(handOverBlocker(store.tasks.owned as Task)).toBe(
      'Project chat already follows this task.',
    );
    await expect(handTaskToProjectChat('owned')).rejects.toThrow('already follows');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('refuses a task whose project has no Project chat', () => {
    setStore('projects', []);
    expect(handOverBlocker(store.tasks.mine as Task)).toBe('This project has no Project chat.');
  });

  it('changes nothing when the main process refuses', async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error('Task unavailable or closing'));
    await expect(handTaskToProjectChat('mine')).rejects.toThrow('closing');
    expect(store.tasks.mine?.handedToTaskId).toBeUndefined();
    vi.advanceTimersByTime(REPORT_GATHER_MS);
    expect(staged()).toEqual([]);
  });

  it('takes a handed task back, saying so to Project chat', async () => {
    setStore('tasks', 'mine', 'handedToTaskId', CHAT);
    await takeTaskBack('mine');
    expect(invoke).toHaveBeenCalledWith(IPC.DelegationRequest, {
      action: 'handOver',
      taskId: 'mine',
      to: null,
    });
    expect(store.tasks.mine?.handedToTaskId).toBeUndefined();
    vi.advanceTimersByTime(REPORT_GATHER_MS);
    expect(staged()).toEqual([
      expect.objectContaining({ key: 'handover:mine', event: 'taken-back' }),
    ]);
  });

  it('cannot take back a task Project chat started itself', async () => {
    await takeTaskBack('owned');
    expect(invoke).not.toHaveBeenCalled();
    expect(store.tasks.owned?.createdByTaskId).toBe(CHAT);
  });
});
