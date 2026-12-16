import { expect, it } from 'vitest';
import { parseCreatedTaskDetails } from './created-tasks.js';
import { coordinatorFollows } from './project-page-agents.js';

it('keeps well-formed details for the asked tasks only', () => {
  const good = {
    taskId: 'a',
    name: 'Fix auth',
    lane: 'Working',
    state: 'working',
    prUrl: 'https://github.com/acme/app/pull/1',
    finishRequestPending: true,
  };
  expect(
    parseCreatedTaskDetails(
      [
        good,
        { ...good, taskId: 'not-asked' },
        { ...good, taskId: 'b', state: 'sleeping' },
        { ...good, taskId: 'c', prUrl: 'javascript:alert(1)', finishRequestPending: 'yes' },
        null,
        'junk',
      ],
      ['a', 'b', 'c'],
    ),
  ).toEqual([
    good,
    {
      taskId: 'c',
      name: 'Fix auth',
      lane: 'Working',
      state: 'working',
      finishRequestPending: false,
    },
  ]);
  expect(parseCreatedTaskDetails({ not: 'a list' }, ['a'])).toEqual([]);
});

it('follows only tasks the Kanban agent itself created', () => {
  expect(coordinatorFollows('kanban-agent-p', { createdByTaskId: 'kanban-agent-p' })).toBe(true);
  expect(coordinatorFollows('kanban-agent-p', { createdByTaskId: 'kanban-agent-q' })).toBe(false);
  expect(coordinatorFollows('gh-agent-p', { createdByTaskId: 'gh-agent-p' })).toBe(false);
  expect(coordinatorFollows('kanban-agent-p', {})).toBe(false);
});
