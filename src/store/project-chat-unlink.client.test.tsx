import { Show } from 'solid-js';
import { produce } from 'solid-js/store';
import { render } from 'solid-js/web';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import { GitHubAgentPane } from '../components/GitHubAgentPane';
import { invoke } from '../lib/ipc';
import type { ProjectSchedule } from '../lib/schedules';
import { loadAgents } from './agents';
import {
  boardChatOpen,
  boardChatProjectId,
  openBoardChat,
  resetBoardChatState,
  toggleBoardChat,
} from './board-chat';
import { setStore, store } from './core';
import { projectChatOpenOnPlan, setProjectChatClosed } from './project-chat';
import { projectChatEnding, projectChatKeptRunning } from './project-chat-host';
import {
  failureInHand,
  REPORT_GATHER_MS,
  reportToProjectChat,
  startProjectChatReports,
} from './project-chat-reports';
import { unlinkProjectChat } from './project-chat-unlink';
import { askForProjectChat, hasProjectChat, resetProjectPageChat } from './project-page-chat';
import { computeSidebarTree } from './sidebar-tree';
import type { Task } from './types';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(), fireAndForget: vi.fn(), Channel: vi.fn() }));

const CHAT = 'kanban-agent-proj';
const codex = {
  id: 'codex',
  name: 'Codex',
  command: 'codex',
  args: [],
  resume_args: [],
  skip_permissions_args: [],
  description: '',
};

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
  };
}

function schedule(id: string, fields: Partial<ProjectSchedule> = {}): ProjectSchedule {
  return {
    id,
    name: id,
    preset: { kind: 'daily', time: '08:30' },
    prompt: 'Look at new issues.',
    agentId: 'codex',
    skipPermissions: false,
    closeIfUnchanged: false,
    enabled: true,
    activeSince: '2026-12-08T10:00:00.000Z',
    ...fields,
  } as ProjectSchedule;
}

const failed = (taskId: string) => ({
  key: `task:${taskId}`,
  taskId,
  name: `Task ${taskId}`,
  event: 'failed' as const,
  at: '2026-12-08T10:00:00.000Z',
});
const sidebarProjects = () => computeSidebarTree().projects.map((entry) => entry.project.id);

beforeEach(() => {
  vi.mocked(invoke).mockImplementation(async (channel) =>
    channel === IPC.ListAgents ? [codex] : undefined,
  );
  setStore(
    produce((s) => {
      s.projects = [
        { id: 'proj', name: 'Acme', path: '/repo', color: '#fff' },
        { id: 'other', name: 'Other', path: '/other', color: '#fff' },
      ];
      s.tasks = {
        [CHAT]: task(CHAT, { gitIsolation: 'none', agentIds: [CHAT] }),
        'kanban-agent-other': task('kanban-agent-other', { projectId: 'other' }),
      };
      s.agents = {
        [CHAT]: { id: CHAT, taskId: CHAT, def: codex, status: 'running', generation: 0 } as never,
      };
      s.taskOrder = [];
      s.collapsedTaskOrder = [];
      s.lastProjectId = 'other';
      s.sidebarHidesIdleProjects = true;
      s.boardView = false;
      s.kanbanProjectId = null;
    }),
  );
});

afterEach(() => {
  resetBoardChatState();
  resetProjectPageChat();
  setStore({ projects: [], tasks: {}, agents: {}, boardView: false, lastProjectId: null });
  vi.useRealTimers();
  vi.clearAllMocks();
});

it('stops the agent and lets the sidebar hide the project', async () => {
  expect(sidebarProjects()).toEqual(['proj', 'other']);
  expect(projectChatKeptRunning('proj')).toBe(true);
  const keptWhileKilled: boolean[] = [];
  vi.mocked(invoke).mockImplementation(async (channel) => {
    if (channel === IPC.KillAgent) keptWhileKilled.push(projectChatKeptRunning('proj'));
  });

  await unlinkProjectChat('proj');

  // Already let go, so the exit does not restart it.
  expect(keptWhileKilled).toEqual([false]);
  // A chat started again later is kept running as before.
  expect(projectChatEnding('proj')).toBe(false);

  expect(invoke).toHaveBeenCalledWith(IPC.KillAgent, { agentId: CHAT });
  expect(invoke).toHaveBeenCalledWith(IPC.DelegationRequest, {
    action: 'unregister',
    taskId: CHAT,
  });
  expect(store.tasks[CHAT]).toBeUndefined();
  expect(store.agents[CHAT]).toBeUndefined();
  expect(projectChatKeptRunning('proj')).toBe(false);
  expect(sidebarProjects()).toEqual(['other']);
  expect(store.tasks['kanban-agent-other']).toBeDefined();
});

