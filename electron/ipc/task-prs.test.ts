import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockListOpenPrUrls, mockFindNestedRepos, mockGetMainBranch, mockFetchPrHead, mockExec } =
  vi.hoisted(() => ({
    mockListOpenPrUrls: vi.fn(),
    mockFindNestedRepos: vi.fn(),
    mockGetMainBranch: vi.fn(),
    mockFetchPrHead: vi.fn(),
    mockExec: vi.fn(),
  }));

vi.mock('./pr-checks.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./pr-checks.js')>()),
  listOpenPrUrlsForBranch: mockListOpenPrUrls,
  fetchPrHead: mockFetchPrHead,
}));
vi.mock('./nested-repos.js', () => ({ findNestedRepos: mockFindNestedRepos }));
vi.mock('./git.js', () => ({ getMainBranch: mockGetMainBranch }));
vi.mock('./git-exec.js', () => ({ exec: mockExec, MAX_BUFFER: 1024 }));

import { detectTaskPrs } from './task-prs.js';
import { __resetRemotesForTests } from './git-remotes.js';

const prsByRepo = new Map<string, string[] | Error>();

beforeEach(() => {
  vi.clearAllMocks();
  __resetRemotesForTests();
  prsByRepo.clear();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  mockGetMainBranch.mockResolvedValue('main');
  mockFindNestedRepos.mockResolvedValue([]);
  mockExec.mockResolvedValue({ stdout: '' });
  mockListOpenPrUrls.mockImplementation((repoPath: string, branch: string) => {
    const result = prsByRepo.get(`${repoPath}@${branch}`) ?? [];
    return result instanceof Error ? Promise.reject(result) : Promise.resolve(result);
  });
});

