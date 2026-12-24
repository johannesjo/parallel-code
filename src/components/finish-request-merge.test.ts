import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import type { MergeTargetChanges, PullRequestDetails } from '../ipc/types';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  searchTaskPrs: vi.fn(),
  getPullRequestDetails: vi.fn(),
  mergePullRequestForTask: vi.fn(),
  mergeTask: vi.fn(),
  closeIfMergedClean: vi.fn(),
  showNotification: vi.fn(),
}));

vi.mock('../store/notification', async (original) => ({
  ...(await original<typeof import('../store/notification')>()),
  showNotification: mocks.showNotification,
}));

vi.mock('../lib/ipc', async (original) => ({
  ...(await original<typeof import('../lib/ipc')>()),
  invoke: mocks.invoke,
}));
vi.mock('../store/pr-checks', async (original) => ({
  ...(await original<typeof import('../store/pr-checks')>()),
  searchTaskPrs: mocks.searchTaskPrs,
}));
vi.mock('../store/github', async (original) => ({
  ...(await original<typeof import('../store/github')>()),
  getPullRequestDetails: mocks.getPullRequestDetails,
  mergePullRequestForTask: mocks.mergePullRequestForTask,
}));
vi.mock('../store/tasks', async (original) => ({
  ...(await original<typeof import('../store/tasks')>()),
  mergeTask: mocks.mergeTask,
}));
vi.mock('../store/kanban', () => ({ advanceKanbanCard: vi.fn(async () => undefined) }));
vi.mock('./close-after-pr-merge', () => ({ closeIfMergedClean: mocks.closeIfMergedClean }));

const { setStore, store } = await import('../store/core');
const { finishRequest, finishRuntime, finishView } = await import('../store/finish-request-state');
const { runTaskGit } = await import('../store/task-git');
const { cancelFinishMerge, mergeFinishRequest } = await import('./finish-request-merge');

const SHA = 'abc1234def5678';
const PR_URL = 'https://github.com/acme/app/pull/7';
let headSha = SHA;
let target: MergeTargetChanges | undefined;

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

const request = (userApproved = false) => ({
  closes: [],
  followUps: [],
  userApproved,
  headSha: SHA,
  requestedAt: 1,
});

beforeEach(() => {
  vi.clearAllMocks();
  headSha = SHA;
  target = undefined;
  setStore({
    projects: [{ id: 'p1', name: 'App', path: '/repo', color: 'red' }],
    tasks: {
      t1: {
        id: 't1',
        projectId: 'p1',
        name: 'Thing',
        branchName: 'task/t1',
        baseBranch: 'main',
        worktreePath: '/repo/.worktrees/task/t1',
        gitIsolation: 'worktree',
        agentIds: [],
        finishRequest: request(),
      },
    },
  } as never);
  mocks.invoke.mockImplementation(async (channel: string) =>
    channel === IPC.GetChangeScan
      ? { headSha, dirty: false, files: [{ path: 'a.ts' }], flags: [] }
      : channel === IPC.CheckMergeStatus
        ? { main_ahead_count: 0, conflicting_files: [], target_uncommitted: target }
        : undefined,
  );
  mocks.searchTaskPrs.mockResolvedValue('done');
  mocks.mergeTask.mockResolvedValue({});
  mocks.mergePullRequestForTask.mockResolvedValue(true);
  mocks.closeIfMergedClean.mockResolvedValue(true);
});

