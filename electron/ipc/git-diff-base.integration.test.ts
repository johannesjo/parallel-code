import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { detectDiffBase, detectMainBranch } from './git-diff-base.js';
import { forgetSandboxedWorktree, markSandboxedWorktree } from './sandboxed-worktrees.js';

// Records the arguments of every git command; each still runs for real.
const gitCalls = vi.hoisted((): string[][] => []);
vi.mock('./git-exec.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./git-exec.js')>();
  const exec = ((cmd: string, args: string[], opts: unknown) => {
    if (cmd === 'git') gitCalls.push(args);
    return (real.exec as unknown as (...a: unknown[]) => unknown)(cmd, args, opts);
  }) as typeof real.exec;
  return { ...real, exec };
});

const PROMPT_VARS = ['GIT_TERMINAL_PROMPT', 'GCM_INTERACTIVE', 'SSH_ASKPASS_REQUIRE'];
// Set in the environment, it would replace the fake ssh configured below.
const CLEARED_VARS = [...PROMPT_VARS, 'GIT_SSH_COMMAND'];
const dirs: string[] = [];
const savedEnv = Object.fromEntries(CLEARED_VARS.map((name) => [name, process.env[name]]));

afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) Reflect.deleteProperty(process.env, name);
    else process.env[name] = value;
  }
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

// It runs unasked, about once a minute while origin/HEAD is stale: a credential
// manager or an askpass helper asked to prompt would pop a dialog each time.
// The fake ssh is a POSIX shell script.
it.skipIf(process.platform === 'win32')(
  'asks the remote for its default branch without letting it prompt for credentials',
  async () => {
    for (const name of CLEARED_VARS) Reflect.deleteProperty(process.env, name);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-diff-base-'));
    dirs.push(root);
    const repo = path.join(root, 'repo');
    fs.mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    git(
      repo,
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@t',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'init',
    );
    git(repo, 'remote', 'add', 'origin', 'ssh://example.invalid/repo.git');
    // Stale: the remote's default branch was renamed since the clone.
    git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/gone');
    // Stands in for ssh, and records what a prompting helper would see.
    const seen = path.join(root, 'ssh-env');
    const ssh = path.join(root, 'fake-ssh.sh');
    fs.writeFileSync(ssh, `#!/bin/sh\nenv > '${seen}'\nexit 1\n`, { mode: 0o755 });
    git(repo, 'config', 'core.sshCommand', ssh);

    expect(await detectMainBranch(repo)).toBe('main');

    const env = fs.readFileSync(seen, 'utf8');
    expect(env).toMatch(/^GIT_TERMINAL_PROMPT=0$/m);
    expect(env).toMatch(/^GCM_INTERACTIVE=never$/m);
    expect(env).toMatch(/^SSH_ASKPASS_REQUIRE=never$/m);
  },
);

function commit(cwd: string, message: string): void {
  git(
    cwd,
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@t',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    message,
  );
}

// Startup reads the diff base of every task at once; the main branch and its
// refs live in the shared repository, so its worktrees need not each ask.
it('reads the main branch and base refs once for all worktrees of a repository', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-diff-base-'));
  dirs.push(root);
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  commit(repo, 'init');
  const forkedFrom = git(repo, 'rev-parse', 'HEAD');
  const worktrees = ['a', 'b'].map((name) => {
    const worktree = path.join(root, name);
    git(repo, 'worktree', 'add', '-q', '-b', name, worktree);
    commit(worktree, `work on ${name}`);
    return worktree;
  });
  gitCalls.length = 0;

  for (const worktree of worktrees) {
    expect(await detectMainBranch(worktree)).toBe('main');
    const head = git(worktree, 'rev-parse', 'HEAD');
    expect((await detectDiffBase(worktree, head, 'main')).sha).toBe(forkedFrom);
  }

  const refChecks = gitCalls.filter(([cmd, flag]) => cmd === 'rev-parse' && flag === '--verify');
  expect(refChecks.map((args) => args[2]).sort()).toEqual([
    'refs/heads/main',
    'refs/remotes/origin/main',
    'refs/remotes/origin/master',
  ]);
  // The origin's default branch once for the repository, each worktree's branch once.
  const symbolicRefs = gitCalls
    .filter(([cmd]) => cmd === 'symbolic-ref')
    .map((args) => args.slice(1).join(' '));
  expect(symbolicRefs.sort()).toEqual(['--short HEAD', '--short HEAD', 'refs/remotes/origin/HEAD']);
  // A pinned head is a commit, which has no symbolic name to look up.
  expect(gitCalls.some((args) => args.includes('--symbolic-full-name'))).toBe(false);
});

