import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createWorktree: vi.fn(),
  removeWorktree: vi.fn(),
  resolvePrCheckout: vi.fn(),
  localBranchExists: vi.fn(),
  remoteBranchExists: vi.fn(),
}));

vi.mock('./git.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./git.js')>()),
  createWorktree: mocks.createWorktree,
  removeWorktree: mocks.removeWorktree,
}));
vi.mock('./pty.js', () => ({
  killAgent: vi.fn(),
  notifyAgentListChanged: vi.fn(),
  stopAgents: vi.fn(async () => {}),
}));
vi.mock('./plans.js', () => ({ stopPlanWatcher: vi.fn() }));
vi.mock('../github/pr-checkout.js', () => ({
  resolvePrCheckout: mocks.resolvePrCheckout,
  localBranchExists: mocks.localBranchExists,
  remoteBranchExists: mocks.remoteBranchExists,
}));

import { createPrTask, createTask, deleteTask } from './tasks.js';
import { runWorktreeScript } from './worktree-scripts.js';
import { reconcileWorktreeIntents } from './worktree-intents.js';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('createTask', () => {
  it('journals the worktree before provisioning it', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-code-tasks-'));
    tempDirs.push(root);
    const journal = path.join(root, 'worktree-intents.json');
    const projectRoot = path.join(root, 'repo');
    reconcileWorktreeIntents(journal, null);

    let journaledAtProvision: unknown[] = [];
    mocks.createWorktree.mockImplementation(async (repoRoot: string, branch: string) => {
      journaledAtProvision = JSON.parse(fs.readFileSync(journal, 'utf8')).intents;
      return { path: `${repoRoot}/.worktrees/${branch}`, branch };
    });

    const task = await createTask('Fix login', projectRoot, [], 'task');

    expect(journaledAtProvision).toEqual([
      expect.objectContaining({
        worktreePath: task.worktree_path,
        branchName: task.branch_name,
        projectRoot,
      }),
    ]);
  });
});

describe('createTask branch pattern', () => {
  function setup(localBranches: string[]): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-code-tasks-'));
    tempDirs.push(root);
    reconcileWorktreeIntents(path.join(root, 'worktree-intents.json'), null);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 3, 9, 0));
    mocks.localBranchExists.mockImplementation(async (_root: string, branch: string) =>
      localBranches.includes(branch),
    );
    mocks.createWorktree.mockImplementation(async (repoRoot: string, branch: string) => ({
      path: `${repoRoot}/.worktrees/${branch}`,
      branch,
    }));
    return path.join(root, 'repo');
  }

  afterEach(() => {
    vi.useRealTimers();
    mocks.localBranchExists.mockReset();
    mocks.remoteBranchExists.mockReset();
  });

  it('names the branch from a full pattern', async () => {
    const task = await createTask('Fix login', setup([]), [], 'session/jdoe/{date}-{name}');
    expect(task.branch_name).toBe('session/jdoe/2026-12-03-fix-login');
  });

  it('numbers the branch when a same-named task already took it', async () => {
    const projectRoot = setup([
      'session/jdoe/2026-12-03-fix-login',
      'session/jdoe/2026-12-03-fix-login-2',
    ]);
    const task = await createTask('Fix login', projectRoot, [], 'session/jdoe/{date}-{name}');
    expect(task.branch_name).toBe('session/jdoe/2026-12-03-fix-login-3');
  });

  it('numbers the branch when a closed task left the name on a remote', async () => {
    const projectRoot = setup([]);
    mocks.remoteBranchExists.mockImplementation(
      async (_root: string, branch: string) => branch === 'session/jdoe/2026-12-03-fix-login',
    );
    const task = await createTask('Fix login', projectRoot, [], 'session/jdoe/{date}-{name}');
    expect(task.branch_name).toBe('session/jdoe/2026-12-03-fix-login-2');
  });

  it('numbers the branch when only a leftover worktree folder has the name', async () => {
    const projectRoot = setup([]);
    fs.mkdirSync(path.join(projectRoot, '.worktrees/session/jdoe/2026-12-03-fix-login'), {
      recursive: true,
    });
    const task = await createTask('Fix login', projectRoot, [], 'session/jdoe/{date}-{name}');
    expect(task.branch_name).toBe('session/jdoe/2026-12-03-fix-login-2');
  });
});

