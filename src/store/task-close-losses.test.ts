import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import type { NestedWork } from '../ipc/types';
import { getPrChecks } from './pr-checks-state';
import { getProject } from './projects';
import { readCloseLosses, readMergeLeftovers } from './task-close-losses';
import type { Task } from './types';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn() }));
vi.mock('./pr-checks-state', () => ({ getPrChecks: vi.fn() }));
vi.mock('./projects', () => ({ getProject: vi.fn() }));

const task = {
  id: 'task',
  branchName: 'task/one',
  worktreePath: '/repo/.worktrees/one',
  baseBranch: 'main',
  gitIsolation: 'worktree',
} as Task;

/** What git answers about the worktree; a fact set to an Error fails to load. */
function worktree(facts: {
  status?: object | Error;
  files?: { path: string; status: string }[] | Error;
  nested?: { name: string; linked?: boolean }[];
  nestedWork?: NestedWork[] | Error;
  commits?: number | Error;
}) {
  const or = <T>(value: T | Error) => {
    if (value instanceof Error) throw value;
    return value;
  };
  vi.mocked(invoke).mockImplementation(async (channel: string) => {
    switch (channel) {
      case IPC.GetWorktreeStatus:
        return {
          current_branch: 'task/one',
          base_branch: 'main',
          head_sha: 'head',
          has_uncommitted_changes: false,
          has_committed_changes: false,
          has_commits_ahead: false,
          ...or(facts.status ?? {}),
        };
      case IPC.GetUncommittedChangedFiles:
        return or(facts.files ?? []);
      case IPC.GetNestedRepos:
        return facts.nested ?? [];
      case IPC.GetNestedWork:
        return or(facts.nestedWork ?? []);
      case IPC.GetBranchCommits:
        return Array.from({ length: or(facts.commits ?? 0) }, (_, i) => ({ hash: `${i}` }));
      default:
        return undefined;
    }
  });
}

const dirty = { has_uncommitted_changes: true };
const ahead = { has_committed_changes: true, has_commits_ahead: true };

