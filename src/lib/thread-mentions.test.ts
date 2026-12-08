import { describe, expect, it } from 'vitest';
import { findThreadMentions } from './thread-mentions';

const login = { id: 'task-1', name: 'Login fix' };
const loginRedirect = { id: 'task-2', name: 'Login fix redirect' };

describe('findThreadMentions', () => {
  it('finds a task by its exact name', () => {
    expect(findThreadMentions('Started Login fix now', [login])).toEqual([
      { index: 8, length: 9, taskId: 'task-1' },
    ]);
  });

  it('finds a task by its ID', () => {
    expect(findThreadMentions('"id": "task-1",', [login])).toEqual([
      { index: 7, length: 6, taskId: 'task-1' },
    ]);
  });

  it('skips a name inside a longer word', () => {
    expect(findThreadMentions('Login fixes landed', [login])).toEqual([]);
  });

  it('prefers the longer name where one contains another', () => {
    expect(findThreadMentions('See Login fix redirect', [login, loginRedirect])).toEqual([
      { index: 4, length: 18, taskId: 'task-2' },
    ]);
  });

  it('finds every mention, in order', () => {
    expect(findThreadMentions('Login fix, then Login fix again', [login])).toEqual([
      { index: 0, length: 9, taskId: 'task-1' },
      { index: 16, length: 9, taskId: 'task-1' },
    ]);
  });

  it('ignores names too short to tell from prose', () => {
    expect(findThreadMentions('Fix the UI', [{ id: 'task-3', name: 'UI' }])).toEqual([]);
  });

  it('links a name two tasks share to neither, but still links their IDs', () => {
    const twin = { id: 'task-9', name: 'Login fix' };
    expect(findThreadMentions('Login fix is task-9', [login, twin])).toEqual([
      { index: 13, length: 6, taskId: 'task-9' },
    ]);
  });
});
