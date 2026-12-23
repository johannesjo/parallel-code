import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import type { PullRequestDetails } from '../ipc/types';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  searchTaskPrs: vi.fn(),
  getPullRequestDetails: vi.fn(),
  runTaskVerification: vi.fn(),
}));

vi.mock('../lib/ipc', () => ({ invoke: mocks.invoke }));
vi.mock('./pr-checks', () => ({ searchTaskPrs: mocks.searchTaskPrs }));
vi.mock('./github', () => ({ getPullRequestDetails: mocks.getPullRequestDetails }));
vi.mock('./verification', () => ({ runTaskVerification: mocks.runTaskVerification }));

const { setStore, store } = await import('./core');
const { finishRequest } = await import('./finish-request-state');
const { dismissFinishRequest, requestFinish, setFinishAutoMerge } =
  await import('./finish-requests');

const SHA = 'abc1234def5678';
const PR_URL = 'https://github.com/acme/app/pull/7';
let scan: { headSha: string; dirty: boolean; files: unknown[]; flags: unknown[] };
let status: { has_uncommitted_changes: boolean; head_sha?: string };

const pr = (over: Partial<PullRequestDetails> = {}): PullRequestDetails => ({
  number: 7,
  title: 'Add a thing',
  url: PR_URL,
  state: 'OPEN',
  isDraft: false,
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  baseRefName: 'main',
  headRefName: 'task/t1',
  headRefOid: SHA,
  mergeMethods: ['squash'],
  authoredByViewer: true,
  createdAt: null,
  ...over,
});

const task = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  projectId: 'p1',
  branchName: `task/${id}`,
  baseBranch: 'main',
  worktreePath: `/repo/.worktrees/task/${id}`,
  gitIsolation: 'worktree',
  agentIds: [],
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  setStore({
    projects: [{ id: 'p1', name: 'App', path: '/repo', color: 'red', verifyCommand: 'npm test' }],
    tasks: {
      t1: task('t1'),
      child: task('child', { coordinatedBy: 't1', closingStatus: 'removing' }),
      direct: task('direct', { gitIsolation: 'direct', worktreePath: '/repo' }),
    },
  } as never);
  scan = { headSha: SHA, dirty: false, files: [{ path: 'src/a.ts' }], flags: [] };
  status = { has_uncommitted_changes: true, head_sha: SHA };
  mocks.invoke.mockImplementation(async (channel: string) =>
    channel === IPC.GetChangeScan ? scan : channel === IPC.GetWorktreeStatus ? status : undefined,
  );
  mocks.searchTaskPrs.mockResolvedValue('done');
  mocks.runTaskVerification.mockReturnValue(new Promise(() => undefined));
});

describe('requestFinish without a pull request', () => {
  it('records the committed HEAD, runs verify on it, and merges nothing', async () => {
    const result = await requestFinish('t1', { closes: [12] });

    expect(finishRequest('t1')).toMatchObject({ headSha: SHA, closes: [12], userApproved: false });
    expect(mocks.runTaskVerification).toHaveBeenCalledWith('t1', { expectedHeadSha: SHA });
    expect(result.status).toBe('waiting');
    expect(result.message).toContain('Nothing is merged yet.');
    // Verify may still wait for a slot, so the agent is not told that it runs.
    expect(result.message).toContain('Verify has not finished on this commit yet');
    expect(result.message).not.toContain('is running');
  });

  it('does not take a repository inside the worktree for uncommitted work', async () => {
    scan = { ...scan, dirty: true };
    status = { has_uncommitted_changes: false, head_sha: SHA };
    await requestFinish('t1', {});
    expect(finishRequest('t1')).toMatchObject({ headSha: SHA });
    // Verify still waits for a click in a worktree with files no commit holds.
    expect(mocks.runTaskVerification).not.toHaveBeenCalled();
  });

  it('is ready at once in a project without a verify command', async () => {
    setStore('projects', 0, 'verifyCommand', undefined);
    const result = await requestFinish('t1', {});
    expect(result.status).toBe('ready');
    expect(mocks.runTaskVerification).not.toHaveBeenCalled();
  });

  it('keeps the user’s chat approval until the user takes it back', async () => {
    await requestFinish('t1', { userApproved: true });
    expect(finishRequest('t1')?.userApproved).toBe(true);
    setFinishAutoMerge('t1', false);
    expect(finishRequest('t1')?.userApproved).toBe(false);
    dismissFinishRequest('t1');
    expect(finishRequest('t1')).toBeUndefined();
  });

  it('does not lose a card approval when the agent repeats the same local finish during verify', async () => {
    await requestFinish('t1', {});
    setStore('tasks', 't1', 'verificationRun', {
      command: 'npm test',
      status: 'running',
      startedAt: '2026-12-10T12:00:00Z',
    });
    setFinishAutoMerge('t1', true);
    await requestFinish('t1', {});
    expect(finishRequest('t1')?.userApproved).toBe(true);
    expect(mocks.runTaskVerification).toHaveBeenCalledTimes(1);
    setFinishAutoMerge('t1', false);
    await requestFinish('t1', {});
    expect(finishRequest('t1')?.userApproved).toBe(false);
  });

  it.each(['commit', 'target', 'issues', 'pull request'])(
    'does not carry approval to a changed %s',
    async (change) => {
      await requestFinish('t1', {});
      setStore('tasks', 't1', 'verificationRun', {
        command: 'npm test',
        status: 'running',
        startedAt: '2026-12-10T12:00:00Z',
      });
      setFinishAutoMerge('t1', true);
      if (change === 'commit') scan.headSha = 'def9876';
      if (change === 'target') setStore('tasks', 't1', 'baseBranch', 'release');
      if (change === 'pull request') {
        setStore('tasks', 't1', 'prUrl', PR_URL);
        mocks.getPullRequestDetails.mockResolvedValue(pr());
      }
      await requestFinish('t1', change === 'issues' ? { closes: [12] } : {});
      expect(finishRequest('t1')?.userApproved).toBe(false);
    },
  );

  it('a replay of chat approval does not override cancellation on the card', async () => {
    await requestFinish('t1', { userApproved: true });
    setFinishAutoMerge('t1', false);
    await requestFinish('t1', { userApproved: true });
    expect(finishRequest('t1')?.userApproved).toBe(false);
  });

  it('preserves approval during manual verify of a change held for user review', async () => {
    scan.flags = [
      {
        id: 'ci',
        rule: 'execution-surface-changed',
        file: 'package.json',
        detail: 'changed command',
      },
    ];
    await requestFinish('t1', { closes: [1, 2] });
    setStore('tasks', 't1', 'verificationRun', {
      command: 'npm test',
      status: 'running',
      startedAt: '2026-12-10T12:00:00Z',
    });
    setFinishAutoMerge('t1', true);
    await requestFinish('t1', { closes: [2, 1] });
    expect(finishRequest('t1')?.userApproved).toBe(true);
    expect(mocks.runTaskVerification).not.toHaveBeenCalled();
  });
});