describe('readCloseLosses', () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    vi.mocked(getPrChecks).mockReset();
    vi.mocked(getProject).mockReset();
  });

  it('finds nothing to lose in a clean worktree on its base', async () => {
    worktree({});
    expect(await readCloseLosses(task)).toEqual([]);
  });

  it.each([
    [
      [{ path: 'a.ts', status: 'M' }],
      '1 uncommitted changed file (a.ts) will be permanently lost.',
    ],
    [
      [{ path: 'a.ts', status: '?' }],
      '1 uncommitted changed file (a.ts), a new file, will be permanently lost.',
    ],
    [
      [
        { path: 'a.ts', status: 'M' },
        { path: 'b.ts', status: '?' },
      ],
      '2 uncommitted changed files (a.ts, b.ts), 1 of them new, will be permanently lost.',
    ],
  ])('names the uncommitted files', async (files, sentence) => {
    worktree({ status: dirty, files });
    expect(await readCloseLosses(task)).toEqual([sentence]);
  });

  it.each([
    [1, 'This branch has 1 commit that is not in main.'],
    [3, 'This branch has 3 commits that are not in main.'],
  ])('counts the unmerged commits (%i)', async (commits, sentence) => {
    worktree({ status: ahead, commits });
    expect(await readCloseLosses(task)).toEqual([sentence]);
  });

  it('counts none when the base has their changes, yet mentions them', async () => {
    worktree({ status: { ...ahead, has_committed_changes: false } });
    expect(await readCloseLosses(task)).toEqual([
      'This branch has commits outside the history of main.',
    ]);
  });

  it('still warns when the details cannot be read', async () => {
    worktree({
      status: { ...dirty, ...ahead },
      files: new Error('no'),
      commits: new Error('no'),
    });
    expect(await readCloseLosses(task)).toEqual([
      'There are uncommitted changes that will be permanently lost.',
      'This branch has commits outside the history of main.',
    ]);
  });

  it('says so when the worktree cannot be checked at all', async () => {
    const error = new Error('git failed');
    worktree({ status: error, files: error, commits: error });
    expect(await readCloseLosses(task)).toEqual([
      'Could not check the worktree for work that would be lost.',
    ]);
  });

  it('says so when git cannot read the worktree, which main reports as no changes', async () => {
    const unreadable = { current_branch: null, base_branch: null, head_sha: undefined };
    worktree({ status: unreadable, files: new Error('git failed') });
    vi.mocked(getProject).mockReturnValue({ deleteBranchOnClose: false } as never);
    expect(await readCloseLosses(task)).toEqual([
      'Could not check the worktree for work that would be lost.',
    ]);
  });

  it('says so when the branch has no base to compare its commits with', async () => {
    const unknown = { base_branch: null, has_commits_ahead: undefined };
    const unchecked = 'Could not check whether this branch has commits that would be lost.';
    worktree({ status: unknown });
    expect(await readCloseLosses(task)).toEqual([unchecked]);
    worktree({ status: { ...unknown, ...dirty } });
    expect(await readCloseLosses(task)).toEqual([
      'There are uncommitted changes that will be permanently lost.',
      unchecked,
    ]);
    // A branch that stays keeps its commits.
    worktree({ status: unknown });
    vi.mocked(getProject).mockReturnValue({ deleteBranchOnClose: false } as never);
    expect(await readCloseLosses(task)).toEqual([]);
  });

  it('tells the work in repositories inside the worktree from its own', async () => {
    const file = (path: string, status = 'M') =>
      ({ path, status, lines_added: 1, lines_removed: 0, committed: false }) as const;
    worktree({
      // `api` is linked and stays; `libs/sync` is not at the top level, so git lists the folder.
      files: [file('api/server.ts'), file('web/draft.ts'), file('libs/sync/', '?'), file('own.ts')],
      nested: [{ name: 'api', linked: true }, { name: 'web' }],
      nestedWork: [
        { path: 'libs/sync', work: { commits: 1, stashes: 0, files: [] } },
        { path: 'web', work: { commits: 2, stashes: 1, files: [file('draft.ts')] } },
        { path: 'wip', work: { commits: 0, stashes: 2, files: [] } },
        { path: 'zoo', work: null },
      ],
    });
    expect(await readCloseLosses(task)).toEqual([
      '1 uncommitted changed file (own.ts) will be permanently lost.',
      'The repository libs/sync in this worktree has 1 commit that is on no remote.',
      'The repository web in this worktree has 2 commits that are on no remote, 1 stash and 1 uncommitted changed file (draft.ts).',
      'The repository wip in this worktree has 2 stashes.',
      'Could not check the repository zoo for work that would be lost.',
    ]);
    worktree({ nestedWork: new Error('no') });
    expect(await readCloseLosses(task)).toEqual([
      'Could not check the repositories inside this worktree for work that would be lost.',
    ]);
  });

  it('says so when the worktree cannot be read, whatever else fails with it', async () => {
    worktree({ status: { base_branch: null, head_sha: undefined }, nestedWork: new Error('no') });
    expect(await readCloseLosses(task)).toEqual([
      'Could not check the worktree for work that would be lost.',
    ]);
  });

  // As in a rebase that stopped: the task's branch is not checked out, and closing deletes it.
  it('counts commits only the task branch has while the worktree is elsewhere', async () => {
    const elsewhere = { ...ahead, current_branch: 'other', task_branch_commits: 3 };
    worktree({ status: elsewhere, commits: 5 });
    // The five are on the other branch, which stays.
    expect(await readCloseLosses(task)).toEqual([
      'The branch task/one has 3 commits that are on no other branch.',
    ]);
    worktree({ status: { ...elsewhere, current_branch: null }, commits: 1 });
    expect(await readCloseLosses(task)).toEqual([
      'The worktree is on no branch and has 1 commit that is not in main.',
      'The branch task/one has 3 commits that are on no other branch.',
    ]);
    worktree({ status: elsewhere });
    vi.mocked(getProject).mockReturnValue({ deleteBranchOnClose: false } as never);
    expect(await readCloseLosses(task)).toEqual([]);
  });

  it.each([
    ['task/one', []],
    // On no branch, the commits are lost with the worktree.
    [null, ['The worktree is on no branch and has 2 commits that are not in main.']],
  ])('loses no commits where the project keeps branches (on %s)', async (branch, losses) => {
    vi.mocked(getProject).mockReturnValue({ deleteBranchOnClose: false } as never);
    worktree({ status: { ...ahead, current_branch: branch }, commits: 2 });
    expect(await readCloseLosses(task)).toEqual(losses);
  });

  describe('with a merged pull request', () => {
    const checks = (over: object) =>
      vi.mocked(getPrChecks).mockReturnValue({ merged: true, headSha: 'head', ...over } as never);

    it('takes the commits it merged as safe, whatever the merge made of them', async () => {
      checks({});
      worktree({ status: { ...dirty, ...ahead }, commits: 3 });
      expect(await readCloseLosses(task)).toEqual([
        'There are uncommitted changes that will be permanently lost.',
      ]);
    });

    it.each([
      ['a later commit', { headSha: 'older' }, {}],
      ['an unknown merged commit', { headSha: undefined }, { head_sha: undefined }],
      ['a pull request still open', { merged: false }, {}],
    ])('still counts them with %s', async (_, pr, status) => {
      checks(pr);
      worktree({ status: { ...ahead, ...status }, commits: 3 });
      expect(await readCloseLosses(task)).toEqual([
        'This branch has 3 commits that are not in main.',
      ]);
    });
  });

  it.each([{ gitIsolation: 'direct' }, { gitIsolation: 'none' }, { externalWorktree: true }])(
    'asks git nothing about a worktree that stays: %j',
    async (kind) => {
      expect(await readCloseLosses({ ...task, ...kind } as Task)).toEqual([]);
      expect(invoke).not.toHaveBeenCalled();
    },
  );
});

describe('readMergeLeftovers', () => {
  const files = [
    { path: 'a.ts', status: 'M' },
    { path: 'web/b.ts', status: '?' },
  ];

  it('names what a merge does not take along, and nothing else', async () => {
    worktree({ status: ahead, commits: 3 });
    expect(await readMergeLeftovers(task)).toEqual([]);
    const work = { commits: 0, stashes: 0, files: [] };
    worktree({
      status: { ...dirty, ...ahead },
      files,
      nested: [{ name: 'web' }],
      nestedWork: [{ path: 'web', work: { ...work, commits: 1 } }],
    });
    expect(await readMergeLeftovers(task)).toEqual([
      'The worktree has 1 uncommitted changed file (a.ts).',
      'The repository web in this worktree has 1 commit that is on no remote.',
    ]);
    worktree({ status: dirty, files: new Error('no') });
    expect(await readMergeLeftovers(task)).toEqual(['The worktree has uncommitted changes.']);
  });

  it('takes a worktree for one with work when it cannot tell', async () => {
    const unchecked = ['Could not check the worktree for work that would be lost.'];
    worktree({ status: new Error('no') });
    expect(await readMergeLeftovers(task)).toEqual(unchecked);
    worktree({ status: { current_branch: null, base_branch: null, head_sha: undefined } });
    expect(await readMergeLeftovers(task)).toEqual(unchecked);
    // The merge takes the task's branch, so commits made here would go unmerged.
    worktree({ status: { current_branch: null } });
    expect(await readMergeLeftovers(task)).toEqual(["The worktree is not on this task's branch."]);
  });
});
