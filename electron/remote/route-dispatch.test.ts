import { describe, expect, it, vi } from 'vitest';
import type { ApiRequest } from './api-request.js';
import { dispatch, matchPath, type Route } from './route-dispatch.js';
import type { TokenRole } from './tokens.js';

describe('matchPath', () => {
  it.each([
    ['/api/tasks', '/api/tasks', ''],
    ['/api/tasks', '/api/tasks/', null],
    ['/api/tasks/:taskId', '/api/tasks/a', 'a'],
    ['/api/tasks/:taskId', '/api/tasks/', null],
    ['/api/tasks/:taskId', '/api/tasks/a/diff', null],
    ['/api/tasks/:taskId/diff', '/api/tasks/a%2Fb/diff', 'a%2Fb'],
    ['/api/tasks/:taskId/diff', '/api/tasks//diff', null],
    ['/api/tasks/:taskId/diff', '/api/tasks/diff', null],
    ['/api/tasks/:taskId/diff', '/api/tasks/a/b/diff', null],
  ])('%s on %s gives %s', (path, pathname, param) => {
    expect(matchPath(path, pathname)).toBe(param);
  });
});

describe('dispatch', () => {
  type Caller = Pick<ApiRequest, 'req' | 'url' | 'role' | 'reply'>;

  function ask(
    method: string,
    pathname: string,
    role: TokenRole,
    open = true,
    options: Parameters<typeof dispatch>[2] = {
      wrongMethod: 'wrong method',
      decodeTaskId: (param) => (param === 'bad' ? null : `task ${param}`),
    },
  ) {
    const read = vi.fn();
    const write = vi.fn();
    const reply = vi.fn();
    const routes: Route<Caller>[] = [
      {
        method: 'GET',
        path: '/api/notes/:taskId',
        roles: ['mobile', 'paired'],
        only: () => open,
        denied: 'not open',
        handler: read,
      },
      {
        method: 'PUT',
        path: '/api/notes/:taskId',
        roles: ['paired'],
        denied: 'pairing required',
        handler: write,
      },
    ];
    const ctx = {
      req: { method } as ApiRequest['req'],
      url: new URL(pathname, 'http://localhost'),
      role,
      reply,
    };
    const answered = dispatch(routes, ctx, options);
    return { answered, read, write, reply, ctx };
  }

  it('hands the decoded segment to the handler of the method', () => {
    const { answered, read, write, reply, ctx } = ask('PUT', '/api/notes/a', 'paired');
    expect(answered).toBe(true);
    expect(write).toHaveBeenCalledExactlyOnceWith(ctx, 'task a');
    expect(read).not.toHaveBeenCalled();
    expect(reply).not.toHaveBeenCalled();
  });

  it('leaves a path that it does not know to the caller', () => {
    const { answered, reply } = ask('GET', '/api/other', 'paired');
    expect(answered).toBe(false);
    expect(reply).not.toHaveBeenCalled();
  });

  it('leaves a wrong method to the caller when the table has no answer for it', () => {
    const { answered, reply } = ask('DELETE', '/api/notes/a', 'subtask', true, {});
    expect(answered).toBe(false);
    expect(reply).not.toHaveBeenCalled();
  });

  it.each([
    ['a role that no route of the path accepts', 'DELETE', 'bad', 'subtask', 403, 'not open'],
    ['a role that only another method accepts', 'PUT', 'a', 'mobile', 403, 'pairing required'],
    ['a malformed task ID', 'GET', 'bad', 'mobile', 400, 'invalid task id'],
    ['a method that the path does not have', 'DELETE', 'a', 'mobile', 405, 'wrong method'],
  ] as const)('refuses %s', (_what, method, id, role, status, error) => {
    const { answered, read, write, reply } = ask(method, `/api/notes/${id}`, role);
    expect(answered).toBe(true);
    expect(reply).toHaveBeenCalledExactlyOnceWith(status, { error });
    expect(read).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it('refuses a caller that the extra condition of a route turns away', () => {
    const { read, reply } = ask('GET', '/api/notes/a', 'mobile', false);
    expect(reply).toHaveBeenCalledExactlyOnceWith(403, { error: 'not open' });
    expect(read).not.toHaveBeenCalled();
  });
});
