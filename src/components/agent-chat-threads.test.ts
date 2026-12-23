import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn() }));

import type { ChatItem } from '../../electron/shared/agent-chat-types';
import { setStore } from '../store/core';
import { agentThreads } from '../store/agent-threads';
import type { Task } from '../store/types';
import { chatThreadsIn } from './agent-chat-threads';

const CHAT = 'kanban-agent-p1';

function task(id: string, extra: Partial<Task> = {}): Task {
  return {
    id,
    name: `Name of ${id}`,
    projectId: 'p1',
    agentIds: [],
    shellAgentIds: [],
    ...extra,
  } as unknown as Task;
}

function createTaskCall(label: string, text: string): ChatItem {
  return {
    id: label + text,
    kind: 'tool',
    text,
    activity: { type: 'tool', label, status: 'completed' },
  };
}

beforeEach(() => {
  setStore('tasks', {
    created: task('created', { createdByTaskId: CHAT }),
    handed: task('handed', { handedToTaskId: CHAT }),
    sub: task('sub', { coordinatedBy: CHAT }),
    archived: task('archived', { createdByTaskId: CHAT, collapsed: true }),
    other: task('other'),
  });
  setStore('taskOrder', ['other', 'sub', 'created', 'handed']);
});

it("lists an agent's open subtasks, created tasks and handed tasks in board order", () => {
  expect(agentThreads(CHAT).map((t) => t.id)).toEqual(['sub', 'created', 'handed']);
});

it('links the task a create_task call returned, by the ID in its result', () => {
  const call = createTaskCall('mcp__parallel-code__create_task', '{\n  "id": "created"\n}');
  expect(chatThreadsIn(CHAT, [call]).map((t) => [t.taskId, t.name])).toEqual([
    ['created', 'Name of created'],
  ]);
});

it('links nothing for other tools that mention a task', () => {
  const call = createTaskCall('mcp__parallel-code__get_task_status', '"id": "created"');
  expect(chatThreadsIn(CHAT, [call])).toEqual([]);
});

it('links a proposal once started and routes follow-ups to the recipient, ignoring prompt text', () => {
  const proposal = createTaskCall('parallel-code / create_task', 'completed\n\n{"proposalId":"p"}');
  expect(chatThreadsIn(CHAT, [proposal])).toEqual([]);
  setStore(
    'tasks',
    CHAT,
    task(CHAT, {
      taskSuggestions: [
        {
          id: 'p',
          title: 'A',
          tldr: 'A',
          prompt: 'A',
          createdAt: 0,
          status: 'started',
          startedTaskId: 'created',
        },
      ],
    }),
  );
  const followup = createTaskCall(
    'mcp__parallel-code__send_agent_prompt',
    'Mention sub\n\n{"taskId":"handed"}',
  );
  expect(chatThreadsIn(CHAT, [proposal, followup]).map((t) => t.taskId)).toEqual([
    'created',
    'handed',
  ]);
});
