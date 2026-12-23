import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { getPrChecks } from './pr-checks-state';
import { getProject } from './projects';
import { readCloseLosses } from './task-close-losses';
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

  it('needs no base to compare with when the branch stays or files are at stake', async () => {
    worktree({ status: { base_branch: null, ...dirty } });
    expect(await readCloseLosses(task)).toEqual([
      'There are uncommitted changes that will be permanently lost.',
    ]);
    worktree({ status: { base_branch: null } });
    vi.mocked(getProject).mockReturnValue({ deleteBranchOnClose: false } as never);
    expect(await readCloseLosses(task)).toEqual([]);
  });

  it('counts files of a repository cloned into the worktree, not of one linked into it', async () => {
    worktree({
      files: [
        { path: 'api/server.ts', status: 'M' },
        { path: 'web/draft.ts', status: 'M' },
      ],
      nested: [{ name: 'api', linked: true }, { name: 'web' }],
    });
    expect(await readCloseLosses(task)).toEqual([
      '1 uncommitted changed file (web/draft.ts) will be permanently lost.',
    ]);
  });

  it.each([
    ['task/one', []],
    // On no branch, the commits are lost with the worktree.
    [null, ['This branch has 2 commits that are not in main.']],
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
      ['another branch checked out', {}, { current_branch: 'other' }],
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