describe('detectTaskPrs', () => {
  it('uses the first branch PR as primary and keeps further ones as extras', async () => {
    prsByRepo.set('/wt@task/x', ['https://github.com/a/b/pull/1', 'https://github.com/a/b/pull/2']);

    await expect(detectTaskPrs('/wt', 'task/x')).resolves.toEqual({
      url: 'https://github.com/a/b/pull/1',
      extras: [{ url: 'https://github.com/a/b/pull/2' }],
    });
  });

  it('adds PRs of nested repositories labelled with their folder', async () => {
    mockFindNestedRepos.mockResolvedValue([
      { name: 'api', branch: 'feature/api' },
      { name: 'web', branch: 'feature/web' },
    ]);
    prsByRepo.set('/wt/api@feature/api', ['https://github.com/a/api/pull/7']);
    prsByRepo.set('/wt/web@feature/web', ['https://github.com/a/web/pull/8']);

    await expect(detectTaskPrs('/wt', 'task/x')).resolves.toEqual({
      url: null,
      extras: [
        { url: 'https://github.com/a/api/pull/7', repo: 'api' },
        { url: 'https://github.com/a/web/pull/8', repo: 'web' },
      ],
    });
  });

  it('skips nested repositories on their main branch or a detached HEAD', async () => {
    mockFindNestedRepos.mockResolvedValue([
      { name: 'api', branch: 'main' },
      { name: 'web', branch: 'HEAD' },
    ]);

    await expect(detectTaskPrs('/wt', 'task/x')).resolves.toEqual({ url: null, extras: [] });
    expect(mockListOpenPrUrls).toHaveBeenCalledTimes(1);
    expect(mockListOpenPrUrls).toHaveBeenCalledWith('/wt', 'task/x');
  });

  it('keeps the task PRs and names a nested repository that fails', async () => {
    mockFindNestedRepos.mockResolvedValue([{ name: 'api', branch: 'feature/api' }]);
    prsByRepo.set('/wt@task/x', ['https://github.com/a/b/pull/1']);
    prsByRepo.set('/wt/api@feature/api', new Error('no GitHub remote'));

    await expect(detectTaskPrs('/wt', 'task/x')).resolves.toEqual({
      url: 'https://github.com/a/b/pull/1',
      extras: [],
      failedRepos: ['api'],
    });
  });

  it('keeps nested PRs when the task repository is not on GitHub', async () => {
    mockFindNestedRepos.mockResolvedValue([{ name: 'api', branch: 'feature/api' }]);
    prsByRepo.set(
      '/wt@task/x',
      Object.assign(new Error('gh failed'), {
        // gh 2.101's wording; its `gh auth login` hint must not read as logged out.
        stderr:
          'none of the git remotes configured for this repository point to a known GitHub host. To tell gh about a new GitHub host, please use `gh auth login`',
      }),
    );
    prsByRepo.set('/wt/api@feature/api', ['https://github.com/a/api/pull/7']);

    await expect(detectTaskPrs('/wt', 'task/x')).resolves.toEqual({
      url: null,
      extras: [{ url: 'https://github.com/a/api/pull/7', repo: 'api' }],
      failedRepos: ['.'],
    });
  });

  it('propagates a missing gh met in a nested repository', async () => {
    const err = Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT', path: 'gh' });
    mockFindNestedRepos.mockResolvedValue([{ name: 'api', branch: 'feature/api' }]);
    prsByRepo.set('/wt/api@feature/api', err);

    await expect(detectTaskPrs('/wt', 'task/x')).rejects.toBe(err);
  });

  it('names a nested repository on a host gh is not logged into as failed', async () => {
    mockFindNestedRepos.mockResolvedValue([{ name: 'api', branch: 'feature/api' }]);
    prsByRepo.set('/wt@task/x', ['https://github.com/a/b/pull/1']);
    prsByRepo.set(
      '/wt/api@feature/api',
      Object.assign(new Error('gh failed'), { stderr: 'authentication required' }),
    );

    await expect(detectTaskPrs('/wt', 'task/x')).resolves.toEqual({
      url: 'https://github.com/a/b/pull/1',
      extras: [],
      failedRepos: ['api'],
    });
  });

  it.each([
    ['missing', Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' })],
    [
      'logged out',
      Object.assign(new Error('gh failed'), { stderr: 'You are not logged into any GitHub hosts' }),
    ],
    [
      'never logged in',
      Object.assign(new Error('gh failed'), {
        stderr: 'To get started with GitHub CLI, please run:  gh auth login',
      }),
    ],
  ])('propagates a %s gh so detection can be disabled', async (_, err) => {
    prsByRepo.set('/wt@task/x', err);

    await expect(detectTaskPrs('/wt', 'task/x')).rejects.toBe(err);
  });

  describe('with the task branch pushed under another name', () => {
    const tip = 'c0ffee';
    // `git push origin HEAD:2026-12-02-fix-login` from the task worktree.
    let remoteRefsAtTip: string[];
    let refsHoldingTip: string[];
    // `git reflog show --format=%H%x00%gs refs/heads/task/x`, newest first.
    let reflog: string[];
    const refReads = () => mockExec.mock.calls.filter(([, args]) => args[0] === 'for-each-ref');

    beforeEach(() => {
      remoteRefsAtTip = ['origin/2026-12-02-fix-login'];
      refsHoldingTip = ['refs/heads/task/x', 'refs/remotes/origin/2026-12-02-fix-login'];
      reflog = [`${tip}\0commit: fix login`, 'a1b2c3\0branch: Created from main'];
      mockExec.mockImplementation((_cmd: string, args: string[]) => {
        const lines = (refs: string[]) => Promise.resolve({ stdout: refs.join('\n') + '\n' });
        if (args[0] === 'remote') return lines(['origin\tgit@github.com:a/b.git (fetch)']);
        if (args[0] === 'reflog') return lines(args.includes('refs/heads/task/x') ? reflog : []);
        if (args.includes('--points-at'))
          return lines(remoteRefsAtTip.map((r) => `refs/remotes/${r}`));
        if (args.includes('--contains')) return lines(refsHoldingTip);
        if (args.includes('refs/heads/task/x')) return lines([`refs/heads/task/x ${tip}`]);
        return Promise.resolve({ stdout: '' });
      });
    });

    // Startup detects every task's PRs at once.
    it('looks for no pushed names in a repository without remotes', async () => {
      mockExec.mockResolvedValue({ stdout: '' });

      await expect(detectTaskPrs('/wt', 'task/x')).resolves.toEqual({ url: null, extras: [] });
      expect(mockExec.mock.calls.map(([, args]) => (args as string[])[0])).toEqual(['remote']);
    });

    it('finds the PR opened from the pushed name', async () => {
      prsByRepo.set('/wt@2026-12-02-fix-login', ['https://github.com/a/b/pull/3']);

      await expect(detectTaskPrs('/wt', 'task/x')).resolves.toEqual({
        url: 'https://github.com/a/b/pull/3',
        extras: [],
      });
      expect(mockListOpenPrUrls).toHaveBeenCalledWith('/wt', '2026-12-02-fix-login');
    });

    it('lists the PRs of every pushed name, each name once', async () => {
      remoteRefsAtTip = ['origin/2026-a', 'fork/2026-a', 'fork/2026-b'];
      refsHoldingTip = [
        'refs/heads/task/x',
        'refs/remotes/origin/2026-a',
        'refs/remotes/fork/2026-a',
        'refs/remotes/fork/2026-b',
      ];
      prsByRepo.set('/wt@2026-a', [
        'https://github.com/a/b/pull/3',
        'https://github.com/a/b/pull/4',
      ]);
      prsByRepo.set('/wt@2026-b', ['https://github.com/a/b/pull/5']);

      await expect(detectTaskPrs('/wt', 'task/x')).resolves.toEqual({
        url: 'https://github.com/a/b/pull/3',
        extras: [
          { url: 'https://github.com/a/b/pull/4' },
          { url: 'https://github.com/a/b/pull/5' },
        ],
      });
      expect(mockListOpenPrUrls).toHaveBeenCalledTimes(3);
    });

    it('keeps the PR also pushed under the task name without asking again', async () => {
      prsByRepo.set('/wt@task/x', ['https://github.com/a/b/pull/1']);

      await expect(detectTaskPrs('/wt', 'task/x')).resolves.toMatchObject({
        url: 'https://github.com/a/b/pull/1',
      });
      expect(mockListOpenPrUrls).toHaveBeenCalledTimes(1);
    });

    it('finds it when the task branch was also pushed under its own name', async () => {
      remoteRefsAtTip = ['origin/task/x', 'origin/2026-12-02-fix-login'];
      refsHoldingTip.push('refs/remotes/origin/task/x');
      prsByRepo.set('/wt@2026-12-02-fix-login', ['https://github.com/a/b/pull/3']);

      await expect(detectTaskPrs('/wt', 'task/x')).resolves.toEqual({
        url: 'https://github.com/a/b/pull/3',
        extras: [],
      });
      expect(mockListOpenPrUrls).toHaveBeenCalledTimes(2);
    });

    // Not even its own: the coordinator's branch would pass the same way.
    it('ignores a pushed name a local branch of that name holds too', async () => {
      refsHoldingTip.push('refs/heads/2026-12-02-fix-login');
      prsByRepo.set('/wt@2026-12-02-fix-login', ['https://github.com/a/b/pull/3']);

      await expect(detectTaskPrs('/wt', 'task/x')).resolves.toEqual({ url: null, extras: [] });
    });

    it('ignores a pushed name when a branch below the missing task branch holds the tip', async () => {
      mockExec.mockResolvedValue({ stdout: `refs/heads/task/x/child ${tip}\n` });

      await expect(detectTaskPrs('/wt', 'task/x')).resolves.toEqual({ url: null, extras: [] });
      expect(refReads()).toHaveLength(1);
    });

    it('still adopts a printed PR link of its own when a pushed name cannot be looked up', async () => {
      const printed = 'https://github.com/a/b/pull/3';
      prsByRepo.set('/wt@2026-12-02-fix-login', new Error('HTTP 502'));
      mockFetchPrHead.mockResolvedValue({
        state: 'OPEN',
        headRefOid: tip,
        headRefName: '2026-12-02-fix-login',
      });

      await expect(detectTaskPrs('/wt', 'task/x', { printedPrUrl: printed })).resolves.toEqual({
        url: printed,
        extras: [],
      });
    });

    it('stays unlisted when a pushed name failed and the printed PR is not its own', async () => {
      prsByRepo.set('/wt@2026-12-02-fix-login', new Error('HTTP 502'));
      mockFetchPrHead.mockResolvedValue({ state: 'CLOSED', headRefOid: tip, headRefName: 'x' });

      await expect(
        detectTaskPrs('/wt', 'task/x', { printedPrUrl: 'https://github.com/a/b/pull/3' }),
      ).resolves.toEqual({ url: null, extras: [], failedRepos: ['.'] });
    });

    it('takes no PR the pushed name has none of, such as a stranger’s fork PR', async () => {
      // listOpenPrUrlsForBranch drops fork PRs whose owner is none of the remotes.
      await expect(detectTaskPrs('/wt', 'task/x')).resolves.toEqual({ url: null, extras: [] });
      expect(mockListOpenPrUrls).toHaveBeenCalledWith('/wt', '2026-12-02-fix-login');
    });

    it.each([
      // A task without commits of its own sits at the tip of main and its other branches.
      [
        'main and another branch at the tip of a task without commits',
        ['origin/main', 'origin/HEAD', 'origin/feature/y'],
        [
          'refs/heads/task/x',
          'refs/heads/main',
          'refs/remotes/origin/HEAD',
          'refs/remotes/origin/main',
          'refs/remotes/origin/feature/y',
        ],
      ],
      [
        'main known only on the remote',
        ['origin/main'],
        ['refs/heads/task/x', 'refs/remotes/origin/main'],
      ],
      // A child of a coordinator starts at the coordinator's branch.
      [
        'the coordinator branch of a child without commits',
        ['origin/task/parent'],
        ['refs/heads/task/x', 'refs/heads/task/parent', 'refs/remotes/origin/task/parent'],
      ],
      [
        'a branch whose tip was merged to main',
        ['origin/2026-12-02-fix-login'],
        [
          'refs/heads/task/x',
          'refs/remotes/origin/2026-12-02-fix-login',
          'refs/remotes/origin/main',
        ],
      ],
    ])('ignores %s', async (_, atTip, holding) => {
      remoteRefsAtTip = atTip;
      refsHoldingTip = holding;
      for (const name of ['main', 'feature/y', 'task/parent', '2026-12-02-fix-login']) {
        prsByRepo.set(`/wt@${name}`, ['https://github.com/a/b/pull/66']);
      }

      await expect(detectTaskPrs('/wt', 'task/x')).resolves.toEqual({ url: null, extras: [] });
      expect(mockListOpenPrUrls).toHaveBeenCalledTimes(1);
    });

    // `git worktree add -b task/x <path> origin/develop` without a local develop and
    // with the base unknown: only copies hold the tip, yet the task made none of it.
    it.each([
      ['created there', [`${tip}\0branch: Created from origin/develop`]],
      [
        'fast-forwarded there by a pull',
        [`${tip}\0pull: Fast-forward`, 'a1b2c3\0commit: wip', 'f00d\0branch: Created from main'],
      ],
      ['reset there', [`${tip}\0reset: moving to origin/develop`]],
      [
        'rebased there without commits of its own',
        [`${tip}\0rebase (finish): refs/heads/task/x onto ${tip}`],
      ],
      ['moved there by a local push', [`${tip}\0push`]],
      ['moved there by a local fetch', [`${tip}\0fetch . origin/develop:task/x: storing ref`]],
      ['left without reflog', []],
    ])('ignores the shared branch a task without commits was %s', async (_, entries) => {
      remoteRefsAtTip = ['origin/develop'];
      refsHoldingTip = ['refs/heads/task/x', 'refs/remotes/origin/develop'];
      reflog = entries;
      prsByRepo.set('/wt@develop', ['https://github.com/a/b/pull/66']);

      await expect(detectTaskPrs('/wt', 'task/x')).resolves.toEqual({ url: null, extras: [] });
      expect(mockListOpenPrUrls).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['an amend', `${tip}\0commit (amend): fix login`],
      ['a merge it made', `${tip}\0merge origin/main: Merge made by the 'ort' strategy.`],
      ['a rebase of its own commits', `${tip}\0rebase (finish): refs/heads/task/x onto 0ddba11`],
    ])('finds the PR of a pushed name whose tip the task made by %s', async (_, entry) => {
      reflog = [entry];
      prsByRepo.set('/wt@2026-12-02-fix-login', ['https://github.com/a/b/pull/3']);

      await expect(detectTaskPrs('/wt', 'task/x')).resolves.toMatchObject({
        url: 'https://github.com/a/b/pull/3',
      });
    });

    it('ignores the base branch on another remote than the one it was given with', async () => {
      remoteRefsAtTip = ['origin/release', 'upstream/release'];
      refsHoldingTip = [
        'refs/heads/task/x',
        'refs/remotes/origin/release',
        'refs/remotes/upstream/release',
      ];
      prsByRepo.set('/wt@release', ['https://github.com/a/b/pull/66']);

      await expect(
        detectTaskPrs('/wt', 'task/x', { baseBranch: 'origin/release' }),
      ).resolves.toEqual({ url: null, extras: [] });
      expect(mockListOpenPrUrls).toHaveBeenCalledTimes(1);
    });

    it('ignores the base branch the task was started from', async () => {
      remoteRefsAtTip = ['origin/release'];
      refsHoldingTip = ['refs/heads/task/x', 'refs/remotes/origin/release'];
      prsByRepo.set('/wt@release', ['https://github.com/a/b/pull/66']);

      await expect(
        detectTaskPrs('/wt', 'task/x', { baseBranch: 'origin/release' }),
      ).resolves.toEqual({ url: null, extras: [] });
      expect(mockListOpenPrUrls).toHaveBeenCalledTimes(1);
    });

    it('names the task repository as not listed when a pushed name cannot be looked up', async () => {
      prsByRepo.set('/wt@2026-12-02-fix-login', new Error('HTTP 502'));

      await expect(detectTaskPrs('/wt', 'task/x')).resolves.toEqual({
        url: null,
        extras: [],
        failedRepos: ['.'],
      });
    });

    it('names the task repository as not listed when git cannot list its pushed names', async () => {
      mockExec.mockRejectedValue(new Error('fatal: bad object'));

      await expect(detectTaskPrs('/wt', 'task/x')).resolves.toEqual({
        url: null,
        extras: [],
        failedRepos: ['.'],
      });
    });

    it('propagates a logged-out gh met on a pushed name', async () => {
      const err = Object.assign(new Error('gh failed'), {
        stderr: 'You are not logged into any GitHub hosts',
      });
      prsByRepo.set('/wt@2026-12-02-fix-login', err);

      await expect(detectTaskPrs('/wt', 'task/x')).rejects.toBe(err);
    });

    it('asks nothing more when the task branch does not exist', async () => {
      mockExec.mockImplementation((_cmd: string, args: string[]) =>
        Promise.resolve({ stdout: args[0] === 'remote' ? 'origin\tgit@github.com:a/b.git\n' : '' }),
      );

      await expect(detectTaskPrs('/wt', 'task/x')).resolves.toEqual({ url: null, extras: [] });
      expect(refReads()).toHaveLength(1);
    });
  });

  describe('with a PR link the task printed', () => {
    const printed = 'https://github.com/a/b/pull/9';
    const head = 'abc123';
    const merge = 'merge1';
    // Refs `git for-each-ref --contains <head>` lists in the task worktree.
    let refsWithHead: string[];
    // Refs `git for-each-ref --contains <merge>` lists.
    let refsWithMerge: string[];
    // `git rev-list --first-parent refs/heads/task/x ^<base>` by base; a missing base fails.
    let ownLineAbove: Map<string, string[]>;

    // `git reflog show --format=%H%x00%gs refs/heads/task/x`, newest first.
    let reflog: string[];

    beforeEach(() => {
      mockFetchPrHead.mockResolvedValue({ state: 'OPEN', headRefOid: head, headRefName: 'fix/x' });
      refsWithHead = ['refs/heads/task/x', 'refs/remotes/origin/fix/x'];
      refsWithMerge = [];
      ownLineAbove = new Map();
      reflog = [`${head}\0commit: fix x`];
      mockExec.mockImplementation((_cmd: string, args: string[]) => {
        const lines = (refs: string[]) => Promise.resolve({ stdout: refs.join('\n') + '\n' });
        if (args[0] === 'reflog') return lines(args.includes('refs/heads/task/x') ? reflog : []);
        if (args[0] === 'rev-list') {
          const line = ownLineAbove.get(args[args.length - 1].slice(1));
          return line ? lines(line) : Promise.reject(new Error('fatal: bad revision'));
        }
        if (args.includes(merge)) return lines(refsWithMerge);
        return lines(args.includes(head) ? refsWithHead : []);
      });
    });

    // Created from `origin/develop` without a local develop, base unknown, and the
    // agent printed develop's own PR.
    it('ignores the shared branch PR a task without commits printed', async () => {
      mockFetchPrHead.mockResolvedValue({
        state: 'OPEN',
        headRefOid: head,
        headRefName: 'develop',
      });
      refsWithHead = ['refs/heads/task/x', 'refs/remotes/origin/develop'];
      reflog = [`${head}\0branch: Created from origin/develop`];

      await expect(detectTaskPrs('/wt', 'task/x', { printedPrUrl: printed })).resolves.toEqual({
        url: null,
        extras: [],
      });
    });

    it('retries when the task branch reflog cannot be read', async () => {
      mockExec.mockImplementation((_cmd: string, args: string[]) =>
        args[0] === 'reflog'
          ? Promise.reject(new Error('fatal: bad ref'))
          : Promise.resolve({ stdout: refsWithHead.join('\n') + '\n' }),
      );

      await expect(detectTaskPrs('/wt', 'task/x', { printedPrUrl: printed })).resolves.toEqual({
        url: null,
        extras: [],
        failedRepos: ['.'],
      });
    });

    it('adopts it when its head is the task branch pushed under another name', async () => {
      await expect(detectTaskPrs('/wt', 'task/x', { printedPrUrl: printed })).resolves.toEqual({
        url: printed,
        extras: [],
      });
      expect(mockExec).toHaveBeenCalledWith(
        'git',
        ['for-each-ref', '--contains', head, '--format=%(refname)', 'refs/heads', 'refs/remotes'],
        expect.objectContaining({ cwd: '/wt' }),
      );
    });

    it('adopts it when the task branch was also pushed under its own name', async () => {
      refsWithHead.push('refs/remotes/origin/task/x');

      await expect(
        detectTaskPrs('/wt', 'task/x', { printedPrUrl: printed }),
      ).resolves.toMatchObject({
        url: printed,
      });
    });

    it('adopts it when a local branch named after its head holds it too', async () => {
      refsWithHead.push('refs/heads/fix/x');

      await expect(
        detectTaskPrs('/wt', 'task/x', { printedPrUrl: printed }),
      ).resolves.toMatchObject({
        url: printed,
      });
    });

    it('ignores it without retrying when the worktree lacks its head commit', async () => {
      mockExec.mockImplementation((_cmd: string, args: string[]) =>
        args.includes(head)
          ? Promise.reject(new Error('error: no such commit abc123'))
          : Promise.resolve({ stdout: '' }),
      );

      await expect(detectTaskPrs('/wt', 'task/x', { printedPrUrl: printed })).resolves.toEqual({
        url: null,
        extras: [],
      });
    });

    it.each([
      ['the task branch does not hold its head', ['refs/remotes/origin/fix/x']],
      [
        'only a longer branch name ends in its head name',
        ['refs/heads/task/x', 'refs/remotes/origin/hot/fix/x'],
      ],
      // A sub-task holds its coordinator's commits, so the coordinator's PR head too.
      ['another branch holds its head too', ['refs/heads/task/x', 'refs/heads/task/parent']],
      ['its head is already on main', ['refs/heads/task/x', 'refs/remotes/origin/main']],
    ])('ignores it when %s', async (_, refs) => {
      refsWithHead = refs;

      await expect(detectTaskPrs('/wt', 'task/x', { printedPrUrl: printed })).resolves.toEqual({
        url: null,
        extras: [],
      });
    });

    // A child of a coordinator holds the coordinator's branch, so its PR head too.
    it('ignores the PR of the branch the task is based on', async () => {
      mockFetchPrHead.mockResolvedValue({
        state: 'OPEN',
        headRefOid: head,
        headRefName: 'task/parent',
      });
      refsWithHead = [
        'refs/heads/task/x',
        'refs/heads/task/parent',
        'refs/remotes/origin/task/parent',
      ];

      await expect(
        detectTaskPrs('/wt', 'task/x', { printedPrUrl: printed, baseBranch: 'task/parent' }),
      ).resolves.toEqual({ url: null, extras: [] });
    });

    it.each([
      ['does not exist', 'GraphQL: Could not resolve to a PullRequest with the number of 9.'],
      [
        'is in a repository gh cannot see',
        "GraphQL: Could not resolve to a Repository with the name 'a/b'.",
      ],
      ['is on a host gh is not logged into', 'authentication required'],
    ])('ignores it without retrying when it %s', async (_, stderr) => {
      mockFetchPrHead.mockRejectedValue(Object.assign(new Error('gh failed'), { stderr }));

      await expect(detectTaskPrs('/wt', 'task/x', { printedPrUrl: printed })).resolves.toEqual({
        url: null,
        extras: [],
      });
    });

    it('ignores it once closed unmerged', async () => {
      mockFetchPrHead.mockResolvedValue({
        state: 'CLOSED',
        headRefOid: head,
        headRefName: 'fix/x',
      });

      await expect(detectTaskPrs('/wt', 'task/x', { printedPrUrl: printed })).resolves.toEqual({
        url: null,
        extras: [],
      });
    });

    describe('once merged', () => {
      const merged = (mergeCommitOid: string) => ({
        state: 'MERGED',
        headRefOid: head,
        headRefName: 'fix/x',
        mergeCommitOid,
      });

      it('adopts it after a squash merge when its head is the task’s own', async () => {
        mockFetchPrHead.mockResolvedValue(merged(merge));

        await expect(detectTaskPrs('/wt', 'task/x', { printedPrUrl: printed })).resolves.toEqual({
          url: printed,
          extras: [],
        });
      });

      it('adopts it when only a fetched merge commit brought its head to main', async () => {
        mockFetchPrHead.mockResolvedValue(merged(merge));
        refsWithHead = ['refs/heads/task/x', 'refs/remotes/origin/main'];
        refsWithMerge = ['refs/remotes/origin/main'];
        ownLineAbove.set(`${merge}^1`, ['later', head]);

        await expect(detectTaskPrs('/wt', 'task/x', { printedPrUrl: printed })).resolves.toEqual({
          url: printed,
          extras: [],
        });
        expect(mockExec).toHaveBeenCalledWith(
          'git',
          ['rev-list', '--first-parent', 'refs/heads/task/x', `^${merge}^1`],
          expect.objectContaining({ cwd: '/wt' }),
        );
      });

      it.each([
        // The task branch was created from main after that PR merged, or the
        // head was on main before: the commit is not the task's own.
        ['the task branch got it from main too', ['later', merge], merge],
        ['main got its head by a push', [head], head],
        ['its merge commit was not fetched', undefined, 'unfetched'],
      ])('ignores it when its head is on main and %s', async (_, ownLine, mergeCommitOid) => {
        mockFetchPrHead.mockResolvedValue(merged(mergeCommitOid));
        refsWithHead = ['refs/heads/task/x', 'refs/remotes/origin/main'];
        refsWithMerge = ['refs/heads/task/x', 'refs/remotes/origin/main'];
        if (ownLine) ownLineAbove.set(`${mergeCommitOid}^1`, ownLine);

        await expect(detectTaskPrs('/wt', 'task/x', { printedPrUrl: printed })).resolves.toEqual({
          url: null,
          extras: [],
        });
      });

      it('ignores it when a branch holds its head but not its merge', async () => {
        mockFetchPrHead.mockResolvedValue(merged(merge));
        refsWithHead = ['refs/heads/task/x', 'refs/remotes/origin/main', 'refs/heads/task/parent'];
        refsWithMerge = ['refs/remotes/origin/main'];
        ownLineAbove.set(`${merge}^1`, [head]);

        await expect(detectTaskPrs('/wt', 'task/x', { printedPrUrl: printed })).resolves.toEqual({
          url: null,
          extras: [],
        });
      });

      it('ignores it when the task branch did not make its head', async () => {
        mockFetchPrHead.mockResolvedValue(merged(merge));
        reflog = [`${head}\0pull: Fast-forward`];

        await expect(detectTaskPrs('/wt', 'task/x', { printedPrUrl: printed })).resolves.toEqual({
          url: null,
          extras: [],
        });
      });
    });

    it('keeps the branch PR without looking the printed one up', async () => {
      prsByRepo.set('/wt@task/x', ['https://github.com/a/b/pull/1']);

      await expect(detectTaskPrs('/wt', 'task/x', { printedPrUrl: printed })).resolves.toEqual({
        url: 'https://github.com/a/b/pull/1',
        extras: [],
      });
      expect(mockFetchPrHead).not.toHaveBeenCalled();
    });

    it('names the task repository as not listed when the printed PR cannot be looked up', async () => {
      mockFetchPrHead.mockRejectedValue(new Error('HTTP 502'));

      await expect(detectTaskPrs('/wt', 'task/x', { printedPrUrl: printed })).resolves.toEqual({
        url: null,
        extras: [],
        failedRepos: ['.'],
      });
    });
  });
});
