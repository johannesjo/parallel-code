// Integration test against real git: what submodules, and clones the app copied into a worktree,
// would lose with it. `nested-repos.test.ts` has the other repositories.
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

import { describeNestedWork } from '../shared/uncommitted-work.js';
import { getUncommittedChangedFiles, getWorktreeStatus, mergeTask } from './git.js';
import { findNestedWork } from './nested-work.js';
import { markSandboxedWorktree } from './sandboxed-worktrees.js';
import { deleteTask } from './tasks.js';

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
function clone(folder: string): string {
  git(base, 'clone', '-q', originUrl(), folder);
  return folder;
}
/** `folder` with this many commits of its own, as `findNestedWork` tells it. */
const holds = (folder: string, commits: number, rest = {}) => ({
  path: folder,
  ...rest,
  work: { commits, stashes: 0, files: [] },
});

beforeEach(() => {
  base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'nested-work-it-')));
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

it('holds only what the same clone in the main checkout lacks', async () => {
  startTask();
  const original = clone(path.join(root, 'service'));
  commit(original, 'local.js');
  write(original, 'one.js', 'changed\n');
  git(original, 'stash', '-q');
  // As the app copies a folder a project lists for its worktrees.
  const service = path.join(worktree, 'service');
  fs.cpSync(original, service, { recursive: true });
  expect(await findNestedWork(worktree)).toEqual([]);
  commit(service, 'new.js');
  expect(await findNestedWork(worktree)).toMatchObject([{ path: 'service', work: { commits: 2 } }]);
});

it.each([
  ['a tag', ['tag', 'v2']],
  ['a ref of a tool', ['update-ref', 'refs/tool/work', 'HEAD']],
])('misses a commit that only %s names in the main checkout', async (_name, keep) => {
  startTask();
  // Without a remote, every commit is one of its own.
  const original = path.join(root, 'service');
  git(root, 'init', '-q', '-b', 'main', original);
  commit(original, 'local.js');
  const service = path.join(worktree, 'service');
  fs.cpSync(original, service, { recursive: true });
  expect(await findNestedWork(worktree)).toEqual([]);
  git(service, 'checkout', '-q', '--detach');
  commit(service, 'new.js');
  git(service, ...keep);
  git(service, 'checkout', '-q', 'main');
  expect(await findNestedWork(worktree)).toEqual([holds('service', 2)]);
});

it('sees what Claude Code left in the worktrees it makes for its sub agents', async () => {
  startTask();
  const folder = '.claude/worktrees/agent-1';
  const agent = path.join(worktree, folder);
  git(worktree, 'worktree', 'add', '-q', '-b', 'agent-1', agent);
  // The branch stays in the repository when the folder goes.
  commit(agent, 'new.js');
  expect(await findNestedWork(worktree)).toEqual([]);
  git(agent, 'checkout', '-q', '--detach');
  expect(await findNestedWork(worktree)).toEqual([]);
  commit(agent, 'on no branch.js');
  expect(await findNestedWork(worktree)).toEqual([holds(folder, 1)]);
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
  const submodule = { submodule: true };

  it('holds none as the project has it', async () => {
    expect(await findNestedWork(worktree)).toEqual([]);
    checkOut();
    expect(await findNestedWork(worktree)).toEqual([]);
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
    expect(await findNestedWork(worktree)).toEqual([]);
  });

  it('keeps a merged task whose commit in it is nowhere else', async () => {
    checkOut();
    git(lib, 'checkout', '-q', '-b', 'fix');
    const fix = commit(lib, 'fix.js');
    git(worktree, 'commit', '-qam', 'Use the fix');
    const { kept } = await mergeTask(root, BRANCH, false, null, true, 'main', worktree);
    // The merge lands; only the commit it points at must not go.
    expect(git(root, 'rev-parse', 'main:vendor/lib')).toBe(fix);
    expect(kept).toEqual([
      'The submodule vendor/lib in this worktree has 1 commit that is on no remote.',
    ]);
    const closing = {
      agentIds: [],
      branchName: BRANCH,
      deleteBranch: true,
      projectRoot: root,
      worktreePath: worktree,
      mergedHead: git(worktree, 'rev-parse', 'HEAD'),
    };
    // A commit is no change a build made.
    expect(await deleteTask({ ...closing, nestedChanges: true })).toEqual({ kept });
    expect(git(lib, 'rev-parse', 'fix')).toBe(fix);

    git(lib, 'push', '-q', 'origin', 'fix');
    expect(await deleteTask(closing)).toEqual({});
    expect(fs.existsSync(worktree)).toBe(false);
  });

  it.each(['none', 'dirty', 'all'])(
    'has changes of its own, whatever Git is to ignore of it (%s)',
    async (ignore) => {
      git(worktree, 'config', '-f', '.gitmodules', 'submodule.vendor/lib.ignore', ignore);
      git(worktree, 'commit', '-qam', 'Ignore the library');
      checkOut();
      write(lib, 'build.o', 'built\n');
      write(lib, 'one.js', 'changed\n');
      const found = await findNestedWork(worktree);
      expect(describeNestedWork(found)).toEqual([
        'The submodule vendor/lib in this worktree has 2 uncommitted changed files (one.js, build.o), 1 of them new.',
      ]);
      // A commit of the task does not take them.
      expect(await getUncommittedChangedFiles(worktree, true)).toEqual([]);
      const status = () => getWorktreeStatus(worktree, 'main', true);
      expect(await status()).toMatchObject({ has_uncommitted_changes: false });

      // It does take the commit that the project uses.
      git(lib, 'checkout', '-q', '-f', 'v1');
      fs.rmSync(path.join(lib, 'build.o'));
      expect(await findNestedWork(worktree)).toEqual([]);
      expect(await status()).toMatchObject({
        has_uncommitted_changes: true,
        uncommitted_files: [{ path: 'vendor/lib', status: 'M' }],
      });
    },
  );

  it('goes with a merged task once the user was told of its changes', async () => {
    checkOut();
    write(lib, 'build.o', 'built\n');
    const repositories = describeNestedWork(await findNestedWork(worktree));
    const { merged_head: mergedHead } = await mergeTask(root, BRANCH, false, null, false, 'main');
    const closing = {
      ...{ agentIds: [], branchName: BRANCH, deleteBranch: true },
      ...{ projectRoot: root, worktreePath: worktree, mergedHead },
    };
    expect(await deleteTask(closing)).toEqual({ kept: repositories });
    expect(await deleteTask({ ...closing, shown: { files: [], repositories } })).toEqual({});
    expect(fs.existsSync(worktree)).toBe(false);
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
    expect(await findNestedWork(worktree)).toEqual([holds('vendor/lib/inner', 1, submodule)]);
    git(inner, 'push', '-q', 'origin', 'fix');
    expect(await findNestedWork(worktree)).toEqual([]);
  });

  it('is not asked, but may hold work, where a Docker agent could write', async () => {
    checkOut();
    const ran = path.join(base, 'ran');
    markSandboxedWorktree(worktree);
    git(lib, 'config', 'core.fsmonitor', `touch "${ran.replace(/\\/g, '/')}"; false`);
    expect(await findNestedWork(worktree)).toEqual([
      { path: 'vendor/lib', ...submodule, work: null },
    ]);
    expect(fs.existsSync(ran)).toBe(false);
  });
});