describe('requestFinish with a pull request', () => {
  beforeEach(() => setStore('tasks', 't1', 'prUrl', PR_URL));

  it('waits for the PR’s checks instead of running verify', async () => {
    mocks.getPullRequestDetails.mockResolvedValue(pr());
    const result = await requestFinish('t1', {});
    expect(result.message).toContain('merges PR #7 once its checks pass');
    expect(mocks.runTaskVerification).not.toHaveBeenCalled();
  });

  it('refuses commits that are not pushed yet', async () => {
    mocks.getPullRequestDetails.mockResolvedValue(pr({ headRefOid: 'fff9999eee8888' }));
    await expect(requestFinish('t1', {})).rejects.toThrow('Push your commits');
    expect(finishRequest('t1')).toBeUndefined();
  });

  it('refuses a PR that is merged already', async () => {
    mocks.getPullRequestDetails.mockResolvedValue(pr({ state: 'MERGED' }));
    await expect(requestFinish('t1', {})).rejects.toThrow('already merged');
  });
});

describe('requestFinish refuses', () => {
  it('uncommitted work and branches without changes', async () => {
    scan = { ...scan, dirty: true };
    await expect(requestFinish('t1', {})).rejects.toThrow('uncommitted or untracked changes');
    // Git could not read the worktree.
    status = { has_uncommitted_changes: false };
    await expect(requestFinish('t1', {})).rejects.toThrow('uncommitted or untracked changes');
    scan = { ...scan, dirty: false, files: [] };
    await expect(requestFinish('t1', {})).rejects.toThrow('no changes against its base branch');
  });

  it('sub-tasks, tasks without their own branch, and unknown tasks', async () => {
    setStore('tasks', 'child', 'closingStatus', undefined);
    await expect(requestFinish('child', {})).rejects.toThrow('its parent task integrates it');
    await expect(requestFinish('direct', {})).rejects.toThrow('own worktree and branch');
    await expect(requestFinish('missing', {})).rejects.toThrow('Task not available.');
  });

  it('a coordinator with open sub-tasks, and finish items still listed', async () => {
    setStore('tasks', 'child', 'closingStatus', undefined);
    await expect(requestFinish('t1', {})).rejects.toThrow('1 sub-task(s) are still open');
    setStore('tasks', 'child', 'closingStatus', 'removing');
    setStore('tasks', 't1', 'finishItems', { items: [{ text: 'Close #12' }] } as never);
    await expect(requestFinish('t1', {})).rejects.toThrow('finish items are still listed');
  });

  it.each(['failed', 'logged-out'])(
    'when GitHub cannot say whether the branch has a pull request: %s',
    async (search) => {
      mocks.searchTaskPrs.mockResolvedValue(search);
      await expect(requestFinish('t1', {})).rejects.toThrow('could not be asked');
    },
  );

  it('a task that closed while GitHub answered', async () => {
    mocks.searchTaskPrs.mockImplementation(async () => {
      setStore('tasks', 't1', 'closingStatus', 'removing');
      return 'done';
    });
    await expect(requestFinish('t1', {})).rejects.toThrow('Task not available.');
    expect(store.tasks.t1?.finishRequest).toBeUndefined();
  });

  it('a target named by the agent', async () => {
    await expect(requestFinish('t1', { branch: 'main' })).rejects.toThrow(
      'request_finish takes only',
    );
  });
});
