// Integration test against real git: which files in a worktree's `.claude` folder keep a merged
// task open. The app fills that folder itself, in projects that ignore it and in those that do not.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

vi.mock('./pty.js', async (original) => ({
  ...(await original<typeof import('./pty.js')>()),
  stopAgents: async () => {},
}));

import { createWorktree, ensureClaudeSandboxFiles } from './git-worktree.js';
import { getWorktreeStatus, mergeTask } from './git.js';
import { ensurePlansDirectory } from './plans.js';
import { deleteTask } from './tasks.js';
import { uncommittedWork } from './unmerged-work.js';

const work = async (worktree: string) => (await uncommittedWork(worktree)).map(({ path }) => path);
const LOCAL = '.claude/settings.local.json';
const PERMISSIONS = '{\n  "permissions": {\n    "allow": ["Bash(ls:*)"]\n  }\n}\n';
let root: string;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
}
function write(cwd: string, name: string, text: string): void {
  fs.mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true });
  fs.writeFileSync(path.join(cwd, name), text);
}

beforeEach(() => {
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'claude-folder-it-')));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 'test@test.local');
  git(root, 'config', 'user.name', 'Test');
  git(root, 'config', 'commit.gpgsign', 'false');
  // Claude Code adds its local settings to the user's own ignore file. There is none here.
  git(root, 'config', 'core.excludesFile', path.join(root, '.git', 'no-ignore-file'));
  write(root, 'app.js', 'let a = 1;\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'Initial');
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

/** A task's worktree as the app hands it to an agent. */
async function startTask(branch = 'task/x'): Promise<string> {
  const { path: worktree } = await createWorktree(root, branch, [], 'main');
  ensurePlansDirectory(worktree);
  await ensureClaudeSandboxFiles(worktree, root);
  return worktree;
}

/** The project tracks what `files` put into its `.claude` folder. */
function commitToMain(files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) write(root, name, text);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'Claude settings');
}

it.each<[string, () => Promise<string>]>([
  [
    'a plan',
    async () => {
      const worktree = await startTask();
      write(worktree, '.claude/plans/quiet-river.md', '# Plan\n');
      return worktree;
    },
  ],
  [
    "copies of the main checkout's files",
    async () => {
      write(root, '.claude/commands/ship it.md', 'Ship it\n');
      write(root, '.claude/settings.json', PERMISSIONS);
      write(root, LOCAL, PERMISSIONS);
      return startTask();
    },
  ],
  [
    "the app's settings, once another task has settings of its own",
    async () => {
      const worktree = await startTask();
      const other = await startTask('task/y');
      write(other, '.claude/settings.json', PERMISSIONS);
      write(other, LOCAL, PERMISSIONS);
      // The next agent start anywhere in the repository shows these files to Git again.
      await ensureClaudeSandboxFiles(other, root);
      return worktree;
    },
  ],
  [
    'permissions given in this worktree',
    async () => {
      const worktree = await startTask();
      write(worktree, LOCAL, PERMISSIONS);
      await ensureClaudeSandboxFiles(worktree, root);
      return worktree;
    },
  ],
  [
    'the plans folder set in tracked settings',
    async () => {
      commitToMain({ [LOCAL]: PERMISSIONS });
      return startTask();
    },
  ],
  [
    'the plans folder set over the one in tracked settings',
    async () => {
      commitToMain({ [LOCAL]: '{ "plansDirectory": "docs/plans", "model": "opus" }\n' });
      return startTask();
    },
  ],
])('finishes a task whose Claude folder holds only %s', async (_, prepare) => {
  const worktree = await prepare();
  // Git does list the folder; it is the app that knows better.
  expect(git(worktree, 'status', '--porcelain', '--', '.claude')).not.toBe('');
  expect(await work(worktree)).toEqual([]);
  write(worktree, 'app.js', 'let a = 2;\n');
  git(worktree, 'commit', '-qm', 'Task work', 'app.js');
  expect(await getWorktreeStatus(worktree, 'main', true)).toMatchObject({
    has_uncommitted_changes: false,
  });

  // As the dialog asks for it: the main checkout's own `.claude` may be uncommitted too.
  const [squash, message, cleanup, setAside] = [false, null, true, true];
  const merge = await mergeTask(
    root,
    'task/x',
    squash,
    message,
    cleanup,
    'main',
    worktree,
    undefined,
    setAside,
  );
  expect(merge.kept).toBeUndefined();
  const result = await deleteTask({
    agentIds: [],
    branchName: 'task/x',
    deleteBranch: true,
    projectRoot: root,
    worktreePath: worktree,
    mergedHead: merge.merged_head,
  });
  expect(result).toEqual({});
  expect(fs.existsSync(worktree)).toBe(false);
});

