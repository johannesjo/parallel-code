import { describe, expect, it } from 'vitest';
import type { CardTaskState } from '../components/board/task-state';
import { buildVizSnapshot, type VizSource } from './snapshot';

function source(states: Record<string, CardTaskState>): VizSource {
  return {
    projects: [{ id: 'p1', name: 'Shop', color: '#f00', path: '/home/me/shop' } as never],
    tasks: [
      { id: 'lead', name: 'Checkout', projectId: 'p1', agentIds: ['a1', 'gone'] },
      { id: 'child', name: 'Tests', projectId: 'p1', coordinatedBy: 'lead', agentIds: ['a2'] },
      { id: 'orphan', name: 'Docs', projectId: 'p1', coordinatedBy: 'closed', agentIds: [] },
    ],
    taskState: (taskId) => states[taskId] ?? 'idle',
    lines: (taskId) => (taskId === 'lead' ? { added: 120, removed: 30 } : undefined),
    attention: () => undefined,
    agent: (agentId) =>
      agentId === 'gone'
        ? undefined
        : { name: agentId === 'a1' ? 'Claude Code' : 'Codex', status: 'working' },
  };
}

describe('visualization snapshot', () => {
  it('describes projects, tasks and agents by name and state only', () => {
    const snapshot = buildVizSnapshot(source({ lead: 'active', child: 'needs_input' }));
    expect(snapshot).toEqual({
      version: 1,
      projects: [{ id: 'p1', name: 'Shop', color: '#f00' }],
      tasks: [
        {
          id: 'lead',
          name: 'Checkout',
          projectId: 'p1',
          status: 'working',
          lines: { added: 120, removed: 30 },
          agents: [{ id: 'a1', name: 'Claude Code', status: 'working' }],
        },
        {
          id: 'child',
          name: 'Tests',
          projectId: 'p1',
          parentId: 'lead',
          status: 'needs-you',
          agents: [{ id: 'a2', name: 'Codex', status: 'working' }],
        },
        { id: 'orphan', name: 'Docs', projectId: 'p1', status: 'idle', agents: [] },
      ],
    });
  });

  it('says why a task waits on the user and since when, in the tray’s words, without its details', () => {
    const waiting = (reason: ReturnType<VizSource['attention']>) =>
      buildVizSnapshot({ ...source({}), attention: () => reason }).tasks[0].attention;
    expect(
      waiting({ kind: 'question', label: 'Approve request', detail: 'Claude Code', since: 5 }),
    ).toEqual({ kind: 'question', label: 'Approve request', since: 5 });
    expect(waiting({ kind: 'review', label: 'Review result' })).toEqual({
      kind: 'review',
      label: 'Review result',
    });
    // Failure details can hold error text and paths, which a page is never told.
    for (const kind of ['launch_failed', 'delivery_failed', 'integration_issue'] as const)
      expect(waiting({ kind, label: 'Cleanup failed', detail: '/home/me/shop: busy' })).toEqual({
        kind: 'problem',
        label: 'Cleanup failed',
      });
    expect(waiting(undefined)).toBeUndefined();
  });

  it('puts every task state into one of the five words a page is given', () => {
    const status = (state: CardTaskState) =>
      buildVizSnapshot(source({ lead: state })).tasks[0].status;
    expect(status('active')).toBe('working');
    expect(status('needs_input')).toBe('needs-you');
    expect(status('error')).toBe('failed');
    expect(status('review')).toBe('done');
    expect(status('ready')).toBe('idle');
    expect(status('idle')).toBe('idle');
  });
});
