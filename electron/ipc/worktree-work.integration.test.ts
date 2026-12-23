// Integration test against real git: what repositories inside a worktree would lose with it. The
// task's own repository says little about a submodule and nothing about a clone it ignores.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';

vi.mock('./pty.js', async (original) => ({
  ...(await original<typeof import('./pty.js')>()),
  stopAgents: async () => {},
}));

import { getWorktreeStatus, mergeTask } from './git.js';
import { markSandboxedWorktree } from './sandboxed-worktrees.js';
import { deleteTask } from './tasks.js';
import { worktreeWork } from './worktree-work.js';

const BRANCH = 'task/x';
let base: string;
/** A bare repository, the origin of every clone below. */
let origin: string;
let root: string;
let worktree: string;

function git(cwd: string, ...args: string[]): string {
  const settings = ['protocol.file.allow=always', 'user.email=test@test.local', 'user.name=Test'];
  const options = settings.flatMap((setting) => ['-c', setting]);
  return execFileSync('git', [...options, ...args], {
    cwd,
    encoding: 'utf8',
    stdio: 'pipe',
  }).trim();
}
const originUrl = () => pathToFileURL(origin).href;
const write = (cwd: string, name: string, text: string) =>
  fs.writeFileSync(path.join(cwd, name), text);
function commit(cwd: string, name: string): string {
  write(cwd, name, `${name}\n`);
  git(cwd, 'add', name);
  git(cwd, 'commit', '-qm', `Add ${name}`);
  return git(cwd, 'rev-parse', 'HEAD');
}
function clone(folder: string, ...options: string[]): string {
  git(base, 'clone', '-q', ...options, originUrl(), folder);
  return folder;
}
const repos = async () => (await worktreeWork(worktree)).repos;

