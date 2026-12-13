import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  SANDBOXED_GIT_CONFIG,
  SandboxedGitError,
  forgetSandboxedWorktree,
  loadSandboxedWorktrees,
  markSandboxedCheckout,
  markSandboxedWorktree,
  neutralFolder,
  neutralFolderEnv,
  sandboxedGitArgs,
  sandboxedGitRun,
  sandboxedToolEnv,
  sandboxedWorktreeOf,
} from './sandboxed-worktrees.js';

const made: string[] = [];
let journal = '';

function tempDir(): string {
  // Native, so Windows short names (RUNNER~1) come out spelled in full, as git spells them.
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sandboxed-wt-')));
  made.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/** A repository and a task worktree of it, laid out as the app makes them. */
function linkedWorktree(): { main: string; worktree: string } {
  const main = path.join(tempDir(), 'main');
  fs.mkdirSync(main);
  git(main, 'init', '-q', '-b', 'main');
  git(
    main,
    '-c',
    'user.email=t@e.test',
    '-c',
    'user.name=T',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'base',
  );
  const worktree = path.join(main, '.worktrees', 'task', 'x');
  git(main, 'worktree', 'add', '-q', '-b', 'task/x', worktree);
  return { main, worktree };
}

/**
 * Replaces a file's content. Git for Windows marks a worktree's `.git` hidden,
 * and Windows refuses to overwrite a hidden file in place.
 */
function rewrite(file: string, content: string): void {
  fs.rmSync(file);
  fs.writeFileSync(file, content);
}

const HARDENING = SANDBOXED_GIT_CONFIG.flatMap((setting) => ['-c', setting]);

function gitDirOf(worktree: string): string {
  return fs
    .readFileSync(path.join(worktree, '.git'), 'utf8')
    .replace(/^gitdir:\s*/, '')
    .trim();
}

beforeEach(() => {
  journal = path.join(tempDir(), 'sandboxed-worktrees.json');
  loadSandboxedWorktrees(journal, null);
});

afterEach(() => {
  loadSandboxedWorktrees(journal, null);
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('sandboxedGitArgs', () => {
  it('leaves git alone outside sandboxed worktrees', () => {
    const { main, worktree } = linkedWorktree();
    const args = ['status', '--porcelain'];
    expect(sandboxedGitArgs(args, worktree)).toBe(args);
    markSandboxedWorktree(worktree);
    expect(sandboxedGitArgs(args, main)).toBe(args);
    expect(sandboxedGitArgs(args, path.dirname(worktree))).toBe(args);
  });

  it('turns off hooks, fsmonitor and submodule recursion in a sandboxed worktree', () => {
    const { main, worktree } = linkedWorktree();
    markSandboxedWorktree(worktree);
    fs.mkdirSync(path.join(worktree, 'src'));

    expect(sandboxedGitArgs(['log', '-1'], worktree)).toEqual([...HARDENING, 'log', '-1']);
    expect(sandboxedGitArgs(['log'], path.join(worktree, 'src'))).toEqual([...HARDENING, 'log']);
    // Where git runs is the cwd moved by any leading -C.
    expect(sandboxedGitArgs(['-C', worktree, 'log'], main)).toEqual([
      '-C',
      worktree,
      ...HARDENING,
      'log',
    ]);
    // Last before the command, so they win over the caller's own settings.
    expect(sandboxedGitArgs(['-c', 'core.hooksPath=.husky', 'log'], worktree)).toEqual([
      '-c',
      'core.hooksPath=.husky',
      ...HARDENING,
      'log',
    ]);
    expect(HARDENING).toEqual(
      expect.arrayContaining([
        'core.fsmonitor=false',
        `core.hooksPath=${os.devNull}`,
        'diff.ignoreSubmodules=dirty',
        'submodule.recurse=false',
      ]),
    );
  });

  it('has status and the diffs leave submodules alone, whatever the caller asked', () => {
    const { worktree } = linkedWorktree();
    markSandboxedWorktree(worktree);
    expect(sandboxedGitArgs(['--no-optional-locks', 'diff-files', '--quiet'], worktree)).toEqual([
      '--no-optional-locks',
      ...HARDENING,
      'diff-files',
      '--ignore-submodules=dirty',
      '--quiet',
    ]);
    // A pathspec past `--` is left as it is.
    expect(
      sandboxedGitArgs(
        ['status', '--porcelain', '--ignore-submodules=none', '--', '--ignore-submodules'],
        worktree,
      ),
    ).toEqual([
      ...HARDENING,
      'status',
      '--ignore-submodules=dirty',
      '--porcelain',
      '--',
      '--ignore-submodules',
    ]);
    // git status takes the option shortened too.
    expect(sandboxedGitArgs(['status', '--ignore-sub=none'], worktree)).toEqual([
      ...HARDENING,
      'status',
      '--ignore-submodules=dirty',
    ]);
    expect(sandboxedGitArgs(['diff', '--ignore-submodules', 'HEAD'], worktree)).toEqual([
      ...HARDENING,
      'diff',
      '--ignore-submodules=dirty',
      'HEAD',
    ]);
  });

  it('quiets a checkout, which would otherwise ask submodules about local changes', () => {
    const { worktree } = linkedWorktree();
    markSandboxedWorktree(worktree);
    expect(sandboxedGitArgs(['checkout', 'main'], worktree)).toEqual([
      ...HARDENING,
      'checkout',
      '-q',
      'main',
    ]);
    expect(sandboxedGitArgs(['switch', '--quiet', 'main'], worktree)).toEqual([
      ...HARDENING,
      'switch',
      '--quiet',
      'main',
    ]);
  });

  it('refuses commands that run git inside submodules or resume state the agent wrote', () => {
    const { main, worktree } = linkedWorktree();
    markSandboxedWorktree(worktree);
    const refused = [
      ['add', '-A'],
      ['stash'],
      ['stash', 'push', '-m', 'x'],
      ['stash', 'apply'],
      ['merge', '--no-edit', 'main'],
      ['merge', '--ff-only', 'main'],
      ['merge', '--abort'],
      ['pull'],
      ['rm', '-q', 'a'],
      ['mv', 'a', 'b'],
      ['submodule', 'update'],
      ['rebase', 'main'],
      ['rebase', '--quit'],
      ['rebase', '--autostash', 'main'],
      ['rebase', '--abort'],
      ['rebase', '--continue'],
      ['rebase', '-i', 'main'],
      ['rebase', '--exec=make', 'main'],
      ['cherry-pick', '--continue'],
      ['checkout', '--recurse-submodules', 'main'],
      ['fetch', '--recurse-submodules=on-demand'],
      ['diff', '--submodule=diff'],
      ['log', '--submodule'],
      ['am', 'patch.mbox'],
      ['am', '--3w', 'patch.mbox'],
      ['merge-recursive', 'HEAD', '--', 'HEAD', 'main'],
      ['merge-subtree', 'HEAD', '--', 'HEAD', 'main'],
      // git takes a long option shortened and short options bundled.
      ['checkout', '--mer', 'main'],
      ['checkout', '-qm', 'main'],
      ['switch', '--conflict=diff3', 'main'],
      ['switch', '--co=diff3', 'main'],
      ['checkout', '--r', 'main'],
      ['fetch', '--recurse-sub=yes'],
    ];
    for (const args of refused) {
      expect(() => sandboxedGitArgs(args, worktree), args.join(' ')).toThrow(SandboxedGitError);
      // Outside a sandboxed worktree nothing is refused.
      expect(sandboxedGitArgs(args, main)).toBe(args);
    }
    const allowed = [
      ['stash', 'list'],
      ['diff', '--submodule=short'],
      ['fetch', '--recurse-submodules=no'],
      ['checkout', '--', '--autostash'],
      ['merge-base', '--is-ancestor', 'main', 'HEAD'],
      ['checkout', '-b', 'merge-fix'],
      ['switch', '--create', 'conflict-fix'],
      ['gc', '--auto'],
      ['commit', '--message=--sub'],
    ];
    for (const args of allowed) {
      expect(() => sandboxedGitArgs(args, worktree), args.join(' ')).not.toThrow();
    }
  });

  it('matches a worktree however its path is spelled', () => {
    const { worktree } = linkedWorktree();
    const link = path.join(tempDir(), 'link');
    fs.symlinkSync(worktree, link);
    markSandboxedWorktree(link);
    expect(sandboxedWorktreeOf(worktree)).toBe(link);
    forgetSandboxedWorktree(link);
    markSandboxedWorktree(worktree);
    expect(sandboxedWorktreeOf(link)).toBe(worktree);
    expect(sandboxedWorktreeOf(`${worktree}-other`)).toBeNull();
  });

  it('refuses a .git file that points into the worktree', () => {
    const { worktree } = linkedWorktree();
    markSandboxedWorktree(worktree);
    git(worktree, 'init', '-q', '--bare', 'fake');
    rewrite(path.join(worktree, '.git'), 'gitdir: ./fake\n');
    expect(() => sandboxedGitArgs(['status'], worktree)).toThrow(SandboxedGitError);
    expect(() => sandboxedGitArgs(['status'], worktree)).toThrow(/no longer leads/);
  });

  it('refuses a git dir in the worktree even when its commondir leads out', () => {
    const { main, worktree } = linkedWorktree();
    markSandboxedWorktree(worktree);
    // Config would still come from the real repository, but config.worktree,
    // HEAD and the index from the agent's copy.
    const fake = path.join(worktree, 'admin');
    fs.cpSync(gitDirOf(worktree), fake, { recursive: true });
    fs.writeFileSync(path.join(fake, 'commondir'), `${path.join(main, '.git')}\n`);
    rewrite(path.join(worktree, '.git'), `gitdir: ${fake}\n`);
    expect(() => sandboxedGitArgs(['status'], worktree)).toThrow(/no longer leads/);
  });

  it('refuses a .git rewritten to lead to a repository outside every sandboxed folder', () => {
    // Somewhere else a container can write, as a shared agent-auth folder.
    const { worktree } = linkedWorktree();
    markSandboxedWorktree(worktree);
    const elsewhere = path.join(tempDir(), 'planted.git');
    git(path.dirname(elsewhere), 'init', '-q', '--bare', elsewhere);
    rewrite(path.join(worktree, '.git'), `gitdir: ${elsewhere}\n`);
    expect(() => sandboxedGitArgs(['status'], worktree)).toThrow(/no longer leads/);
  });

  it('refuses a worktree whose .git is not the file git made', () => {
    const { worktree } = linkedWorktree();
    markSandboxedWorktree(worktree);
    const pointer = path.join(worktree, '.git');
    fs.rmSync(pointer);
    // Git would go on to the main checkout's .git, the repository's common dir.
    expect(() => sandboxedGitArgs(['status'], worktree)).toThrow(/no longer leads/);
    fs.mkdirSync(pointer);
    expect(() => sandboxedGitArgs(['status'], worktree)).toThrow(/no longer leads/);
    fs.rmSync(pointer, { recursive: true });
    fs.writeFileSync(pointer, 'not a pointer\n');
    expect(() => sandboxedGitArgs(['status'], worktree)).toThrow(/names no git dir/);
  });

  it('refuses a git dir whose commondir was changed', () => {
    const { worktree } = linkedWorktree();
    markSandboxedWorktree(worktree);
    const fakeCommon = path.join(tempDir(), 'common.git');
    git(path.dirname(fakeCommon), 'init', '-q', '--bare', fakeCommon);
    fs.writeFileSync(path.join(gitDirOf(worktree), 'commondir'), `${fakeCommon}\n`);
    expect(() => sandboxedGitArgs(['status'], worktree)).toThrow(/no longer leads/);
  });

  it("refuses a worktree whose git dir's config.worktree changed, once git reads it", () => {
    const { main, worktree } = linkedWorktree();
    markSandboxedWorktree(worktree);
    const configWorktree = path.join(gitDirOf(worktree), 'config.worktree');
    fs.writeFileSync(configWorktree, '[core]\n\tfsmonitor = /bin/false\n');
    // Read only with extensions.worktreeConfig on.
    expect(() => sandboxedGitArgs(['status'], worktree)).not.toThrow();
    git(main, 'config', 'extensions.worktreeConfig', 'true');
    expect(() => sandboxedGitArgs(['status'], worktree)).toThrow(/config\.worktree changed/);
    fs.rmSync(configWorktree);
    expect(() => sandboxedGitArgs(['status'], worktree)).not.toThrow();
    // As the container mounts leave it.
    fs.writeFileSync(configWorktree, '');
    expect(() => sandboxedGitArgs(['status'], worktree)).not.toThrow();
  });

  it('reads a .git file and commondir as git does', () => {
    // git takes everything after "gitdir: ", spaces too, and strips only line ends.
    const { worktree } = linkedWorktree();
    markSandboxedWorktree(worktree);
    const pointer = path.join(worktree, '.git');
    const admin = gitDirOf(worktree);
    for (const content of [`gitdir: ${admin}\r\n`, `gitdir: ${admin}`, `gitdir: ${admin}\0x\n`]) {
      rewrite(pointer, content);
      expect(() => sandboxedGitArgs(['status'], worktree), JSON.stringify(content)).not.toThrow();
    }
    // Windows drops a path's trailing spaces, so there git, and the check, reach
    // the real git dir by the second spelling.
    const misread = [`gitdir:  ${admin}\n`, `gitdir:\t${admin}\n`];
    if (process.platform !== 'win32') misread.push(`gitdir: ${admin} \n`);
    for (const content of misread) {
      rewrite(pointer, content);
      expect(() => sandboxedGitArgs(['status'], worktree), JSON.stringify(content)).toThrow(
        SandboxedGitError,
      );
    }
    rewrite(pointer, `gitdir: ${admin}\n`);
    const commondir = path.join(admin, 'commondir');
    const named = fs.readFileSync(commondir, 'utf8').trim();
    fs.writeFileSync(commondir, `${named}\r\n\n`);
    expect(() => sandboxedGitArgs(['status'], worktree)).not.toThrow();
    // A folder named "  .." in the git dir, which a sub-task's agent can write, would be the common dir.
    fs.writeFileSync(commondir, `  ${named}\n`);
    expect(() => sandboxedGitArgs(['status'], worktree)).toThrow(/no longer leads/);
  });

  it('refuses a checkout subfolder that gained a .git of its own', () => {
    // Same git dir, but git would take the subfolder for the top of the checkout.
    const { main } = linkedWorktree();
    const sub = path.join(main, 'packages', 'app');
    fs.mkdirSync(sub, { recursive: true });
    markSandboxedCheckout(sub);
    expect(() => sandboxedGitArgs(['status'], sub)).not.toThrow();
    fs.writeFileSync(path.join(sub, '.git'), `gitdir: ${path.join(main, '.git')}\n`);
    expect(() => sandboxedGitArgs(['status'], sub)).toThrow(/no longer leads/);
  });

  it('gives git the git dirs and work tree the folder had when it was marked', () => {
    const { main, worktree } = linkedWorktree();
    markSandboxedWorktree(worktree);
    const sub = path.join(worktree, 'src');
    fs.mkdirSync(sub);
    const expected = {
      GIT_DIR: fs.realpathSync(gitDirOf(worktree)),
      GIT_COMMON_DIR: fs.realpathSync(path.join(main, '.git')),
      GIT_WORK_TREE: worktree,
    };
    expect(sandboxedGitRun(['status'], worktree).env).toEqual(expected);
    expect(sandboxedGitRun(['status'], sub).env).toEqual(expected);
    expect(sandboxedGitRun(['status'], main).env).toBeNull();
  });

  it('gives a tool that runs git itself the same git dirs, and the settings as environment config', () => {
    const { main, worktree } = linkedWorktree();
    markSandboxedWorktree(worktree);
    const mine = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.name', GIT_CONFIG_VALUE_0: 'Me' };
    const env = sandboxedToolEnv(worktree, mine) ?? {};
    expect(env).toMatchObject(sandboxedGitRun(['status'], worktree).env ?? { missing: true });
    // After the config the environment already holds, which stays as it was.
    expect(env.GIT_CONFIG_COUNT).toBe(String(1 + SANDBOXED_GIT_CONFIG.length));
    expect(env).not.toHaveProperty('GIT_CONFIG_KEY_0');
    const given = SANDBOXED_GIT_CONFIG.map(
      (_, i) => `${env[`GIT_CONFIG_KEY_${i + 1}`]}=${env[`GIT_CONFIG_VALUE_${i + 1}`]}`,
    );
    expect(given).toEqual([...SANDBOXED_GIT_CONFIG]);
    // git reads them so.
    const read = execFileSync('git', ['config', '--get', 'core.hooksPath'], {
      cwd: worktree,
      env: { ...process.env, ...mine, ...env },
      encoding: 'utf8',
    });
    expect(read.trim()).toBe(os.devNull);
    expect(sandboxedToolEnv(main, {})).toBeNull();
    expect(sandboxedToolEnv(path.join(worktree, 'src'), {})).toMatchObject({
      GIT_WORK_TREE: worktree,
    });
  });

  it('refuses a tool where it refuses git', () => {
    const { worktree } = linkedWorktree();
    markSandboxedWorktree(worktree);
    git(worktree, 'init', '-q', '--bare', 'fake');
    rewrite(path.join(worktree, '.git'), 'gitdir: ./fake\n');
    expect(() => sandboxedToolEnv(worktree, {})).toThrow(/no longer leads/);
  });

  it("gives tools an empty folder of the app's own, above which git does not look", () => {
    const folder = neutralFolder();
    const dataFolder = path.dirname(journal);
    expect(path.dirname(folder)).toBe(dataFolder);
    expect(fs.readdirSync(folder)).toEqual([]);
    expect(neutralFolderEnv()).toEqual({ GIT_CEILING_DIRECTORIES: dataFolder });
    git(dataFolder, 'init', '-q');
    // git prints forward slashes on Windows.
    expect(path.resolve(git(folder, 'rev-parse', '--show-toplevel').trim())).toBe(dataFolder);
    expect(() =>
      execFileSync('git', ['rev-parse', '--show-toplevel'], {
        cwd: folder,
        env: { ...process.env, ...neutralFolderEnv() },
        stdio: 'pipe',
      }),
    ).toThrow(/not a git repository/);
  });

  it('keeps what it found when a worktree is marked again', () => {
    const { worktree } = linkedWorktree();
    markSandboxedWorktree(worktree);
    git(worktree, 'init', '-q', '--bare', 'fake');
    rewrite(path.join(worktree, '.git'), 'gitdir: ./fake\n');
    markSandboxedWorktree(worktree);
    expect(() => sandboxedGitArgs(['status'], worktree)).toThrow(/no longer leads/);
  });

  it('refuses every command in a worktree whose git dir was already inside it', () => {
    const { worktree } = linkedWorktree();
    git(worktree, 'init', '-q', '--bare', 'fake');
    rewrite(path.join(worktree, '.git'), 'gitdir: ./fake\n');
    markSandboxedWorktree(worktree);
    expect(() => sandboxedGitArgs(['log'], worktree)).toThrow(/failed the checks/);
  });

  it('refuses a repository inside the worktree but not the worktree itself', () => {
    const { worktree } = linkedWorktree();
    markSandboxedWorktree(worktree);
    const nested = path.join(worktree, 'vendor', 'lib');
    fs.mkdirSync(nested, { recursive: true });
    git(nested, 'init', '-q');
    expect(() => sandboxedGitArgs(['status'], nested)).toThrow(/is a repository inside it/);
    expect(() => sandboxedGitArgs(['status'], path.join(nested, '..'))).not.toThrow();
    expect(sandboxedGitArgs(['log'], worktree)).toEqual([...HARDENING, 'log']);
  });

  it('accepts a checkout whose git dir has no commondir', () => {
    const root = tempDir();
    const checkout = path.join(root, 'checkout');
    git(root, 'init', '-q', `--separate-git-dir=${path.join(root, 'repo.git')}`, checkout);
    markSandboxedWorktree(checkout);
    expect(sandboxedGitArgs(['log'], checkout)).toEqual([...HARDENING, 'log']);
  });
});

describe('a sandboxed checkout', () => {
  it("hardens git in a direct task's checkout but not in the task worktrees under it", () => {
    const { main, worktree } = linkedWorktree();
    markSandboxedCheckout(main);
    expect(sandboxedWorktreeOf(main)).toBe(main);
    expect(sandboxedGitArgs(['log'], main)).toEqual([...HARDENING, 'log']);
    // Its container reads these but cannot write them.
    const args = ['log'];
    expect(sandboxedGitArgs(args, worktree)).toBe(args);
    expect(sandboxedGitArgs(args, path.join(main, '.git'))).toBe(args);
    expect(sandboxedWorktreeOf(worktree)).toBeNull();
  });

  it('leaves a Docker worktree under it to its own mark', () => {
    const { main, worktree } = linkedWorktree();
    markSandboxedCheckout(main);
    markSandboxedWorktree(worktree);
    expect(sandboxedWorktreeOf(worktree)).toBe(worktree);
    // Its git dir is in the checkout's read-only .git.
    expect(sandboxedGitArgs(['log'], worktree)).toEqual([...HARDENING, 'log']);
  });

  it('refuses a repository made in it', () => {
    const { main } = linkedWorktree();
    markSandboxedCheckout(main);
    const nested = path.join(main, 'vendor');
    fs.mkdirSync(nested);
    git(nested, 'init', '-q');
    expect(() => sandboxedGitArgs(['status'], nested)).toThrow(/is a repository inside it/);
  });

  it('refuses a checkout whose .git was swapped', () => {
    const { main } = linkedWorktree();
    markSandboxedCheckout(main);
    fs.renameSync(path.join(main, '.git'), path.join(main, 'real.git'));
    fs.writeFileSync(path.join(main, '.git'), 'gitdir: real.git\n');
    expect(() => sandboxedGitArgs(['status'], main)).toThrow(/no longer leads/);
  });

  it('covers a folder inside a checkout, whose git dir is above it', () => {
    const { main } = linkedWorktree();
    const sub = path.join(main, 'packages', 'app');
    fs.mkdirSync(sub, { recursive: true });
    markSandboxedCheckout(sub);
    expect(sandboxedGitArgs(['log'], sub)).toEqual([...HARDENING, 'log']);
    // Outside it, git is left alone.
    const args = ['log'];
    expect(sandboxedGitArgs(args, main)).toBe(args);
  });
});

describe('the sandboxed worktree journal', () => {
  type Entry = { path: string; checkout: boolean };
  const entries = () =>
    (JSON.parse(fs.readFileSync(journal, 'utf8')) as { folders: Entry[] }).folders;
  const journaled = () => entries().map((entry) => entry.path);

  it('keeps marks across restarts until the worktree is removed', () => {
    const root = tempDir();
    const [a, b] = [path.join(root, 'a'), path.join(root, 'b')];
    fs.mkdirSync(a);
    fs.mkdirSync(b);
    markSandboxedWorktree(a);
    markSandboxedWorktree(b);
    expect(journaled()).toEqual([a, b]);
    forgetSandboxedWorktree(b);
    expect(journaled()).toEqual([a]);

    markSandboxedWorktree(b);
    loadSandboxedWorktrees(journal, null);
    expect(sandboxedWorktreeOf(a)).toBe(a);
    expect(sandboxedWorktreeOf(b)).toBe(b);

    // Deleted while the app was closed: dropped at the next start.
    fs.rmSync(b, { recursive: true });
    loadSandboxedWorktrees(journal, null);
    expect(sandboxedWorktreeOf(b)).toBeNull();
    expect(journaled()).toEqual([a]);
  });

  it('marks the worktrees of saved tasks that run in Docker', () => {
    const root = tempDir();
    const dir = (name: string) => {
      const p = path.join(root, name);
      fs.mkdirSync(p);
      return p;
    };
    const [own, child, coordinator, direct, plain] = [
      dir('own'),
      dir('child'),
      dir('coordinator'),
      dir('direct'),
      dir('plain'),
    ];
    const state = JSON.stringify({
      tasks: {
        a: { gitIsolation: 'worktree', worktreePath: own, dockerMode: true },
        b: { gitIsolation: 'worktree', worktreePath: child, coordinatedBy: 'c' },
        c: { gitIsolation: 'worktree', worktreePath: coordinator, dockerMode: true },
        d: { gitIsolation: 'direct', worktreePath: direct, dockerMode: true },
        e: { gitIsolation: 'worktree', worktreePath: plain },
        f: { gitIsolation: 'worktree', worktreePath: path.join(root, 'gone'), dockerMode: true },
      },
    });
    loadSandboxedWorktrees(journal, state);
    expect([own, child, coordinator, direct].map(sandboxedWorktreeOf)).toEqual([
      own,
      child,
      coordinator,
      direct,
    ]);
    expect(sandboxedWorktreeOf(plain)).toBeNull();
    expect(entries().map(({ path: p, checkout }) => [p, checkout])).toEqual([
      [own, false],
      [child, false],
      [coordinator, false],
      [direct, true],
    ]);
  });

  it("drops a checkout's mark with its direct task, and keeps what it found until then", () => {
    const { main } = linkedWorktree();
    const state = JSON.stringify({
      tasks: { d: { gitIsolation: 'direct', worktreePath: main, dockerMode: true } },
    });
    markSandboxedCheckout(main);
    fs.renameSync(path.join(main, '.git'), path.join(main, 'real.git'));
    fs.writeFileSync(path.join(main, '.git'), 'gitdir: real.git\n');
    loadSandboxedWorktrees(journal, state);
    expect(() => sandboxedGitArgs(['status'], main)).toThrow(/no longer leads/);

    // Closed, its task is gone from the saved state.
    loadSandboxedWorktrees(journal, JSON.stringify({ tasks: {} }));
    expect(sandboxedWorktreeOf(main)).toBeNull();
    expect(journaled()).toEqual([]);
  });

  it('starts empty from a journal it cannot read', () => {
    fs.writeFileSync(journal, 'not json');
    loadSandboxedWorktrees(journal, '{"tasks": 3}');
    expect(sandboxedWorktreeOf(os.tmpdir())).toBeNull();
  });
});
