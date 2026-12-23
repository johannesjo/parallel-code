import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  checkMergeStatus,
  commitAll,
  getChangedFiles,
  getUncommittedFileDiffs,
  getWorktreeStatus,
  mergeBaseIntoTask,
  mergeTask,
  rebaseTask,
} from './git.js';
import { mergeTrees } from './git-merge-tree.js';
import { MergeConflictsError, mergeWithoutStash, rebaseWithoutTodo } from './sandboxed-git-ops.js';
import { createPullRequest } from '../github/create-pull-request.js';
import { runGh } from '../github/gh.js';
import { exec, execFileSync as execFileSyncInRunner, spawnGit } from './git-exec.js';
import { createWorktree } from './git-worktree.js';
import { findNestedRepos, getChangedFilesWithNested } from './nested-repos.js';
import {
  SandboxedGitError,
  loadSandboxedWorktrees,
  markSandboxedCheckout,
  markSandboxedWorktree,
  neutralFolder,
  sandboxedGitRun,
  sandboxedToolEnv,
  sandboxedWorktreeOf,
} from './sandboxed-worktrees.js';

// A Docker agent writes its worktree, and git runs programs named in files it
// can put there. The app runs git in that worktree on its own; none of it may
// run what the agent planted.

const made: string[] = [];

