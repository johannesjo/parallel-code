import { beforeEach, describe, expect, it, vi } from 'vitest';

const { readProcessTable, getChatProcessRoots } = vi.hoisted(() => ({
  readProcessTable: vi.fn(),
  getChatProcessRoots: vi.fn(() => [] as unknown[]),
}));

vi.mock('electron', () => ({ app: { getAppMetrics: () => [] } }));
vi.mock('./pty.js', () => ({ getPtyProcessRoots: () => [] }));
vi.mock('../chat/sessions.js', () => ({ getChatProcessRoots }));
vi.mock('./process-stats.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./process-stats.js')>()),
  readProcessTable,
}));

describe('getResourceSnapshot', () => {
  beforeEach(() => {
    vi.resetModules();
    readProcessTable.mockReset().mockResolvedValue([]);
    getChatProcessRoots.mockReset().mockReturnValue([]);
  });

  it('counts a chat agent and what it runs toward its task, not as other subprocesses', async () => {
    const row = (pid: number, ppid: number) => ({ pid, ppid, name: `p${pid}`, memoryBytes: 1 });
    readProcessTable.mockResolvedValue([
      row(500, process.pid),
      row(501, 500),
      row(600, process.pid),
    ]);
    getChatProcessRoots.mockReturnValue([
      { agentId: 'chat', taskId: 'task', isShell: false, pid: 500 },
    ]);
    const { getResourceSnapshot } = await import('./resources.js');
    const { groups } = await getResourceSnapshot();
    const pids = (kind: string) =>
      groups
        .find((g) => g.kind === kind)
        ?.processes.map((p) => p.pid)
        .sort();
    expect(groups.find((g) => g.kind === 'agent')).toMatchObject({
      agentId: 'chat',
      taskId: 'task',
    });
    expect(pids('agent')).toEqual([500, 501]);
    expect(pids('other')).toEqual([600]);
  });

  it('counts a process the app runs for a task, and its children, toward the task', async () => {
    const row = (pid: number, ppid: number) => ({ pid, ppid, name: `p${pid}`, memoryBytes: 1 });
    readProcessTable.mockResolvedValue([
      row(700, process.pid),
      row(701, 700),
      row(600, process.pid),
    ]);
    const { registerOwnedProcess } = await import('./process-owners.js');
    const unregister = registerOwnedProcess(700, { kind: 'task', taskId: 'task' });
    const { getResourceSnapshot } = await import('./resources.js');
    const { groups } = await getResourceSnapshot();
    unregister();
    const task = groups.find((g) => g.kind === 'task');
    expect(task).toMatchObject({ taskId: 'task', agentId: null });
    expect(task?.processes.map((p) => p.pid).sort()).toEqual([700, 701]);
    expect(groups.find((g) => g.kind === 'other')?.processes.map((p) => p.pid)).toEqual([600]);
  });

  it('shares one sample between overlapping and back-to-back callers', async () => {
    const { getResourceSnapshot } = await import('./resources.js');
    const [a, b] = await Promise.all([getResourceSnapshot(), getResourceSnapshot()]);
    const c = await getResourceSnapshot();
    expect(readProcessTable).toHaveBeenCalledTimes(1);
    expect(b).toBe(a);
    expect(c).toBe(a);
  });

  it('samples again once the minimum gap has passed', async () => {
    vi.useFakeTimers();
    const { getResourceSnapshot } = await import('./resources.js');
    await getResourceSnapshot();
    vi.advanceTimersByTime(600);
    await getResourceSnapshot();
    expect(readProcessTable).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });
});