describe('mergeFinishRequest locally', () => {
  it('merges the branch, never setting aside edits in the main checkout', async () => {
    await mergeFinishRequest('t1');
    expect(mocks.mergeTask).toHaveBeenCalledWith('t1', {
      cleanup: true,
      allowDirtyTarget: false,
      expectedHead: SHA,
    });
    expect(finishRequest('t1')).toBeUndefined();
  });

  it('stops on edits in the main checkout, naming them, until the user sets them aside', async () => {
    target = { path: '/repo', files: ['notes.txt', 'b.txt'], overlap: [] };
    await mergeFinishRequest('t1');
    expect(mocks.invoke).toHaveBeenCalledWith(IPC.CheckMergeStatus, {
      worktreePath: '/repo/.worktrees/task/t1',
      baseBranch: 'main',
      projectRoot: '/repo',
    });
    expect(mocks.mergeTask).not.toHaveBeenCalled();
    expect(finishRuntime('t1')).toEqual({
      note: '/repo has uncommitted changes in 2 files: notes.txt, b.txt. This merge does not touch them: merging sets them aside and puts them back afterwards.',
      failed: true,
      target,
    });
    await mergeFinishRequest('t1', { setAside: true });
    expect(mocks.mergeTask).toHaveBeenCalledWith('t1', {
      cleanup: true,
      allowDirtyTarget: true,
      expectedHead: SHA,
    });
    expect(finishRequest('t1')).toBeUndefined();
  });

  it('checks the main checkout before the last look at the branch, not between it and the merge', async () => {
    await mergeFinishRequest('t1');
    const channels = mocks.invoke.mock.calls.map(([channel]) => channel);
    expect(channels.indexOf(IPC.CheckMergeStatus)).toBeGreaterThanOrEqual(0);
    expect(channels.indexOf(IPC.CheckMergeStatus)).toBeLessThan(
      channels.indexOf(IPC.GetChangeScan),
    );
    expect(channels.filter((c) => c === IPC.CheckMergeStatus)).toHaveLength(1);
  });

  it('never sets aside edits the merge touches, though the user asked for others', async () => {
    target = { path: '/repo', files: ['a.ts', 'b.txt'], overlap: ['a.ts'] };
    await mergeFinishRequest('t1', { setAside: true });
    expect(mocks.mergeTask).not.toHaveBeenCalled();
    expect(finishRuntime('t1').note).toBe(
      'Uncommitted changes in /repo touch files this merge changes: a.ts. Commit or stash them first.',
    );
  });

  it('never merges over a file that git ignores there, though the user asked to set edits aside', async () => {
    target = { path: '/repo', files: ['b.txt'], overlap: [], ignored: ['docs/plan.md'] };
    await mergeFinishRequest('t1', { setAside: true });
    expect(mocks.mergeTask).not.toHaveBeenCalled();
    expect(finishRuntime('t1').note).toBe(
      'This merge would overwrite files in /repo that Git ignores: docs/plan.md. ' +
        'Git has no copy of them. Move them elsewhere first.',
    );
  });

  it('stops an automatic merge on edits in the main checkout and takes back the approval', async () => {
    setStore('tasks', 't1', 'finishRequest', request(true));
    target = { path: '/repo', files: ['notes.txt'], overlap: [] };
    await mergeFinishRequest('t1', { unattended: true });
    expect(mocks.mergeTask).not.toHaveBeenCalled();
    expect(finishRuntime('t1').note).toMatch(/^Automatic merge stopped: \/repo has uncommitted/);
    expect(finishRequest('t1')?.userApproved).toBe(false);
  });

  it('keeps the task open when the project does not close tasks on merge', async () => {
    setStore('projects', 0, 'closeTaskOnMerge', false);
    await mergeFinishRequest('t1', { unattended: true });
    expect(mocks.mergeTask).toHaveBeenCalledWith('t1', {
      cleanup: false,
      allowDirtyTarget: false,
      expectedHead: SHA,
    });
  });

  it('keeps the branch, and so the task, when the project keeps branches on close', async () => {
    setStore('projects', 0, 'deleteBranchOnClose', false);
    await mergeFinishRequest('t1');
    expect(mocks.mergeTask).toHaveBeenCalledWith('t1', {
      cleanup: false,
      allowDirtyTarget: false,
      expectedHead: SHA,
    });
  });

  it('reminds the user of the issues to close by hand once merged', async () => {
    setStore('tasks', 't1', 'finishRequest', { ...request(), closes: [12, 13] });
    await mergeFinishRequest('t1');
    expect(finishRuntime('t1')).toEqual({});
    // With the merge's own notice, as a second one would take its place.
    expect(mocks.mergeTask).toHaveBeenCalledWith(
      't1',
      expect.objectContaining({ note: 'Close by hand: #12, #13.' }),
    );
    expect(mocks.showNotification).not.toHaveBeenCalled();
  });

  it('merges nothing once cancelled, also when git was not asked yet', async () => {
    let found = (_result: string) => {};
    mocks.searchTaskPrs.mockReturnValue(new Promise((resolve) => (found = resolve)));
    setStore('tasks', 't1', 'finishRequest', request(true));
    const merging = mergeFinishRequest('t1', { unattended: true });
    cancelFinishMerge('t1');
    expect(finishRuntime('t1')).toMatchObject({ merging: true, cancelling: true });
    found('done');
    await merging;
    expect(mocks.mergeTask).not.toHaveBeenCalled();
    // Asked for, so no failure; and an approval that stood would merge it again at once.
    expect(finishRuntime('t1')).toEqual({ note: 'Merge cancelled; nothing was merged.' });
    expect(finishRequest('t1')?.userApproved).toBe(false);
  });

  it('merges nothing by itself once cancelled, also when something else fails first', async () => {
    let found = (_result: string) => {};
    mocks.searchTaskPrs.mockReturnValue(new Promise((resolve) => (found = resolve)));
    // The user had approved it for once its checks pass, and then clicked "Merge anyway".
    setStore('tasks', 't1', 'finishRequest', request(true));
    const merging = mergeFinishRequest('t1');
    cancelFinishMerge('t1');
    found('failed');
    await merging;
    expect(finishRuntime('t1')).toEqual({
      note: 'GitHub could not be asked whether this branch has a pull request.',
      failed: true,
    });
    expect(finishRequest('t1')?.userApproved).toBe(false);
  });

  it('stops git, and says so when more than the merge has to be told', async () => {
    let fail = (_error: Error) => {};
    mocks.mergeTask.mockImplementation(() =>
      runTaskGit(
        { id: 't1', worktreePath: '/repo/.worktrees/task/t1' },
        'merge',
        () => new Promise((_resolve, reject) => (fail = reject)),
      ),
    );
    mocks.invoke.mockImplementation(async (channel: string) =>
      channel === IPC.GetChangeScan
        ? { headSha, dirty: false, files: [{ path: 'a.ts' }], flags: [] }
        : channel === IPC.CancelMerge || undefined,
    );
    // The user had approved it for once its checks pass, and then clicked "Merge anyway".
    setStore('tasks', 't1', 'finishRequest', request(true));
    const merging = mergeFinishRequest('t1');
    await vi.waitFor(() => expect(mocks.mergeTask).toHaveBeenCalled());
    cancelFinishMerge('t1');
    expect(mocks.invoke).toHaveBeenCalledWith(IPC.CancelMerge, {
      worktreePath: '/repo/.worktrees/task/t1',
    });
    const left = 'Merge cancelled; nothing was merged. Your changes are in a stash.';
    fail(new Error(left));
    await merging;
    expect(finishRuntime('t1')).toEqual({ note: left, failed: true });
    expect(finishRequest('t1')?.userApproved).toBe(false);
  });

  it('shows a merge that the Finish dialog began, and can stop it', async () => {
    let end = () => {};
    const task = { id: 't1', worktreePath: '/repo/.worktrees/task/t1' };
    const merging = runTaskGit(
      task,
      'merge',
      () => new Promise<void>((resolve) => (end = resolve)),
    );
    expect(finishView('t1')?.kind).toBe('merging');
    mocks.invoke.mockResolvedValue(true);
    cancelFinishMerge('t1');
    expect(mocks.invoke).toHaveBeenCalledWith(IPC.CancelMerge, { worktreePath: task.worktreePath });
    end();
    await merging;
    expect(finishView('t1')?.kind).not.toBe('merging');
  });

  it('merges nothing after a new commit, and says why on the card', async () => {
    headSha = 'fff9999eee8888';
    await mergeFinishRequest('t1');
    expect(mocks.mergeTask).not.toHaveBeenCalled();
    expect(finishRuntime('t1').note).toBe(
      'The branch has new commits since the agent asked to finish.',
    );
  });
});

