import { expect, it } from 'vitest';
import { isThreadOf } from './agent-threads';

const CHAT = 'kanban-agent-p1';

it('counts a subtask as its coordinator’s thread', () => {
  expect(isThreadOf('task-a', { coordinatedBy: 'task-a' })).toBe(true);
});

it('counts tasks Project chat created or was handed as its threads', () => {
  expect(isThreadOf(CHAT, { createdByTaskId: CHAT })).toBe(true);
  expect(isThreadOf(CHAT, { handedToTaskId: CHAT })).toBe(true);
});

it('leaves an ordinary task’s independent tasks out, as its Subtasks list always has', () => {
  expect(isThreadOf('task-a', { createdByTaskId: 'task-a' })).toBe(false);
});