it('keeps what somebody wrote there', async () => {
  write(root, '.claude/commands/ship.md', 'Ship it\n');
  write(root, '.claude/commands/test.md', 'Test it\n');
  const worktree = await startTask();
  write(worktree, '.claude/commands/ship.md', 'Ship it twice\n');
  write(worktree, '.claude/commands/test.md', 'Test me\n');
  write(worktree, '.claude/commands/überall.md', 'New\n');
  write(worktree, '.claude/settings.json', PERMISSIONS);
  write(worktree, 'notes.md', 'Mine\n');
  await ensureClaudeSandboxFiles(worktree, root);
  expect((await work(worktree)).sort()).toEqual([
    '.claude/commands/ship.md',
    '.claude/commands/test.md',
    '.claude/commands/überall.md',
    '.claude/settings.json',
    'notes.md',
  ]);
});

it('keeps every plan but the one in the Library', async () => {
  const worktree = await startTask();
  const plan = (name: string, minutes: number) => {
    write(worktree, name, '# Plan\n');
    const time = Date.UTC(2026, 0, 1, 12, minutes) / 1000;
    fs.utimesSync(path.join(worktree, name), time, time);
  };
  const [first, second, third] = ['quiet-river.md', 'bright-lake.md', 'calm-sea.md'].map(
    (name) => `.claude/plans/${name}`,
  );
  plan(first, 1);
  plan(third, 3);
  plan(second, 2);
  expect(await work(worktree)).toEqual([second, first]);
  // Then the newest of them all, and the only one kept, is one that a commit has.
  plan('docs/plans/login.md', 4);
  git(worktree, 'add', 'docs');
  git(worktree, 'commit', '-qm', 'Plan the login');
  expect(await work(worktree)).toEqual([second, third, first]);
});

it('keeps changes to tracked files there', async () => {
  commitToMain({
    [LOCAL]: PERMISSIONS,
    '.claude/commands/ship.md': 'Ship it\n',
    '.claude/plans/roadmap.md': '# Roadmap\n',
  });
  const worktree = await startTask();
  const settings = JSON.parse(fs.readFileSync(path.join(worktree, LOCAL), 'utf8'));
  write(worktree, LOCAL, JSON.stringify({ ...settings, model: 'opus' }));
  write(worktree, '.claude/plans/roadmap.md', '# Better roadmap\n');
  fs.rmSync(path.join(worktree, '.claude/commands/ship.md'));
  expect((await work(worktree)).sort()).toEqual([
    '.claude/commands/ship.md',
    '.claude/plans/roadmap.md',
    LOCAL,
  ]);
});

it('compares nothing with itself in a checkout that is no worktree', async () => {
  write(root, '.claude/commands/ship.md', 'Ship it\n');
  expect(await work(root)).toEqual(['.claude/commands/ship.md']);
});

it.skipIf(process.platform === 'win32')(
  'does not follow links or wait for pipes an agent put there',
  async () => {
    write(root, '.claude/commands/ship.md', 'Ship it\n');
    const worktree = await startTask();
    const copy = path.join(worktree, '.claude/commands/ship.md');
    fs.rmSync(copy);
    fs.symlinkSync(path.join(root, '.claude/commands/ship.md'), copy);
    expect(await work(worktree)).toEqual(['.claude/commands/ship.md']);

    fs.rmSync(copy);
    execFileSync('mkfifo', [copy]);
    // Git lists no pipes, so there is nothing to judge, or to hang on.
    expect(await work(worktree)).toEqual([]);
  },
);