describe('mergeFinishRequest through a pull request', () => {
  beforeEach(() => setStore('tasks', 't1', 'prUrl', PR_URL));

  it('merges the PR pinned to the requested commit, never the branch locally', async () => {
    mocks.getPullRequestDetails.mockResolvedValue(pr());
    await mergeFinishRequest('t1');
    expect(mocks.mergePullRequestForTask).toHaveBeenCalledWith('t1', {
      prUrl: PR_URL,
      method: 'squash',
      headSha: SHA,
    });
    expect(mocks.mergeTask).not.toHaveBeenCalled();
    expect(mocks.closeIfMergedClean).toHaveBeenCalledWith(
      expect.objectContaining({ id: 't1' }),
      SHA,
    );
  });

  it('leaves the task open after the PR merges when the project does not close on merge', async () => {
    setStore('projects', 0, 'closeTaskOnMerge', false);
    setStore('pendingAction', null);
    mocks.getPullRequestDetails.mockResolvedValue(pr());
    await mergeFinishRequest('t1');
    expect(mocks.mergePullRequestForTask).toHaveBeenCalled();
    expect(mocks.closeIfMergedClean).not.toHaveBeenCalled();
    expect(store.pendingAction).toBeNull();
  });

  it('takes the task off Project chat’s finished tasks once the PR merged, before closing it', async () => {
    const turn = { at: 5, result: 'Retries back off now.' };
    setStore('tasks', 't1', 'finishedTurn', turn);
    mocks.getPullRequestDetails.mockResolvedValue(pr());
    mocks.closeIfMergedClean.mockImplementation(async () => {
      expect(store.tasks.t1?.finishedTurn).toEqual({ ...turn, hidden: true });
      expect(finishRuntime('t1').merging).toBeUndefined();
      return false;
    });
    await mergeFinishRequest('t1');
    expect(mocks.closeIfMergedClean).toHaveBeenCalled();
    // Stays open with leftovers, which the task's panel asks about.
    expect(store.pendingAction).toEqual({ type: 'close', taskId: 't1' });
  });

  it('keeps a task GitHub only queued among the finished ones', async () => {
    setStore('tasks', 't1', 'finishedTurn', { at: 5 });
    mocks.getPullRequestDetails.mockResolvedValue(pr());
    mocks.mergePullRequestForTask.mockResolvedValue(false);
    await mergeFinishRequest('t1');
    expect(store.tasks.t1?.finishedTurn).toEqual({ at: 5 });
  });

  it('refuses a PR at another commit than the one requested', async () => {
    mocks.getPullRequestDetails.mockResolvedValue(pr({ headRefOid: 'fff9999eee8888' }));
    await mergeFinishRequest('t1');
    expect(mocks.mergePullRequestForTask).not.toHaveBeenCalled();
    expect(finishRuntime('t1').note).toContain('not at the requested commit');
  });

  it('never merges locally by itself after the pull request was closed', async () => {
    setStore('tasks', 't1', 'finishRequest', request(true));
    mocks.getPullRequestDetails.mockResolvedValue(pr({ state: 'CLOSED' }));
    await mergeFinishRequest('t1', { unattended: true });
    expect(mocks.mergeTask).not.toHaveBeenCalled();
    expect(finishRuntime('t1').note).toBe(
      'Automatic merge stopped: PR #7 was closed; merging locally needs your click.',
    );
  });

  it('stops an automatic merge GitHub only queued, and takes back the approval', async () => {
    setStore('tasks', 't1', 'finishRequest', request(true));
    mocks.getPullRequestDetails.mockResolvedValue(pr());
    mocks.mergePullRequestForTask.mockResolvedValue(false);
    await mergeFinishRequest('t1', { unattended: true });
    expect(finishRuntime('t1')).toEqual({
      note: 'GitHub accepted the merge but has not merged it yet.',
    });
    expect(finishRequest('t1')?.userApproved).toBe(false);
  });
});

