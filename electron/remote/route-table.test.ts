import { describe, expect, it } from 'vitest';
import {
  AGENT_ROUTES,
  COORDINATOR_ROUTES,
  PHONE_ROUTES,
  PUSH_ROUTES,
  SESSION_ROUTES,
  SHARED_ROUTES,
} from './route-table.js';
import type { TokenRole } from './tokens.js';

/** Who may call what, as rules that a new row must keep, rather than a copy of the table. */
describe('route roles', () => {
  const agentRoutes = [...AGENT_ROUTES, ...SESSION_ROUTES];
  const phoneRoutes = [...PHONE_ROUTES, ...PUSH_ROUTES, ...SHARED_ROUTES];
  const all = [...agentRoutes, ...phoneRoutes, ...COORDINATOR_ROUTES];

  type Row = { method: string; path: string; roles: readonly TokenRole[] };
  const openTo = (rows: readonly Row[], ...roles: TokenRole[]) =>
    rows
      .filter((row) => roles.some((role) => row.roles.includes(role)))
      .map(({ method, path }) => `${method} ${path}`);

  it('lets the view-only link of a phone change nothing but its own pairing', () => {
    const changing = all.filter(({ method }) => method !== 'GET');
    expect(openTo(changing, 'mobile')).toEqual(['POST /api/pair/verify']);
  });

  it('lets only a paired phone name a file to read', () => {
    const file = all.filter(({ path }) => path === '/api/mobile/tasks/:taskId/file');
    expect(file.map(({ roles }) => roles)).toEqual([['paired']]);
  });

  it('keeps phones away from what agents and coordinators do', () => {
    expect(openTo([...agentRoutes, ...COORDINATOR_ROUTES], 'mobile', 'paired')).toEqual([]);
  });

  it('keeps agents away from what phones do, except that a coordinator lists agents', () => {
    expect(openTo(phoneRoutes, 'canvas', 'subtask', 'coordinator-agent')).toEqual([]);
    expect(openTo(phoneRoutes, 'coordinator')).toEqual([
      'GET /api/agents',
      'GET /api/agents/:agentId',
    ]);
  });

  it('lets a sub-task only report and land itself, and only a sub-task land', () => {
    expect(openTo(COORDINATOR_ROUTES, 'subtask')).toEqual([
      'POST /api/tasks/:taskId/done',
      'POST /api/tasks/:taskId/land',
    ]);
    const land = COORDINATOR_ROUTES.filter(({ path }) => path.endsWith('/land'));
    expect(land.map(({ roles }) => roles)).toEqual([['subtask']]);
  });

  it('gives canvas credentials no control over tasks', () => {
    expect(openTo(COORDINATOR_ROUTES, 'canvas')).toEqual([]);
  });
});