beforeEach(() => {
  base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-work-it-')));
  origin = path.join(base, 'lib.git');
  const lib = path.join(base, 'lib');
  git(base, 'init', '-q', '-b', 'main', lib);
  commit(lib, 'one.js');
  git(lib, 'tag', 'v1');
  commit(lib, 'two.js');
  git(base, 'clone', '-q', '--bare', lib, origin);
  root = path.join(base, 'app');
  worktree = path.join(root, '.worktrees', 'task', 'x');
  git(base, 'init', '-q', '-b', 'main', root);
  // The app itself runs git without the settings above.
  git(root, 'config', 'user.email', 'test@test.local');
  git(root, 'config', 'user.name', 'Test');
  git(root, 'config', 'commit.gpgsign', 'false');
  write(root, '.gitignore', '.worktrees/\n.claude/\nservice/\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'Initial');
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

const startTask = () => git(root, 'worktree', 'add', '-q', '-b', BRANCH, worktree);

describe('a clone the project ignores', () => {
  beforeEach(startTask);

  it.each<[string, (service: string) => void]>([
    ['an edit', (service) => write(service, 'one.js', 'changed\n')],
    ['a new file', (service) => write(service, 'new.js', 'new\n')],
    ['a commit', (service) => void commit(service, 'new.js')],
    [
      'a commit on a branch that is not checked out',
      (service) => {
        git(service, 'checkout', '-q', '-b', 'fix');
        commit(service, 'new.js');
        git(service, 'checkout', '-q', 'main');
      },
    ],
    [
      'a stash',
      (service) => {
        write(service, 'one.js', 'changed\n');
        git(service, 'stash', '-q');
      },
    ],
    [
      'a commit with a tag of its own',
      (service) => {
        commit(service, 'new.js');
        git(service, 'tag', 'v2');
      },
    ],
  ])('may hold work: %s that is not on its origin', async (_, act) => {
    const service = clone(path.join(worktree, 'service'));
    expect(await worktreeWork(worktree)).toEqual({ files: [], repos: [] });
    act(service);
    expect(await worktreeWork(worktree)).toEqual({ files: [], repos: ['service'] });
    expect(await getWorktreeStatus(worktree, 'main', BRANCH)).toMatchObject({
      has_uncommitted_changes: false,
      nested_work: ['service'],
    });
  });

  it('holds none once everything is pushed', async () => {
    const service = clone(path.join(worktree, 'service'));
    git(service, 'checkout', '-q', '-b', 'fix');
    commit(service, 'new.js');
    git(service, 'push', '-q', 'origin', 'fix');
    expect(await repos()).toEqual([]);
    expect(await getWorktreeStatus(worktree, 'main', BRANCH)).not.toHaveProperty('nested_work');
  });

  it.each([
    ['a tag', ['--depth', '1', '--branch', 'v1']],
    ['one branch', ['--depth', '1', '--branch', 'main']],
  ])('holds none when it was only made to use %s', async (_, options) => {
    clone(path.join(worktree, 'service'), ...options);
    expect(await repos()).toEqual([]);
  });

  it('may hold work without any origin, but not before anything is in it', async () => {
    const service = path.join(worktree, 'service');
    git(base, 'init', '-q', '-b', 'main', service);
    expect(await repos()).toEqual([]);
    commit(service, 'new.js');
    expect(await repos()).toEqual(['service']);
  });

  it('holds only what the same clone in the main checkout lacks', async () => {
    const original = clone(path.join(root, 'service'));
    commit(original, 'local.js');
    // As the app copies a folder a project lists for its worktrees.
    const service = path.join(worktree, 'service');
    fs.cpSync(original, service, { recursive: true });
    expect(await repos()).toEqual([]);
    commit(service, 'new.js');
    expect(await repos()).toEqual(['service']);
  });

  it('may hold work one folder further down', async () => {
    git(root, 'config', 'status.showUntrackedFiles', 'no');
    write(worktree, '.gitignore', 'repos/\nservice/\n');
    git(worktree, 'commit', '-qam', 'Ignore more');
    const inside = ['packages/web/service/web', 'repos/api'];
    for (const folder of inside) commit(clone(path.join(worktree, folder)), 'new.js');
    clone(path.join(worktree, 'repos', 'pushed'));
    expect(await worktreeWork(worktree)).toEqual({ files: [], repos: inside });
  });

  it('is left alone where the worktree only links to it', async () => {
    const sibling = clone(path.join(base, 'sibling'));
    commit(sibling, 'new.js');
    write(sibling, 'one.js', 'changed\n');
    fs.symlinkSync(sibling, path.join(worktree, 'service'), 'junction');
    expect(await repos()).toEqual([]);
  });

  it('may hold work when Git cannot read it', async () => {
    const service = clone(path.join(worktree, 'service'));
    write(service, path.join('.git', 'HEAD'), 'broken');
    expect(await repos()).toEqual(['service']);
  });
});

it('judges a clone the project does not ignore by what is in it', async () => {
  startTask();
  const tool = clone(path.join(worktree, 'tool'));
  expect(git(worktree, 'status', '--porcelain')).toBe('?? tool/');
  expect(await worktreeWork(worktree)).toEqual({ files: [], repos: [] });
  commit(tool, 'new.js');
  expect(await worktreeWork(worktree)).toEqual({ files: [], repos: ['tool'] });
});

it('may hold work in a clone that was committed like a file', async () => {
  startTask();
  const tool = clone(path.join(worktree, 'packages', 'tool'));
  git(worktree, 'add', '-A');
  git(worktree, 'commit', '-qm', 'Add the tool');
  expect(await worktreeWork(worktree)).toEqual({ files: [], repos: [] });
  commit(tool, 'new.js');
  git(worktree, 'commit', '-qam', 'Update the tool');
  expect(await worktreeWork(worktree)).toEqual({ files: [], repos: ['packages/tool'] });
});

it('does not go where the settings of a submodule lead', async () => {
  startTask();
  // Back to the worktree, without end, and out of it.
  const paths = ['.', '../../../../lib'];
  const settings = paths.map((where) => `[submodule "${where}"]\n\tpath = ${where}\n\turl = ./\n`);
  write(worktree, '.gitmodules', settings.join(''));
  git(worktree, 'add', '-A');
  git(worktree, 'commit', '-qm', 'Submodules');
  expect(fs.existsSync(path.join(worktree, paths[1], '.git'))).toBe(true);
  expect(await worktreeWork(worktree)).toEqual({ files: [], repos: [] });
});

it.each([
  ['Claude Code makes for its sub agents', '.claude/worktrees/agent-1'],
  ['someone makes further down', '.worktrees/feature/side'],
])('looks into the worktrees %s', async (_, folder) => {
  startTask();
  const agent = path.join(worktree, folder);
  git(worktree, 'worktree', 'add', '-q', '-b', 'agent-1', agent);
  // The branch stays in the repository when the folder goes.
  commit(agent, 'new.js');
  expect(await repos()).toEqual([]);
  git(agent, 'checkout', '-q', '--detach');
  expect(await repos()).toEqual([]);
  commit(agent, 'on no branch.js');
  expect(await repos()).toEqual([folder]);
  git(agent, 'checkout', '-q', 'agent-1');
  write(agent, 'new.js', 'changed\n');
  expect(await repos()).toEqual([folder]);
});

describe('a submodule', () => {
  let lib: string;
  beforeEach(() => {
    git(root, 'submodule', 'add', '-q', originUrl(), 'vendor/lib');
    git(root, 'commit', '-qm', 'Use the library');
    startTask();
    lib = path.join(worktree, 'vendor', 'lib');
  });
  const checkOut = () => git(worktree, 'submodule', 'update', '-q', '--init');

  it('holds none as the project has it', async () => {
    expect(await worktreeWork(worktree)).toEqual({ files: [], repos: [] });
    checkOut();
    expect(await worktreeWork(worktree)).toEqual({ files: [], repos: [] });
  });

  it('holds none at a commit its origin has on no branch any more', async () => {
    const other = clone(path.join(base, 'other'));
    git(other, 'checkout', '-q', '-b', 'gone');
    const pinned = commit(other, 'pinned.js');
    git(other, 'push', '-q', 'origin', `gone:refs/keep/gone`);
    git(worktree, 'update-index', '--cacheinfo', `160000,${pinned},vendor/lib`);
    git(worktree, 'commit', '-qm', 'Pin the library');
    checkOut();
    expect(git(lib, 'rev-parse', 'HEAD')).toBe(pinned);
    expect(git(lib, 'branch', '-r', '--contains', pinned)).toBe('');
    expect(await repos()).toEqual([]);
  });

  it('keeps a merged task whose commit in it is nowhere else', async () => {
    checkOut();
    git(lib, 'checkout', '-q', '-b', 'fix');
    const fix = commit(lib, 'fix.js');
    git(worktree, 'commit', '-qam', 'Use the fix');
    const merge = () => mergeTask(root, BRANCH, false, null, true, 'main', worktree);
    const { kept } = await merge();
    // The merge lands; only the commit it points at must not go.
    expect(git(root, 'rev-parse', 'main:vendor/lib')).toBe(fix);
    expect(kept).toBe(
      'The task stays open: repositories inside its worktree may hold work that is nowhere else ' +
        '(vendor/lib). Push what you need from them, then close the task.',
    );
    const closing = {
      agentIds: [],
      branchName: BRANCH,
      deleteBranch: true,
      projectRoot: root,
      worktreePath: worktree,
      mergedHead: git(worktree, 'rev-parse', 'HEAD'),
    };
    expect(await deleteTask(closing)).toEqual({ kept });
    expect(git(lib, 'rev-parse', 'fix')).toBe(fix);

    git(lib, 'push', '-q', 'origin', 'fix');
    expect(await deleteTask(closing)).toEqual({});
    expect(fs.existsSync(worktree)).toBe(false);
  });

  it('is not to be committed for a change inside it', async () => {
    checkOut();
    write(lib, 'build.o', 'built\n');
    expect(git(worktree, 'status', '--porcelain')).toBe('M vendor/lib');
    expect(await worktreeWork(worktree)).toEqual({ files: [], repos: ['vendor/lib'] });
    fs.rmSync(path.join(lib, 'build.o'));
    // What the project uses of it can be.
    git(lib, 'checkout', '-q', 'v1');
    expect(await worktreeWork(worktree)).toEqual({ files: ['vendor/lib'], repos: [] });
  });

  it('may hold work in a submodule of its own', async () => {
    checkOut();
    git(lib, 'checkout', '-q', '-b', 'nested');
    git(lib, 'submodule', 'add', '-q', originUrl(), 'inner');
    git(lib, 'commit', '-qm', 'Nest');
    const inner = path.join(lib, 'inner');
    git(inner, 'checkout', '-q', '-b', 'fix');
    commit(inner, 'fix.js');
    git(lib, 'commit', '-qam', 'Use the fix');
    git(lib, 'push', '-q', 'origin', 'nested');
    git(worktree, 'commit', '-qam', 'Use the nested library');
    expect(await worktreeWork(worktree)).toEqual({ files: [], repos: ['vendor/lib'] });
    git(inner, 'push', '-q', 'origin', 'fix');
    expect(await worktreeWork(worktree)).toEqual({ files: [], repos: [] });
  });

  it('is not asked, but may hold work, where a Docker agent could write', async () => {
    checkOut();
    const ran = path.join(base, 'ran');
    markSandboxedWorktree(worktree);
    git(lib, 'config', 'core.fsmonitor', `touch "${ran.replace(/\\/g, '/')}"; false`);
    expect(await worktreeWork(worktree)).toEqual({ files: [], repos: ['vendor/lib'] });
    expect(fs.existsSync(ran)).toBe(false);
  });
});