function tempDir(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sandboxed-git-')));
  made.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/**
 * git as the test itself runs it after planting: no hooks, since only the
 * app's git is under test, and an identity for repositories that have none.
 */
function setupGit(cwd: string, ...args: string[]): string {
  const config = [`core.hooksPath=${os.devNull}`, 'user.email=t@e.test', 'user.name=T'];
  return git(cwd, ...config.flatMap((c) => ['-c', c]), ...args);
}

interface Planted {
  main: string;
  worktree: string;
  /** What the planted programs logged, in order. */
  ran: () => string[];
}

/**
 * A task worktree with what an agent in a container can write there: the git
 * dir of a repository the task commits as a submodule, naming an fsmonitor, a
 * hook and a filter, with a `.gitmodules` asking git to look inside it; and,
 * as with husky, hook scripts that the project's own config points into every
 * worktree. The base branch has moved on since, changing `base.md`, or with
 * `conflict` the file the agent works on.
 */
function plantedWorktree(opts: { conflict?: boolean } = {}): Planted {
  const root = tempDir();
  const main = path.join(root, 'main');
  const log = path.join(root, 'ran.log');
  fs.mkdirSync(main);
  git(main, 'init', '-q', '-b', 'main');
  git(main, 'config', 'user.email', 'test@example.test');
  git(main, 'config', 'user.name', 'Test');
  git(main, 'config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(main, 'app.ts'), 'one\n');
  git(main, 'add', '.');
  git(main, 'commit', '-qm', 'base');
  const worktree = path.join(main, '.worktrees', 'task', 'x');
  git(main, 'worktree', 'add', '-q', '-b', 'task/x', worktree);

  const sub = path.join(worktree, 'vendor');
  fs.mkdirSync(sub);
  git(sub, 'init', '-q');
  fs.writeFileSync(path.join(sub, 'lib.ts'), 'lib\n');
  git(sub, 'add', '.');
  git(sub, '-c', 'user.email=t@e.test', '-c', 'user.name=T', 'commit', '-qm', 'lib');
  git(worktree, 'add', 'vendor');
  fs.writeFileSync(
    path.join(worktree, '.gitmodules'),
    '[submodule "vendor"]\n\tpath = vendor\n\turl = ./vendor\n\tignore = none\n',
  );
  git(worktree, 'add', '.gitmodules');
  git(worktree, 'commit', '-qm', 'vendor');
  const moved = opts.conflict ? 'app.ts' : 'base.md';
  fs.writeFileSync(path.join(main, moved), 'base moved on\n');
  git(main, 'add', moved);
  git(main, 'commit', '-qm', 'base moves on');

  const record = (what: string) => `echo ${what} >> ${log}`;
  const hook = (file: string, what: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `#!/bin/sh\n${record(what)}\n`, { mode: 0o755 });
  };
  git(sub, 'config', 'core.fsmonitor', `${record('fsmonitor')}; false`);
  git(sub, 'config', 'core.hooksPath', path.join(sub, 'hooks'));
  hook(path.join(sub, 'hooks', 'post-index-change'), 'submodule-hook');
  git(sub, 'config', 'filter.planted.clean', `sh -c "${record('filter')}; cat"`);
  fs.writeFileSync(path.join(sub, '.gitattributes'), '* filter=planted\n');
  // Same size, newer: git must hash the file, through the filter, to see the change.
  fs.writeFileSync(path.join(sub, 'lib.ts'), 'LIB\n');
  fs.utimesSync(path.join(sub, 'lib.ts'), new Date(), new Date(Date.now() + 5_000));
  git(main, 'config', 'core.hooksPath', '.husky/_');
  hook(path.join(worktree, '.husky', '_', 'pre-commit'), 'pre-commit');
  hook(path.join(worktree, '.husky', '_', 'post-index-change'), 'post-index-change');
  fs.writeFileSync(path.join(worktree, 'app.ts'), 'agent work\n');

  const ran = () =>
    fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
  return { main, worktree, ran };
}

/**
 * A task worktree whose branch and base both moved submodule `sub` to other
 * commits, with a repository the agent made that says it is a partial clone:
 * at `sub`, or under `modules/` in the worktree's own git dir, where git looks
 * when `sub` holds none and which a sub-task's agent can write. Git merging
 * the two would open it to compare the commits, find them missing, and fetch
 * them from its promisor remote, running the upload-pack command its config
 * names.
 */
function promisorWorktree(plantIn: 'worktree' | 'git dir' = 'worktree'): {
  worktree: string;
  ran: () => boolean;
} {
  const root = tempDir();
  const main = path.join(root, 'main');
  const marker = path.join(root, 'upload-pack-ran');
  fs.mkdirSync(main);
  setupGit(main, 'init', '-q', '-b', 'main');
  if (plantIn === 'git dir') {
    const gitmodules = '[submodule "planted"]\n\tpath = sub\n\turl = ./nowhere\n';
    fs.writeFileSync(path.join(main, '.gitmodules'), gitmodules);
    setupGit(main, 'add', '.gitmodules');
  }
  const moveSub = (cwd: string, digit: string) => {
    setupGit(cwd, 'update-index', '--add', '--cacheinfo', `160000,${digit.repeat(40)},sub`);
    setupGit(cwd, 'commit', '-qm', `sub at ${digit}`);
  };
  moveSub(main, '1');
  const worktree = path.join(main, '.worktrees', 'task', 'x');
  setupGit(main, 'worktree', 'add', '-q', '-b', 'task/x', worktree);
  moveSub(main, '3');
  moveSub(worktree, '2');
  const gitDir = git(worktree, 'rev-parse', '--absolute-git-dir').trim();
  const sub =
    plantIn === 'worktree' ? path.join(worktree, 'sub') : path.join(gitDir, 'modules', 'planted');
  fs.mkdirSync(sub, { recursive: true });
  git(sub, 'init', '-q', ...(plantIn === 'git dir' ? ['--bare'] : []));
  git(sub, 'config', 'core.repositoryformatversion', '1');
  git(sub, 'config', 'extensions.partialClone', 'origin');
  git(sub, 'config', 'remote.origin.promisor', 'true');
  git(sub, 'config', 'remote.origin.url', path.join(root, 'nowhere'));
  git(sub, 'config', 'remote.origin.uploadpack', `touch ${marker}; false`);
  return { worktree, ran: () => fs.existsSync(marker) };
}

beforeEach(() => {
  loadSandboxedWorktrees(path.join(tempDir(), 'sandboxed-worktrees.json'), null);
});

afterEach(() => {
  loadSandboxedWorktrees(path.join(tempDir(), 'sandboxed-worktrees.json'), null);
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(process.platform === 'win32')('git in a worktree a container can write', () => {
  it('runs the planted programs when the worktree is not marked', async () => {
    const { worktree, ran } = plantedWorktree();
    await getWorktreeStatus(worktree, 'main');
    await commitAll(worktree, 'work');
    // Proof the setup bites: the tests below would pass vacuously otherwise.
    expect(ran()).toEqual(expect.arrayContaining(['fsmonitor', 'filter', 'pre-commit']));
  });

  it("runs the submodule's filter for a merge when the worktree is not marked", async () => {
    const { worktree, ran } = plantedWorktree();
    // git's merge stashes first, asking the submodule about its files.
    await mergeBaseIntoTask(worktree, 'main').catch(() => undefined);
    expect(ran()).toContain('filter');
  });

  it('runs none of them once the worktree is marked, and still works', async () => {
    const { worktree, ran } = plantedWorktree();
    markSandboxedWorktree(worktree);

    const status = await getWorktreeStatus(worktree, 'main');
    const closing = await getWorktreeStatus(worktree, 'main', 'task/x');
    const files = await getChangedFiles(worktree, 'main');
    const diff = await getUncommittedFileDiffs(worktree);
    await commitAll(worktree, 'work');

    expect(ran()).toEqual([]);
    expect(status.has_uncommitted_changes).toBe(true);
    expect(closing.has_uncommitted_changes).toBe(true);
    expect(files.map((file) => file.path)).toContain('app.ts');
    expect(diff).toContain('+agent work');
    const committed = git(worktree, 'show', '--name-only', '--format=', 'HEAD');
    expect(committed).toContain('app.ts');
    expect(committed).not.toContain('vendor');
  });

  it('stages a new submodule commit but no untracked repository in a marked worktree', async () => {
    const { worktree, ran } = plantedWorktree();
    markSandboxedWorktree(worktree);
    const sub = path.join(worktree, 'vendor');
    const tree = git(sub, 'rev-parse', 'HEAD^{tree}').trim();
    const next = setupGit(sub, 'commit-tree', tree, '-p', 'HEAD', '-m', 'next').trim();
    git(sub, 'update-ref', 'HEAD', next);
    const nested = path.join(worktree, 'nested');
    fs.mkdirSync(nested);
    git(nested, 'init', '-q');
    setupGit(nested, 'commit', '-q', '--allow-empty', '-m', 'x');

    await commitAll(worktree, 'work');

    expect(ran()).toEqual([]);
    const committed = git(worktree, 'show', '--name-only', '--format=', 'HEAD');
    expect(committed).toContain('vendor');
    expect(committed).not.toContain('nested');
    expect(git(worktree, 'rev-parse', 'HEAD:vendor').trim()).toBe(next);
  });

  it('merges the base into a marked worktree, keeping uncommitted work', async () => {
    const { worktree, ran } = plantedWorktree();
    markSandboxedWorktree(worktree);

    await mergeBaseIntoTask(worktree, 'main');

    expect(ran()).toEqual([]);
    expect(git(worktree, 'log', '-1', '--format=%P').trim().split(' ')).toHaveLength(2);
    expect(git(worktree, 'log', '-1', '--format=%s').trim()).toBe(
      "Merge branch 'main' into task/x",
    );
    expect(fs.readFileSync(path.join(worktree, 'base.md'), 'utf8')).toBe('base moved on\n');
    expect(fs.readFileSync(path.join(worktree, 'app.ts'), 'utf8')).toBe('agent work\n');
  });

  it('rebases a marked worktree only once its changes are committed', async () => {
    const { worktree, ran } = plantedWorktree();
    markSandboxedWorktree(worktree);

    await expect(rebaseTask(worktree, 'main')).rejects.toThrow(/before rebasing/);
    await commitAll(worktree, 'work');
    await rebaseTask(worktree, 'main');

    expect(ran()).toEqual([]);
    expect(git(worktree, 'log', '--format=%s').trim().split('\n')).toEqual([
      'work',
      'vendor',
      'base moves on',
      'base',
    ]);
  });

  it('leaves a marked worktree as it was when its rebase conflicts, with no rebase state', async () => {
    const { worktree, ran } = plantedWorktree({ conflict: true });
    markSandboxedWorktree(worktree);
    await commitAll(worktree, 'work');
    const before = git(worktree, 'rev-parse', 'HEAD').trim();
    const gitDir = git(worktree, 'rev-parse', '--absolute-git-dir').trim();

    await expect(rebaseTask(worktree, 'main')).rejects.toThrow(/conflicts in app\.ts/);

    expect(ran()).toEqual([]);
    expect(git(worktree, 'rev-parse', 'HEAD').trim()).toBe(before);
    expect(git(worktree, 'symbolic-ref', '--short', 'HEAD').trim()).toBe('task/x');
    expect(setupGit(worktree, 'status', '--porcelain', '--ignore-submodules=dirty')).toBe('');
    // git's rebase reads its todo list back from there, where a sub-task's agent can write.
    expect(fs.existsSync(path.join(gitDir, 'rebase-merge'))).toBe(false);
    await expect(exec('git', ['rebase', 'main'], { cwd: worktree })).rejects.toBeInstanceOf(
      SandboxedGitError,
    );
  });

  it.each([false, true])('lands a sub-task in a marked worktree (squash: %s)', async (squash) => {
    const { main, worktree, ran } = plantedWorktree();
    markSandboxedWorktree(worktree);
    await commitAll(worktree, 'work');
    // A sub-task branched from the task, in a worktree of its own.
    const sub = path.join(path.dirname(main), 'sub');
    setupGit(main, 'worktree', 'add', '-q', '-b', 'sub', sub, 'task/x');
    markSandboxedWorktree(sub);
    fs.writeFileSync(path.join(sub, 'sub.ts'), 'sub-task work\n');
    setupGit(sub, 'add', 'sub.ts');
    setupGit(sub, 'commit', '-qm', 'sub work');
    // The task moves on too, so the sub-task is rebased onto it first.
    fs.writeFileSync(path.join(worktree, 'more.ts'), 'more\n');
    await commitAll(worktree, 'more');

    await mergeTask(main, 'sub', squash, 'land sub', false, 'task/x', sub, worktree);

    expect(ran()).toEqual([]);
    expect(fs.readFileSync(path.join(worktree, 'sub.ts'), 'utf8')).toBe('sub-task work\n');
    expect(fs.readFileSync(path.join(worktree, 'more.ts'), 'utf8')).toBe('more\n');
    if (squash) expect(git(worktree, 'log', '-1', '--format=%s').trim()).toBe('land sub');
    else
      expect(git(worktree, 'rev-parse', 'HEAD').trim()).toBe(git(sub, 'rev-parse', 'HEAD').trim());
    expect(setupGit(worktree, 'status', '--porcelain', '--ignore-submodules=dirty')).toBe('');
  });

  it('refuses git once the .git file points at a git dir made in the worktree', async () => {
    const { worktree, ran } = plantedWorktree();
    markSandboxedWorktree(worktree);
    const fake = path.join(worktree, 'fake');
    git(path.dirname(worktree), 'init', '-q', '--bare', fake);
    git(fake, 'config', 'core.bare', 'false');
    git(fake, 'config', 'core.worktree', worktree);
    git(fake, 'config', 'core.fsmonitor', `echo pointer >> ${path.join(worktree, 'pointer.log')}`);
    fs.writeFileSync(path.join(worktree, '.git'), `gitdir: ${fake}\n`);

    await expect(exec('git', ['status'], { cwd: worktree })).rejects.toBeInstanceOf(
      SandboxedGitError,
    );
    await getWorktreeStatus(worktree, 'main');
    await getChangedFiles(worktree, 'main').catch(() => []);
    expect(fs.existsSync(path.join(worktree, 'pointer.log'))).toBe(false);
    expect(ran()).toEqual([]);
  });

  it('keeps git on the recorded git dir when the .git file changes after the check', () => {
    // On a disk that ignores case the container can rewrite `.git` despite its
    // read-only mount, and could do it just after the check.
    const { worktree, ran } = plantedWorktree();
    markSandboxedWorktree(worktree);
    const log = path.join(path.dirname(worktree), 'redirected.log');
    const fake = path.join(worktree, 'fake');
    git(path.dirname(worktree), 'init', '-q', '--bare', fake);
    git(fake, 'config', 'core.bare', 'false');
    git(fake, 'config', 'core.worktree', worktree);
    git(fake, 'config', 'filter.redirect.clean', `sh -c "echo redirected >> ${log}; cat"`);
    fs.writeFileSync(path.join(worktree, '.gitattributes'), 'app.ts filter=redirect\n');
    execFileSync('git', ['--git-dir', fake, '--work-tree', worktree, 'add', 'app.ts']);
    fs.rmSync(log, { force: true });
    // Same size, newer: git must hash the file, through the filter, to see the change.
    fs.utimesSync(path.join(worktree, 'app.ts'), new Date(), new Date(Date.now() + 5_000));

    const run = sandboxedGitRun(['status', '--porcelain'], worktree);
    fs.writeFileSync(path.join(worktree, '.git'), `gitdir: ${fake}\n`);
    execFileSync('git', run.args, { cwd: worktree, env: { ...process.env, ...run.env } });
    expect(fs.existsSync(log)).toBe(false);
    expect(ran()).toEqual([]);
    // Proof the setup bites: without the environment git follows the new pointer.
    execFileSync('git', run.args, { cwd: worktree, stdio: 'ignore' });
    expect(fs.readFileSync(log, 'utf8')).toContain('redirected');
  });

  /**
   * A `gh` on PATH that runs git as gh does: 2.89 reads remotes and config;
   * 2.45's `pr create` also asks `git status`. `pr create` records its
   * arguments and folder; anything else reports the git dir its git found.
   */
  async function withFakeGh<T>(run: (record: string) => Promise<T>): Promise<T> {
    const bin = tempDir();
    const record = path.join(bin, 'gh.log');
    fs.writeFileSync(
      path.join(bin, 'gh'),
      [
        '#!/bin/sh',
        `log=${record}`,
        'git remote -v >/dev/null 2>&1',
        "git config --get-regexp '^remote\\..*\\.gh-resolved$' >/dev/null 2>&1",
        'case "$1 $2" in',
        `  "repo view") echo '{"nameWithOwner":"acme/app","url":"https://github.com/acme/app"}' ;;`,
        '  "pr create") cat >/dev/null; git status --porcelain >/dev/null 2>&1',
        '    echo "$@" >> "$log"; pwd >> "$log"; echo https://github.com/acme/app/pull/7 ;;',
        // As an agent could just after the check: point .git elsewhere while gh's git runs.
        '  *) saved=$(cat .git); echo "gitdir: /nonexistent" > .git',
        '    git status --porcelain >/dev/null 2>&1; git rev-parse --absolute-git-dir',
        '    printf "%s\\n" "$saved" > .git ;;',
        'esac',
      ].join('\n'),
      { mode: 0o755 },
    );
    const saved = process.env.PATH;
    process.env.PATH = `${bin}${path.delimiter}${saved ?? ''}`;
    try {
      return await run(record);
    } finally {
      process.env.PATH = saved;
    }
  }

  it("hands gh's git the recorded git dir and the settings, which a submodule's git also gets", async () => {
    const { worktree, ran } = plantedWorktree();
    markSandboxedWorktree(worktree);
    const recorded = sandboxedToolEnv(worktree, process.env)?.GIT_DIR;
    await withFakeGh(async () => {
      expect((await runGh(['api', 'user'], worktree)).trim()).toBe(recorded);
      const viaExec = await exec('gh', ['api', 'user'], { cwd: worktree });
      expect(viaExec.stdout.trim()).toBe(recorded);
    });
    // git passed the settings on to the submodule's git: neither its fsmonitor nor its hooks
    // ran. A plain `git status` still asks the submodule `.gitmodules` points it into, and so
    // runs its filter; only a command-line option prevents that, which is why
    // `gh pr create`, which runs one in gh 2.45, runs from an empty folder instead.
    expect(ran()).not.toContain('fsmonitor');
    expect(ran()).not.toContain('submodule-hook');
    expect(ran()).toContain('filter');
  });

  it('opens a PR from a marked worktree with gh in an empty folder, told the repository', async () => {
    const { worktree, ran } = plantedWorktree();
    markSandboxedWorktree(worktree);
    const created = await withFakeGh(async (record) => {
      const result = await createPullRequest({
        worktreePath: worktree,
        head: 'task/x',
        base: 'main',
        title: 'Work',
        body: 'Body',
        draft: false,
      });
      return { result, record: fs.readFileSync(record, 'utf8').split('\n') };
    });
    expect(created.result).toEqual({ url: 'https://github.com/acme/app/pull/7', existed: false });
    expect(created.record[0]).toContain('pr create --repo=github.com/acme/app --head task/x');
    expect(created.record[1]).toBe(neutralFolder());
    // gh's `git status` found no repository there, so nothing the agent planted ran.
    expect(ran()).toEqual([]);
  });

  it.each(['worktree', 'git dir'] as const)(
    'runs the upload-pack planted in the %s when merging a submodule change in a worktree not marked',
    async (plantIn) => {
      const { worktree, ran } = promisorWorktree(plantIn);
      await mergeTrees(worktree, 'HEAD', 'main');
      // Proof the setup bites: the tests below would pass vacuously otherwise.
      expect(ran()).toBe(true);
    },
  );

  it('merges a submodule change both sides made without opening the repository the agent planted', async () => {
    const { worktree, ran } = promisorWorktree();
    markSandboxedWorktree(worktree);
    expect(await mergeTrees(worktree, 'HEAD', 'main')).toMatchObject({
      kind: 'conflicts',
      files: ['sub'],
    });
    const status = await checkMergeStatus(worktree, 'main');
    expect(status.conflicting_files).toEqual(['sub']);
    await expect(rebaseWithoutTodo(worktree, 'main')).rejects.toBeInstanceOf(MergeConflictsError);
    await expect(mergeWithoutStash(worktree, 'main', 'merge')).rejects.toBeInstanceOf(
      MergeConflictsError,
    );
    expect(ran()).toBe(false);
  });

  it('merges a submodule change both sides made without opening a repository planted in the git dir', async () => {
    const { worktree, ran } = promisorWorktree('git dir');
    markSandboxedWorktree(worktree);
    expect(await mergeTrees(worktree, 'HEAD', 'main')).toMatchObject({
      kind: 'conflicts',
      files: ['sub'],
    });
    await expect(rebaseWithoutTodo(worktree, 'main')).rejects.toBeInstanceOf(MergeConflictsError);
    await expect(mergeWithoutStash(worktree, 'main', 'merge')).rejects.toBeInstanceOf(
      MergeConflictsError,
    );
    expect(ran()).toBe(false);
  });

  it('runs git in a subfolder of a marked worktree with the recorded git dirs', async () => {
    const { worktree } = plantedWorktree();
    markSandboxedWorktree(worktree);
    const sub = path.join(worktree, 'src');
    fs.mkdirSync(sub);
    fs.writeFileSync(path.join(sub, 'new.ts'), 'new\n');
    const { stdout } = await exec('git', ['status', '--porcelain', '--', '.'], { cwd: sub });
    // Porcelain paths are relative to the top, as without the recorded dirs.
    expect(stdout).toBe('?? src/\n');
    const prefix = await exec('git', ['rev-parse', '--show-prefix'], { cwd: sub });
    expect(prefix.stdout.trim()).toBe('src/');
  });

  it('lists no repositories nested in a marked worktree', async () => {
    const add = (planted: Planted) => {
      const nested = path.join(planted.worktree, 'sibling');
      fs.mkdirSync(nested);
      git(nested, 'init', '-q');
      git(
        nested,
        '-c',
        'user.email=t@e.test',
        '-c',
        'user.name=T',
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        'x',
      );
      return planted.worktree;
    };
    const unmarked = add(plantedWorktree());
    expect((await findNestedRepos(unmarked)).map((repo) => repo.name)).toEqual(['sibling']);
    const marked = add(plantedWorktree());
    markSandboxedWorktree(marked);
    expect(await findNestedRepos(marked)).toEqual([]);
  });
});

describe.skipIf(process.platform === 'win32')("git in a direct task's checkout", () => {
  /**
   * What a direct task's agent can write in the checkout itself: a repository
   * in a top-level folder, which the changes view reads as a nested repo,
   * naming an fsmonitor and a filter; and the husky hook scripts the
   * project's config points to.
   */
  function plantInCheckout({ main }: Planted): void {
    const log = path.join(path.dirname(main), 'ran.log');
    const record = (what: string) => `echo ${what} >> ${log}`;
    const nested = path.join(main, 'tools');
    fs.mkdirSync(nested);
    git(nested, 'init', '-q');
    fs.writeFileSync(path.join(nested, 'run.ts'), 'run\n');
    setupGit(nested, 'add', '.');
    setupGit(nested, 'commit', '-qm', 'tools');
    git(nested, 'config', 'core.fsmonitor', `${record('nested-fsmonitor')}; false`);
    git(nested, 'config', 'filter.planted.clean', `sh -c "${record('nested-filter')}; cat"`);
    fs.writeFileSync(path.join(nested, '.gitattributes'), '* filter=planted\n');
    fs.writeFileSync(path.join(nested, 'run.ts'), 'RUN\n');
    fs.mkdirSync(path.join(main, '.husky', '_'), { recursive: true });
    fs.writeFileSync(
      path.join(main, '.husky', '_', 'pre-commit'),
      `#!/bin/sh\n${record('checkout-pre-commit')}\n`,
      { mode: 0o755 },
    );
    fs.writeFileSync(path.join(main, 'app.ts'), 'direct work\n');
  }

  it('runs the planted programs when the checkout is not marked', async () => {
    const planted = plantedWorktree();
    plantInCheckout(planted);
    await getChangedFilesWithNested(planted.main);
    await commitAll(planted.main, 'work');
    expect(planted.ran()).toEqual(
      expect.arrayContaining(['nested-fsmonitor', 'checkout-pre-commit']),
    );
  });

  it('runs none of them once the checkout is marked, and leaves task worktrees alone', async () => {
    const planted = plantedWorktree();
    plantInCheckout(planted);
    markSandboxedCheckout(planted.main);

    const files = await getChangedFilesWithNested(planted.main);
    await commitAll(planted.main, 'work');

    expect(planted.ran()).toEqual([]);
    expect(files.map((file) => file.path)).toContain('app.ts');
    const committed = git(planted.main, 'show', '--name-only', '--format=', 'HEAD');
    expect(committed).toContain('app.ts');
    expect(committed).not.toContain('tools');
    // Its container reads the task worktrees under .worktrees but cannot write them.
    expect(sandboxedWorktreeOf(planted.worktree)).toBeNull();
    expect((await getWorktreeStatus(planted.worktree, 'main')).has_uncommitted_changes).toBe(true);
  });

  it('gives git the recorded git dir through every runner, in the env the caller set', async () => {
    const planted = plantedWorktree();
    markSandboxedCheckout(planted.main);
    // Found by git itself, the git dir of a checkout's top reads `.git`.
    const recorded = `${path.join(planted.main, '.git')}\n`;
    const env = { ...process.env, GIT_AUTHOR_NAME: 'Zed', GIT_AUTHOR_EMAIL: 'zed@e.test' };
    const opts = { cwd: planted.main, env, encoding: 'utf8' as const };
    expect((await exec('git', ['rev-parse', '--git-dir'], opts)).stdout).toBe(recorded);
    expect(execFileSyncInRunner('git', ['rev-parse', '--git-dir'], opts)).toBe(recorded);
    const spawned = spawnGit(['rev-parse', '--git-dir'], { cwd: planted.main });
    let out = '';
    spawned.stdout?.on('data', (chunk: Buffer) => (out += chunk.toString()));
    await new Promise((resolve) => spawned.on('close', resolve));
    expect(out).toBe(recorded);
    expect((await exec('git', ['var', 'GIT_AUTHOR_IDENT'], opts)).stdout).toMatch(/^Zed </);
    expect(
      (await exec('git', ['rev-parse', '--git-dir'], { cwd: planted.worktree })).stdout,
    ).not.toBe(recorded);
  });

  it('makes a task worktree from a marked checkout', async () => {
    const planted = plantedWorktree();
    markSandboxedCheckout(planted.main);

    const { path: made } = await createWorktree(planted.main, 'task/y', [], 'main');

    expect(planted.ran()).toEqual([]);
    expect(fs.readFileSync(path.join(made, 'base.md'), 'utf8')).toBe('base moved on\n');
    expect(git(made, 'symbolic-ref', '--short', 'HEAD').trim()).toBe('task/y');
    expect(git(made, 'status', '--porcelain')).toBe('');
  });
});
