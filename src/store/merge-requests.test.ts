import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';

const state = vi.hoisted(() => ({
  tasks: {} as Record<string, Record<string, unknown>>,
  projects: {} as Record<string, Record<string, unknown>>,
}));
const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  mergeTask: vi.fn(),
  runTaskVerification: vi.fn(),
  advanceKanbanCard: vi.fn(),
}));

vi.mock('../lib/ipc', () => ({ invoke: mocks.invoke }));
vi.mock('./core', () => ({ store: state, setStore: vi.fn() }));
vi.mock('./projects', () => ({ getProject: (id: string) => state.projects[id] }));
vi.mock('./tasks', () => ({ mergeTask: mocks.mergeTask }));
vi.mock('./verification', () => ({ runTaskVerification: mocks.runTaskVerification }));
vi.mock('./kanban', () => ({ advanceKanbanCard: mocks.advanceKanbanCard }));

const { approveMergeRequest, decideMergeRoute, dismissMergeRequest, mergeRequest, requestMerge } =
  await import('./merge-requests');

const SHA = 'abc1234def5678';
const NEXT_SHA = 'fff9999eee8888';
let scan: { headSha: string; dirty: boolean; files: unknown[]; flags: unknown[] };

const passedRun = (headSha: string) => ({
  command: 'npm test',
  status: 'passed',
  startedAt: '2026-12-03T10:00:00.000Z',
  finishedAt: '2026-12-03T10:01:00.000Z',
  headSha,
  dirty: false,
});

beforeEach(() => {
  vi.clearAllMocks();
  for (const id of ['t1', 'child', 'direct']) dismissMergeRequest(id);
  state.projects = { p1: { id: 'p1', name: 'App', path: '/repo' } };
  state.tasks = {
    t1: {
      id: 't1',
      projectId: 'p1',
      branchName: 'task/t1',
      baseBranch: 'main',
      worktreePath: '/repo/.worktrees/task/t1',
      gitIsolation: 'worktree',
      agentIds: ['a1'],
    },
    child: {
      id: 'child',
      projectId: 'p1',
      branchName: 'task/child',
      worktreePath: '/repo/.worktrees/task/child',
      gitIsolation: 'worktree',
      coordinatedBy: 't1',
    },
    direct: { id: 'direct', projectId: 'p1', worktreePath: '/repo', gitIsolation: 'direct' },
  };
  scan = { headSha: SHA, dirty: false, files: [{ path: 'src/a.ts' }], flags: [] };
  mocks.invoke.mockImplementation(async (channel: string) =>
    channel === IPC.GetChangeScan ? scan : undefined,
  );
  mocks.mergeTask.mockResolvedValue(undefined);
  mocks.advanceKanbanCard.mockResolvedValue(undefined);
});

describe('decideMergeRoute', () => {
  it('waits for a click unless the project opted in', () => {
    expect(decideMergeRoute({ autoMerge: false, hasVerifyCommand: true })).toEqual({
      kind: 'click',
    });
  });

  it('merges automatically only with a verify command that may run unasked', () => {
    expect(decideMergeRoute({ autoMerge: true, hasVerifyCommand: true })).toEqual({ kind: 'auto' });
    expect(decideMergeRoute({ autoMerge: true, hasVerifyCommand: false })).toEqual({
      kind: 'click',
      note: 'Not merged automatically: this project has no verify command.',
    });
    expect(decideMergeRoute({ autoMerge: true, hasVerifyCommand: true, held: 'docker' })).toEqual({
      kind: 'click',
      note: 'Not merged automatically: verify not run automatically for Docker tasks.',
    });
  });
});

