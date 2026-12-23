import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  cardTaskState: vi.fn((task: { id: string }) => (task.id === 't1' ? 'active' : 'needs_input')),
  isAgentIdle: vi.fn((agentId: string) => agentId !== 'busy'),
  mostPressingAttention: vi.fn((taskId: string) =>
    taskId === 't2' ? { kind: 'question', label: 'Approve request', since: 7 } : undefined,
  ),
  agentBackgroundWork: vi.fn((agentId: string) =>
    agentId === 'busy' || agentId === 'gone'
      ? [{ id: 's1', kind: 'subagent', since: 5, extra: 'never shown' }]
      : [],
  ),
}));
vi.mock('../store/agent-background-work', () => ({
  agentBackgroundWork: mocks.agentBackgroundWork,
}));
vi.mock('../components/board/task-state', () => ({ cardTaskState: mocks.cardTaskState }));
vi.mock('../store/taskStatus', () => ({ isAgentIdle: mocks.isAgentIdle }));
vi.mock('../store/sidebar-attention', () => ({
  mostPressingAttention: mocks.mostPressingAttention,
}));

import { setStore } from '../store/core';
import { liveVizSnapshot } from './live-snapshot';

const agent = (id: string, status: 'running' | 'exited') => ({
  id,
  status,
  def: { name: id === 'busy' ? 'Claude Code' : 'Codex CLI' },
});

beforeEach(() => {
  setStore({
    projects: [{ id: 'p1', name: 'Shop', path: '/shop', color: '#ffd27a' }],
    // A terminal sits in the sidebar between the two tasks.
    taskOrder: ['t1', 'terminal-1', 't2'],
    tasks: {
      t1: { id: 't1', name: 'Fix login', projectId: 'p1', agentIds: ['busy', 'waiting'] },
      t2: { id: 't2', name: 'Add tests', projectId: 'p1', agentIds: ['gone', 'never-started'] },
    },
    agents: {
      busy: agent('busy', 'running'),
      waiting: agent('waiting', 'running'),
      gone: agent('gone', 'exited'),
    },
  } as never);
});

describe('what a visualization is told about the running app', () => {
  it('lists the open tasks in sidebar order and leaves terminals out', () => {
    expect(liveVizSnapshot().tasks.map(({ id, name, status }) => ({ id, name, status }))).toEqual([
      { id: 't1', name: 'Fix login', status: 'working' },
      { id: 't2', name: 'Add tests', status: 'needs-you' },
    ]);
  });

  it('says of each agent whether it is working, idle or has exited', () => {
    const [first, second] = liveVizSnapshot().tasks;
    expect(first.agents).toEqual([
      {
        id: 'busy',
        name: 'Claude Code',
        status: 'working',
        work: [{ id: 's1', kind: 'subagent', since: 5 }],
      },
      { id: 'waiting', name: 'Codex CLI', status: 'idle' },
    ]);
    // An agent that has exited is not idle, whatever its last activity was, and runs
    // nothing, whatever work it last reported; one the app holds nothing about is left out.
    expect(second.agents).toEqual([{ id: 'gone', name: 'Codex CLI', status: 'exited' }]);
  });

  it('gives the lines each branch changed, and nothing while they are unknown', () => {
    setStore('taskGitStatus', {
      t1: { lines_added: 12, lines_removed: 3, has_committed_changes: true },
      // Counting failed: the status is there, the numbers are not.
      t2: { has_committed_changes: false },
    } as never);
    const [first, second] = liveVizSnapshot().tasks;
    expect(first.lines).toEqual({ added: 12, removed: 3 });
    expect(second).not.toHaveProperty('lines');
  });

  it('says why a task waits on the user, as the Needs you list does', () => {
    expect(liveVizSnapshot().tasks.map((task) => task.attention)).toEqual([
      undefined,
      { kind: 'question', label: 'Approve request', since: 7 },
    ]);
  });

  it('names the projects without their place on disk', () => {
    expect(liveVizSnapshot().projects).toEqual([{ id: 'p1', name: 'Shop', color: '#ffd27a' }]);
  });
});
