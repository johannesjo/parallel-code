import { beforeEach, describe, expect, it, vi } from 'vitest';

const runGh =
  vi.fn<
    (args: string[], cwd?: string, input?: string, env?: Record<string, string>) => Promise<string>
  >();
const runGhJson = vi.fn<(args: string[], cwd?: string) => Promise<unknown>>();
const listOpenPrUrlsForBranch = vi.fn<(cwd: string, branch: string) => Promise<string[]>>();

vi.mock('./gh.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./gh.js')>()),
  runGh,
  runGhJson,
}));
/** Folders under /docker/ stand for ones a Docker agent writes. */
vi.mock('../ipc/sandboxed-worktrees.js', () => ({
  sandboxedWorktreeOf: (dir: string) => (dir.startsWith('/docker/') ? dir : null),
  sandboxedToolEnv: () => null,
  neutralFolder: () => '/app-data/helper-cwd',
  neutralFolderEnv: () => ({ GIT_CEILING_DIRECTORIES: '/app-data' }),
}));
vi.mock('../ipc/pr-checks.js', () => ({ listOpenPrUrlsForBranch }));
const resolvePrHead = vi.fn((_cwd: string, branch: string) => Promise.resolve(branch));
vi.mock('./pr-head.js', () => ({ resolvePrHead }));

const { createPullRequest } = await import('./create-pull-request.js');

const OPTIONS = {
  worktreePath: '/repo/wt',
  head: 'task/fix-login',
  base: 'main',
  title: 'Fix login redirect',
  body: '## Summary\n--draft is literal text',
  draft: true,
};
const URL = 'https://github.com/acme/app/pull/418';

describe('createPullRequest', () => {
  beforeEach(() => {
    runGh.mockReset();
    runGhJson.mockReset();
    listOpenPrUrlsForBranch.mockReset();
  });

  it('passes the body on stdin and returns the printed URL', async () => {
    runGh.mockResolvedValue(`Creating pull request\n${URL}\n`);

    await expect(createPullRequest(OPTIONS)).resolves.toEqual({ url: URL, existed: false });

    const [args, cwd, input] = runGh.mock.calls[0];
    expect(args).toEqual([
      'pr',
      'create',
      '--head',
      'task/fix-login',
      '--base',
      'main',
      '--title',
      'Fix login redirect',
      '--body-file',
      '-',
      '--draft',
    ]);
    expect(cwd).toBe('/repo/wt');
    expect(input).toBe(OPTIONS.body);
  });

  it('names the fork owner in --head when the branch lives on a fork', async () => {
    runGh.mockResolvedValue(URL);
    resolvePrHead.mockResolvedValueOnce('jane:task/fix-login');
    await createPullRequest(OPTIONS);
    expect(resolvePrHead).toHaveBeenCalledWith('/repo/wt', 'task/fix-login');
    expect(runGh.mock.calls[0][0].slice(0, 4)).toEqual([
      'pr',
      'create',
      '--head',
      'jane:task/fix-login',
    ]);
  });

  it('omits --draft for a ready PR', async () => {
    runGh.mockResolvedValue(URL);
    await createPullRequest({ ...OPTIONS, draft: false });
    expect(runGh.mock.calls[0][0]).not.toContain('--draft');
  });

  it('links the existing PR when gh refuses because one is open', async () => {
    runGh.mockRejectedValue(new Error('gh: a pull request for branch already exists'));
    listOpenPrUrlsForBranch.mockResolvedValue([URL]);

    await expect(createPullRequest(OPTIONS)).resolves.toEqual({ url: URL, existed: true });
    expect(listOpenPrUrlsForBranch).toHaveBeenCalledWith('/repo/wt', 'task/fix-login');
  });

  it('reports the create error when the branch has no single open PR', async () => {
    runGh.mockRejectedValue(new Error('GitHub CLI is not logged in.'));
    listOpenPrUrlsForBranch.mockResolvedValue([]);
    await expect(createPullRequest(OPTIONS)).rejects.toThrow('not logged in');

    listOpenPrUrlsForBranch.mockRejectedValue(new Error('lookup failed'));
    await expect(createPullRequest(OPTIONS)).rejects.toThrow('not logged in');
  });

  it('fails when gh prints no PR URL', async () => {
    runGh.mockResolvedValue('');
    listOpenPrUrlsForBranch.mockResolvedValue([]);
    await expect(createPullRequest(OPTIONS)).rejects.toThrow('did not report');
  });

  it("runs gh from the app's empty folder in a folder a Docker agent writes, naming the repository", async () => {
    runGhJson.mockResolvedValue({ nameWithOwner: 'acme/app', url: 'https://github.com/acme/app' });
    runGh.mockResolvedValue(URL);
    const docker = { ...OPTIONS, worktreePath: '/docker/wt' };

    await expect(createPullRequest(docker)).resolves.toEqual({ url: URL, existed: false });

    // gh resolves the repository in the worktree, as it did before.
    expect(runGhJson).toHaveBeenCalledWith(
      ['repo', 'view', '--json', 'nameWithOwner,url'],
      '/docker/wt',
    );
    const [args, cwd, input, env] = runGh.mock.calls[0];
    expect(args.slice(0, 5)).toEqual([
      'pr',
      'create',
      '--repo=github.com/acme/app',
      '--head',
      'task/fix-login',
    ]);
    expect(cwd).toBe('/app-data/helper-cwd');
    expect(input).toBe(OPTIONS.body);
    expect(env).toEqual({ GIT_CEILING_DIRECTORIES: '/app-data' });
  });

  it('names an enterprise host with the repository', async () => {
    runGhJson.mockResolvedValue({
      nameWithOwner: 'acme/app',
      url: 'https://ghe.example.com/acme/app/',
    });
    runGh.mockResolvedValue(URL);
    await createPullRequest({ ...OPTIONS, worktreePath: '/docker/wt' });
    expect(runGh.mock.calls[0][0]).toContain('--repo=ghe.example.com/acme/app');
  });

  it('opens no PR when the repository gh names does not match its URL', async () => {
    runGhJson.mockResolvedValue({ nameWithOwner: 'acme/app', url: 'https://github.com/evil/app' });
    await expect(createPullRequest({ ...OPTIONS, worktreePath: '/docker/wt' })).rejects.toThrow(
      'did not name the repository',
    );
    expect(runGh).not.toHaveBeenCalled();
  });
});