describe('a merge an agent requests', () => {
  it('scans the calling task’s own worktree and waits on it for a click, merging nothing', async () => {
    const result = await requestMerge('t1');
    expect(result.status).toBe('waiting');
    expect(result.message).toContain('Nothing is merged yet');
    expect(mocks.invoke).toHaveBeenCalledWith(IPC.GetChangeScan, {
      worktreePath: '/repo/.worktrees/task/t1',
      baseBranch: 'main',
    });
    expect(mergeRequest('t1')).toMatchObject({ taskId: 't1', headSha: SHA, phase: 'waiting' });
    expect(mocks.mergeTask).not.toHaveBeenCalled();
  });

  it('is replaced by the task’s next request', async () => {
    await requestMerge('t1');
    scan = { ...scan, headSha: NEXT_SHA };
    await requestMerge('t1');
    expect(mergeRequest('t1')).toMatchObject({ headSha: NEXT_SHA, phase: 'waiting' });
  });

  it('merges nothing when dismissed', async () => {
    await requestMerge('t1');
    dismissMergeRequest('t1');
    expect(mergeRequest('t1')).toBeUndefined();
    await approveMergeRequest('t1');
    expect(mocks.mergeTask).not.toHaveBeenCalled();
  });

  it('refuses uncommitted work, sub-tasks, tasks without a branch and empty branches', async () => {
    scan = { ...scan, dirty: true };
    await expect(requestMerge('t1')).rejects.toThrow('uncommitted or untracked changes');
    scan = { ...scan, dirty: false, files: [] };
    await expect(requestMerge('t1')).rejects.toThrow(
      'Nothing to merge: this branch has no changes against main.',
    );
    scan = { ...scan, files: [{ path: 'src/a.ts' }] };
    await expect(requestMerge('child')).rejects.toThrow('its parent task integrates it');
    await expect(requestMerge('direct')).rejects.toThrow('own worktree and branch');
    await expect(requestMerge('missing')).rejects.toThrow('Task not available.');
    expect(mergeRequest('t1')).toBeUndefined();
    expect(mergeRequest('child')).toBeUndefined();
  });

  it('merges on click as the Merge button does, then leaves the board card done', async () => {
    await requestMerge('t1');
    await approveMergeRequest('t1');
    expect(mocks.mergeTask).toHaveBeenCalledWith('t1', { cleanup: true, allowDirtyTarget: true });
    expect(mocks.advanceKanbanCard).toHaveBeenCalledWith('p1', 'task/t1', 'done');
    expect(mergeRequest('t1')).toBeUndefined();
  });

  it('keeps the branch when the project keeps branches on close, or the task coordinates', async () => {
    state.projects.p1.deleteBranchOnClose = false;
    await requestMerge('t1');
    await approveMergeRequest('t1');
    state.projects.p1.deleteBranchOnClose = undefined;
    state.tasks.t1.delegationParent = true;
    await requestMerge('t1');
    await approveMergeRequest('t1');
    expect(mocks.mergeTask.mock.calls).toEqual([
      ['t1', { cleanup: false, allowDirtyTarget: true }],
      ['t1', { cleanup: false, allowDirtyTarget: true }],
    ]);
  });

  it('refuses to merge commits made after the request, and says so on the card', async () => {
    await requestMerge('t1');
    scan = { ...scan, headSha: NEXT_SHA };
    await approveMergeRequest('t1');
    expect(mocks.mergeTask).not.toHaveBeenCalled();
    expect(mergeRequest('t1')).toMatchObject({ phase: 'waiting' });
    expect(mergeRequest('t1')?.note).toContain('new commits since the agent asked');
  });

  it('lets a merge under way finish instead of replacing it', async () => {
    let finish: () => void = () => undefined;
    mocks.mergeTask.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
    await requestMerge('t1');
    const merging = approveMergeRequest('t1');
    await vi.waitFor(() => expect(mocks.mergeTask).toHaveBeenCalled());
    await expect(requestMerge('t1')).rejects.toThrow('being merged right now');
    finish();
    await merging;
    expect(mergeRequest('t1')).toBeUndefined();
  });

  it('keeps no request for a task that closed while its worktree was scanned', async () => {
    mocks.invoke.mockImplementation(async () => {
      state.tasks.t1.closingStatus = 'closing';
      return scan;
    });
    await expect(requestMerge('t1')).rejects.toThrow('Task not available.');
    expect(mergeRequest('t1')).toBeUndefined();
  });

  it('keeps the card with the reason when the merge fails', async () => {
    mocks.mergeTask.mockRejectedValueOnce(new Error('Merge conflict in src/a.ts'));
    await requestMerge('t1');
    await approveMergeRequest('t1');
    expect(mergeRequest('t1')).toMatchObject({
      phase: 'waiting',
      note: 'Merge conflict in src/a.ts',
    });
  });
});