it('forgets a chat that was asked for but has not started', async () => {
  setStore('tasks', CHAT, undefined as never);
  askForProjectChat('proj');
  await unlinkProjectChat('proj');
  expect(hasProjectChat('proj')).toBe(false);
});

it('is not started again by an open Plan, and opening the chat there starts it anew', async () => {
  await loadAgents();
  const pane = { open: () => projectChatOpenOnPlan('proj'), setOpen: vi.fn() };
  const root = document.createElement('div');
  const dispose = render(
    () => (
      <Show when={pane.open()}>
        <GitHubAgentPane project={store.projects[0]} agentPane={pane} taskId={CHAT} body={<p />} />
      </Show>
    ),
    root,
  );
  expect(root.querySelector('aside')).not.toBeNull();

  await unlinkProjectChat('proj');
  expect(root.querySelector('aside')).toBeNull();
  expect(store.tasks[CHAT]).toBeUndefined();

  setProjectChatClosed('proj', false);
  expect(store.tasks[CHAT]).toBeDefined();
  dispose();
});

it('keeps its unanswered proposals as ideas on the Board', async () => {
  setStore('tasks', CHAT, 'taskSuggestions', [
    { id: 's1', title: 'Fix login', prompt: 'Fix it.', status: 'pending' } as never,
  ]);
  await unlinkProjectChat('proj');
  expect(store.taskIdeas.map((idea) => [idea.id, idea.projectId])).toEqual([['s1', 'proj']]);
  setStore('taskIdeas', []);
});

it("closes the Board's panel only where it shows this chat", async () => {
  setStore('boardView', true);
  openBoardChat('other');
  await unlinkProjectChat('proj');
  expect(boardChatOpen()).toBe(true);

  await unlinkProjectChat('other');
  expect(boardChatOpen()).toBe(false);
});

it("leaves the Board's shortcut to a project that still has a chat", async () => {
  setStore('boardView', true);
  // Picked last, and first in the list: either would bring the unlinked chat back.
  openBoardChat('proj');
  await unlinkProjectChat('proj');

  toggleBoardChat();
  expect(boardChatProjectId()).toBe('other');
  expect(hasProjectChat('proj')).toBe(false);
});

it('drops what waits for the chat and turns off only the schedules that prompt it', async () => {
  vi.useFakeTimers();
  const stop = startProjectChatReports();
  setStore('tasks', 'owned', task('owned', { createdByTaskId: CHAT }));
  setStore('projects', 0, {
    projectChatOutbox: [
      { id: 'm1', kind: 'typed', text: 'Hello', createdAt: '2026-12-08T10:00:00.000Z' },
    ],
    projectChatReports: { reports: [failed('owned')], createdAt: '2026-12-08T10:00:00.000Z' },
    schedules: [schedule('chat', { target: 'project-chat' }), schedule('task')],
  });
  reportToProjectChat('proj', failed('owned'));
  expect(failureInHand('owned')).toBe(true);

  await unlinkProjectChat('proj');
  await vi.advanceTimersByTimeAsync(REPORT_GATHER_MS);

  expect(store.projects[0].projectChatOutbox).toBeUndefined();
  expect(store.projects[0].projectChatReports).toBeUndefined();
  expect(failureInHand('owned')).toBe(false);
  expect(store.projects[0].schedules?.map((s) => [s.id, s.enabled])).toEqual([
    ['chat', false],
    ['task', true],
  ]);
  expect(store.tasks.owned).toBeDefined();
  stop();
});

it('takes back the tasks handed to it, and still unlinks when that fails', async () => {
  setStore('tasks', 'handed', task('handed', { handedToTaskId: CHAT }));
  await unlinkProjectChat('proj');
  expect(invoke).toHaveBeenCalledWith(IPC.DelegationRequest, {
    action: 'handOver',
    taskId: 'handed',
    to: null,
  });
  expect(store.tasks.handed.handedToTaskId).toBeUndefined();

  setStore('tasks', CHAT, task(CHAT, { gitIsolation: 'none', agentIds: [CHAT] }));
  setStore('tasks', 'handed', 'handedToTaskId', CHAT);
  vi.mocked(invoke).mockRejectedValue(new Error('Task unavailable'));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await unlinkProjectChat('proj');
  expect(store.tasks[CHAT]).toBeUndefined();
});