describe('createTask copy list', () => {
  it('forwards the copied entries to worktree creation', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-code-tasks-'));
    tempDirs.push(root);
    reconcileWorktreeIntents(path.join(root, 'worktree-intents.json'), null);
    mocks.createWorktree.mockImplementation(async (repoRoot: string, branch: string) => ({
      path: `${repoRoot}/.worktrees/${branch}`,
      branch,
    }));

    await createTask(
      'Copy env',
      path.join(root, 'repo'),
      ['node_modules'],
      'task',
      'main',
      undefined,
      ['.env'],
    );

    expect(mocks.createWorktree).toHaveBeenLastCalledWith(
      path.join(root, 'repo'),
      expect.any(String),
      ['node_modules'],
      'main',
      false,
      ['.env'],
    );
  });
});

describe.skipIf(process.platform === 'win32')('deleteTask teardown', () => {
  function setup(): { projectRoot: string; worktreePath: string } {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-code-teardown-'));
    tempDirs.push(root);
    const projectRoot = path.join(root, 'repo');
    const worktreePath = path.join(projectRoot, '.worktrees', 'task', 'x');
    fs.mkdirSync(projectRoot);
    // Teardown only runs in a worktree git lists for the repository.
    const git = (args: string[]) =>
      execFileSync('git', args, { cwd: projectRoot, stdio: 'ignore' });
    git(['init', '--quiet', '--initial-branch=main']);
    git(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-m', 'init']);
    git(['worktree', 'add', '-b', 'task/x', worktreePath]);
    mocks.removeWorktree.mockReset();
    return { projectRoot, worktreePath };
  }

  it('runs the teardown script in the worktree before removing it', async () => {
    const { projectRoot, worktreePath } = setup();
    let sawMarkerAtRemoval = false;
    mocks.removeWorktree.mockImplementation(async () => {
      sawMarkerAtRemoval = fs.existsSync(path.join(worktreePath, 'torn-down'));
    });

    const result = await deleteTask({
      agentIds: [],
      branchName: 'task/x',
      deleteBranch: true,
      projectRoot,
      worktreePath,
      teardownScript:
        'test "$PARALLEL_CODE_ROOT_PATH" = "' +
        projectRoot +
        '"\ntest "$PROJECT_VAR" = from-project\ntouch torn-down',
      teardownEnv: { PROJECT_VAR: 'from-project' },
    });

    expect(sawMarkerAtRemoval).toBe(true);
    expect(result).toEqual({});
  });

  it('still removes the worktree when teardown fails, and reports why', async () => {
    const { projectRoot, worktreePath } = setup();

    const result = await deleteTask({
      agentIds: [],
      branchName: 'task/x',
      deleteBranch: true,
      projectRoot,
      worktreePath,
      teardownScript: 'echo cannot reach docker\nexit 7',
    });

    expect(mocks.removeWorktree).toHaveBeenCalledWith(projectRoot, 'task/x', true, worktreePath);
    expect(result.teardownWarning).toContain('exited with code 7');
    expect(result.teardownWarning).toContain('cannot reach docker');
  });

  it('leaves a locked worktree to the user before teardown can change it', async () => {
    const { projectRoot, worktreePath } = setup();
    execFileSync('git', ['worktree', 'lock', worktreePath], { cwd: projectRoot });

    const closing = deleteTask({
      agentIds: [],
      branchName: 'task/x',
      deleteBranch: true,
      projectRoot,
      worktreePath,
      teardownScript: 'touch torn-down',
    });

    await expect(closing).rejects.toThrow('git worktree unlock');
    expect(fs.existsSync(path.join(worktreePath, 'torn-down'))).toBe(false);
    expect(mocks.removeWorktree).not.toHaveBeenCalled();
  });

  it('runs nothing extra without a teardown script', async () => {
    const { projectRoot, worktreePath } = setup();

    const result = await deleteTask({
      agentIds: [],
      branchName: 'task/x',
      deleteBranch: true,
      projectRoot,
      worktreePath,
    });

    expect(result).toEqual({});
    expect(mocks.removeWorktree).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])(
    'waits for a suspend script still running there (merged: %s)',
    async (merged) => {
      const { projectRoot, worktreePath } = setup();
      const mergedHead = execFileSync('git', ['rev-parse', 'task/x'], { cwd: projectRoot })
        .toString()
        .trim();
      let suspendedAtRemoval = false;
      mocks.removeWorktree.mockImplementation(async () => {
        suspendedAtRemoval = fs.existsSync(
          path.join(projectRoot, '.git', 'worktrees', 'x', 'suspended'),
        );
      });

      // Minimized, then closed while the suspend script still runs.
      const suspend = runWorktreeScript({
        worktreePath,
        projectRoot,
        script: 'sleep 0.3\ngit status > "$(git rev-parse --git-dir)/suspended"',
      });
      const result = await deleteTask({
        agentIds: [],
        branchName: 'task/x',
        deleteBranch: true,
        projectRoot,
        worktreePath,
        mergedHead: merged ? mergedHead : undefined,
      });

      expect((await suspend).status).toBe('passed');
      expect(suspendedAtRemoval).toBe(true);
      expect(result).toEqual({});
    },
  );
});

describe('createPrTask', () => {
  const pr = {
    headSha: 'abc123',
    headRefName: 'feature/login',
    baseRefName: 'develop',
    isCrossRepository: false,
    url: 'https://github.com/o/r/pull/5',
    remote: 'origin',
  };

  function setup(
    opts: {
      pr?: Partial<Omit<typeof pr, 'headRefName'>> & { headRefName?: string | null };
      localBranches?: string[];
    } = {},
  ): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-code-pr-task-'));
    tempDirs.push(root);
    reconcileWorktreeIntents(path.join(root, 'worktree-intents.json'), null);
    mocks.resolvePrCheckout.mockResolvedValue({ ...pr, ...opts.pr });
    mocks.localBranchExists.mockImplementation(async (_root: string, branch: string) =>
      (opts.localBranches ?? ['develop']).includes(branch),
    );
    mocks.createWorktree.mockImplementation(async (repoRoot: string, branch: string) => ({
      path: `${repoRoot}/.worktrees/${branch}`,
      branch,
    }));
    return path.join(root, 'repo');
  }

  afterEach(() => {
    mocks.createWorktree.mockReset();
  });

  it('reuses the PR branch for same-repo PRs so a push updates the PR', async () => {
    const projectRoot = setup();
    const task = await createPrTask(projectRoot, 5, [], 'task');
    expect(mocks.createWorktree).toHaveBeenCalledWith(
      projectRoot,
      'feature/login',
      [],
      'abc123',
      false,
      [],
    );
    expect(task).toMatchObject({
      branch_name: 'feature/login',
      pr_url: pr.url,
      base_branch: 'develop',
    });
  });

  it('gives fork PRs a prefixed local branch', async () => {
    const projectRoot = setup({ pr: { isCrossRepository: true } });
    const task = await createPrTask(projectRoot, 5, [], 'Agent Work');
    expect(task.branch_name).toMatch(/^agent-work\/pr-5-[0-9a-f]{6}$/);
  });

  it('names fork PR branches from a full pattern', async () => {
    const projectRoot = setup({ pr: { isCrossRepository: true } });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 3, 9, 0));
    try {
      const task = await createPrTask(projectRoot, 5, [], 'session/jdoe/{date}-{name}');
      expect(task.branch_name).toBe('session/jdoe/2026-12-03-pr-5');
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives PRs fetched from a non-origin remote a prefixed branch', async () => {
    const projectRoot = setup({ pr: { remote: 'upstream' } });
    const task = await createPrTask(projectRoot, 5, [], 'task');
    expect(task.branch_name).toMatch(/^task\/pr-5-[0-9a-f]{6}$/);
  });

  it('leaves the base empty when the PR base is not a local branch', async () => {
    const projectRoot = setup({ localBranches: [] });
    const task = await createPrTask(projectRoot, 5, [], 'task');
    expect(task.base_branch).toBe('');
  });

  it('uses a prefixed branch when the PR branch already exists locally', async () => {
    const projectRoot = setup({ localBranches: ['develop', 'feature/login'] });
    const task = await createPrTask(projectRoot, 5, [], 'task');
    expect(task.branch_name).toMatch(/^task\/pr-5-[0-9a-f]{6}$/);
  });

  it('uses a prefixed branch when the PR branch name is not usable locally', async () => {
    const projectRoot = setup({ pr: { headRefName: null } });
    const task = await createPrTask(projectRoot, 5, [], 'task');
    expect(task.branch_name).toMatch(/^task\/pr-5-[0-9a-f]{6}$/);
  });
});