it('never merges locally past a pull request opened since the last probe', async () => {
  mocks.searchTaskPrs.mockImplementation(async () => {
    setStore('tasks', 't1', 'prUrl', PR_URL);
    return 'done';
  });
  mocks.getPullRequestDetails.mockResolvedValue(pr({ headRefOid: 'fff9999eee8888' }));
  await mergeFinishRequest('t1');
  expect(mocks.mergeTask).not.toHaveBeenCalled();
  expect(mocks.mergePullRequestForTask).not.toHaveBeenCalled();
});

it.each(['failed', 'logged-out'])(
  'never merges locally while GitHub cannot say whether there is a pull request: %s',
  async (search) => {
    mocks.searchTaskPrs.mockResolvedValue(search);
    await mergeFinishRequest('t1');
    expect(mocks.mergeTask).not.toHaveBeenCalled();
    expect(finishRuntime('t1').note).toContain('GitHub could not be asked');
  },
);

it('never merges a pull request found only now, before the card waited for its checks', async () => {
  mocks.searchTaskPrs.mockImplementation(async () => {
    setStore('tasks', 't1', 'prUrl', PR_URL);
    return 'done';
  });
  mocks.getPullRequestDetails.mockResolvedValue(pr());
  await mergeFinishRequest('t1');
  expect(mocks.mergePullRequestForTask).not.toHaveBeenCalled();
  expect(mocks.mergeTask).not.toHaveBeenCalled();
  expect(finishRuntime('t1').note).toBe('PR #7 was opened since; Merge PR waits for its checks.');
});
