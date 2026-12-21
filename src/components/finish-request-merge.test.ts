import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import type { PullRequestDetails } from '../ipc/types';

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
const { finishRequest, finishRuntime } = await import('../store/finish-request-state');
const { mergeFinishRequest } = await import('./finish-request-merge');

const SHA = 'abc1234def5678';
const PR_URL = 'https://github.com/acme/app/pull/7';
let headSha = SHA;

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
      : undefined,
  );
  mocks.searchTaskPrs.mockResolvedValue('done');
  mocks.mergeTask.mockResolvedValue(undefined);
  mocks.mergePullRequestForTask.mockResolvedValue(true);
  mocks.closeIfMergedClean.mockResolvedValue(true);
});

describe('mergeFinishRequest locally', () => {
  it('merges the branch, never setting aside edits in the main checkout', async () => {
    await mergeFinishRequest('t1');
    expect(mocks.mergeTask).toHaveBeenCalledWith('t1', {
      cleanup: true,
      allowDirtyTarget: false,
    });
    expect(finishRequest('t1')).toBeUndefined();
  });

  it('keeps the task open when the project does not close tasks on merge', async () => {
    setStore('projects', 0, 'closeTaskOnMerge', false);
    await mergeFinishRequest('t1', true);
    expect(mocks.mergeTask).toHaveBeenCalledWith('t1', {
      cleanup: false,
      allowDirtyTarget: false,
    });
  });

  it('keeps the branch, and so the task, when the project keeps branches on close', async () => {
    setStore('projects', 0, 'deleteBranchOnClose', false);
    await mergeFinishRequest('t1');
    expect(mocks.mergeTask).toHaveBeenCalledWith('t1', {
      cleanup: false,
      allowDirtyTarget: false,
    });
  });

  it('reminds the user of the issues to close by hand once merged', async () => {
    setStore('tasks', 't1', 'finishRequest', { ...request(), closes: [12, 13] });
    await mergeFinishRequest('t1');
    expect(finishRuntime('t1')).toEqual({});
    expect(mocks.showNotification).toHaveBeenCalledWith(
      'Merged Thing. Close by hand: #12, #13',
      expect.anything(),
    );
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

  it('refuses a PR at another commit than the one requested', async () => {
    mocks.getPullRequestDetails.mockResolvedValue(pr({ headRefOid: 'fff9999eee8888' }));
    await mergeFinishRequest('t1');
    expect(mocks.mergePullRequestForTask).not.toHaveBeenCalled();
    expect(finishRuntime('t1').note).toContain('not at the requested commit');
  });

  it('never merges locally by itself after the pull request was closed', async () => {
    setStore('tasks', 't1', 'finishRequest', request(true));
    mocks.getPullRequestDetails.mockResolvedValue(pr({ state: 'CLOSED' }));
    await mergeFinishRequest('t1', true);
    expect(mocks.mergeTask).not.toHaveBeenCalled();
    expect(finishRuntime('t1').note).toBe(
      'Automatic merge stopped: PR #7 was closed; merging locally needs your click.',
    );
  });

  it('stops an automatic merge GitHub only queued, and takes back the approval', async () => {
    setStore('tasks', 't1', 'finishRequest', request(true));
    mocks.getPullRequestDetails.mockResolvedValue(pr());
    mocks.mergePullRequestForTask.mockResolvedValue(false);
    await mergeFinishRequest('t1', true);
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

it('never merges a pull request found only now, before the card waited for its checks', async () => {
  mocks.searchTaskPrs.mockImplementation(async () => {
    setStore('tasks', 't1', 'prUrl', PR_URL);
    return 'done';
  });
  mocks.getPullRequestDetails.mockResolvedValue(pr());
  await mergeFinishRequest('t1');
  expect(mocks.mergePullRequestForTask).not.toHaveBeenCalled();
  expect(mocks.mergeTask).not.toHaveBeenCalled();
  expect(finishRuntime('t1').note).toBe('PR #7 was opened since; Merge waits for its checks.');
});