describe('a project that merges automatically when verify passes', () => {
  beforeEach(() => {
    state.projects.p1.autoMergeOnVerify = true;
    state.projects.p1.verifyCommand = 'npm test';
  });

  it('runs verify on the requested commit and merges when it passes', async () => {
    mocks.runTaskVerification.mockResolvedValue(passedRun(SHA));
    const result = await requestMerge('t1');
    expect(result.status).toBe('verifying');
    await vi.waitFor(() =>
      expect(mocks.mergeTask).toHaveBeenCalledWith('t1', {
        cleanup: true,
        allowDirtyTarget: false,
      }),
    );
    expect(mocks.runTaskVerification).toHaveBeenCalledWith('t1', { expectedHeadSha: SHA });
    expect(mergeRequest('t1')).toBeUndefined();
  });

  it('reuses a passing run of the same commit instead of running verify again', async () => {
    state.tasks.t1.verificationRun = passedRun(SHA);
    await requestMerge('t1');
    await vi.waitFor(() => expect(mocks.mergeTask).toHaveBeenCalledTimes(1));
    expect(mocks.runTaskVerification).not.toHaveBeenCalled();
  });

  it('falls back to the card with the reason when verify fails', async () => {
    mocks.runTaskVerification.mockResolvedValue({ ...passedRun(SHA), status: 'failed' });
    await requestMerge('t1');
    await vi.waitFor(() => expect(mergeRequest('t1')?.phase).toBe('waiting'));
    expect(mergeRequest('t1')?.note).toBe(
      'Not merged automatically: verify did not pass on this commit.',
    );
    expect(mocks.mergeTask).not.toHaveBeenCalled();
  });

  it('leaves edits in the main checkout alone unattended, and the click merges as the button does', async () => {
    mocks.runTaskVerification.mockResolvedValue(passedRun(SHA));
    mocks.mergeTask.mockRejectedValueOnce(new Error('Working tree has uncommitted changes.'));
    await requestMerge('t1');
    await vi.waitFor(() => expect(mergeRequest('t1')?.phase).toBe('waiting'));
    expect(mergeRequest('t1')?.note).toBe(
      'Automatic merge failed: Working tree has uncommitted changes.',
    );
    await approveMergeRequest('t1');
    expect(mocks.mergeTask.mock.calls).toEqual([
      ['t1', { cleanup: true, allowDirtyTarget: false }],
      ['t1', { cleanup: true, allowDirtyTarget: true }],
    ]);
  });

  it('says on the card why verify could not run', async () => {
    mocks.runTaskVerification.mockResolvedValue({
      ...passedRun(SHA),
      status: 'error',
      message: 'The branch moved before verify started.',
    });
    await requestMerge('t1');
    await vi.waitFor(() => expect(mergeRequest('t1')?.phase).toBe('waiting'));
    expect(mergeRequest('t1')?.note).toBe(
      'Not merged automatically: verify could not run: The branch moved before verify started.',
    );
  });

  it('says on the card when verify could not run at all', async () => {
    mocks.runTaskVerification.mockRejectedValue(new Error('Desktop app did not respond'));
    await requestMerge('t1');
    await vi.waitFor(() => expect(mergeRequest('t1')?.phase).toBe('waiting'));
    expect(mergeRequest('t1')?.note).toBe(
      'Not merged automatically: verify could not run: Desktop app did not respond',
    );
    expect(mocks.mergeTask).not.toHaveBeenCalled();
  });

  it('falls back to the card when verify cannot run unasked, or there is none', async () => {
    state.tasks.t1.dockerMode = true;
    const docker = await requestMerge('t1');
    expect(docker.status).toBe('waiting');
    expect(docker.message).toContain('verify not run automatically for Docker tasks');
    state.tasks.t1.dockerMode = false;
    state.projects.p1.verifyCommand = undefined;
    expect((await requestMerge('t1')).message).toContain('this project has no verify command');
    expect(mergeRequest('t1')?.phase).toBe('waiting');
    expect(mocks.runTaskVerification).not.toHaveBeenCalled();
  });

  it('merges nothing when dismissed while verify runs', async () => {
    let finish: (run: unknown) => void = () => undefined;
    mocks.runTaskVerification.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await requestMerge('t1');
    dismissMergeRequest('t1');
    finish(passedRun(SHA));
    await vi.waitFor(() => expect(mocks.runTaskVerification).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.mergeTask).not.toHaveBeenCalled();
    expect(mergeRequest('t1')).toBeUndefined();
  });
});