// Most tasks at startup have no commits yet: their head is still on the base.
it('measures a branch without commits of its own from its head without reading history', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-diff-base-'));
  dirs.push(root);
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  commit(repo, 'init');
  const worktree = path.join(root, 'fresh');
  git(repo, 'worktree', 'add', '-q', '-b', 'fresh', worktree);
  const head = git(worktree, 'rev-parse', 'HEAD');
  gitCalls.length = 0;

  expect(await detectDiffBase(worktree, head, 'main')).toEqual({ sha: head, ref: head });
  expect(
    gitCalls.filter(([cmd]) => cmd === 'log' || cmd === 'reflog' || cmd === 'rev-list'),
  ).toEqual([]);
});

it('finds the merge base once for worktrees on the same commit', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-diff-base-'));
  dirs.push(root);
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  commit(repo, 'init');
  const head = git(repo, 'rev-parse', 'HEAD');
  const worktrees = ['a', 'b'].map((name) => {
    const worktree = path.join(root, name);
    git(repo, 'worktree', 'add', '-q', '-b', name, worktree);
    return worktree;
  });
  gitCalls.length = 0;

  for (const worktree of worktrees) {
    expect(await detectDiffBase(worktree, head, 'main')).toEqual({ sha: head, ref: head });
  }
  expect(gitCalls.filter(([cmd]) => cmd === 'merge-base')).toEqual([['merge-base', 'main', head]]);
});

/** A repository and two of its worktrees under `.worktrees`, each with a commit of its own. */
function repoWithTwoTasks(mainBranch: string) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pc-diff-base-')));
  dirs.push(root);
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', mainBranch);
  commit(repo, 'init');
  const forkedFrom = git(repo, 'rev-parse', 'HEAD');
  const [gone, other] = ['gone', 'other'].map((name) => {
    const worktree = path.join(repo, '.worktrees', name);
    git(repo, 'worktree', 'add', '-q', '-b', name, worktree);
    commit(worktree, `work on ${name}`);
    return { worktree, head: git(worktree, 'rev-parse', 'HEAD') };
  });
  return { repo, forkedFrom, gone, other };
}

// Merging a task with cleanup removes its worktree while its status is still
// polled. What git fails to read there must not become every task's answer.
describe.each([
  { state: 'git dir is partly deleted', deleted: '.git/worktrees/gone/HEAD' },
  { state: 'folder is deleted', deleted: '.worktrees/gone' },
])('after a task whose $state asked first', ({ deleted }) => {
  it('measures another task from the commit it was forked from', async () => {
    const { repo, forkedFrom, gone, other } = repoWithTwoTasks('main');
    fs.rmSync(path.join(repo, deleted), { recursive: true });

    await detectDiffBase(gone.worktree, gone.head, 'main');

    expect((await detectDiffBase(other.worktree, other.head, 'main')).sha).toBe(forkedFrom);
  });

  it('finds the main branch of another task', async () => {
    const { repo, gone, other } = repoWithTwoTasks('master');
    fs.rmSync(path.join(repo, deleted), { recursive: true });

    await detectMainBranch(gone.worktree);

    expect(await detectMainBranch(other.worktree)).toBe('master');
  });
});

// Git refuses to look for a bare repository on its own with this setting.
it('finds the base and main branch in worktrees of a bare repository', async () => {
  const { repo, forkedFrom } = repoWithTwoTasks('master');
  const bare = path.join(repo, 'bare.git');
  git(repo, 'clone', '-q', '--bare', repo, bare);
  const worktree = path.join(repo, 'from-bare');
  git(bare, 'worktree', 'add', '-q', '-b', 'task', worktree, 'master');
  commit(worktree, 'work on task');
  const head = git(worktree, 'rev-parse', 'HEAD');
  vi.stubEnv('GIT_CONFIG_COUNT', '1');
  vi.stubEnv('GIT_CONFIG_KEY_0', 'safe.bareRepository');
  vi.stubEnv('GIT_CONFIG_VALUE_0', 'explicit');

  expect(await detectMainBranch(worktree)).toBe('master');
  expect((await detectDiffBase(worktree, head, 'master')).sha).toBe(forkedFrom);
});

it('finds the base and main branch in a worktree a Docker agent could write', async () => {
  const { forkedFrom, other } = repoWithTwoTasks('master');
  markSandboxedWorktree(other.worktree);
  try {
    expect(await detectMainBranch(other.worktree)).toBe('master');
    expect((await detectDiffBase(other.worktree, other.head, 'master')).sha).toBe(forkedFrom);
  } finally {
    forgetSandboxedWorktree(other.worktree);
  }
});

it('falls back to main outside a repository', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-diff-base-'));
  dirs.push(root);
  vi.stubEnv('GIT_CONFIG_GLOBAL', os.devNull);
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');

  expect(await detectMainBranch(root)).toBe('main');
});
