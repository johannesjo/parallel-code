// Integration test against real git: Finish merges a task, then deletes its worktree and branch as
// two requests. Whatever the merge does not have must survive that, whoever wrote it and whenever.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const { stopAgents } = vi.hoisted(() => ({ stopAgents: vi.fn(async (_ids: string[]) => {}) }));
vi.mock('./pty.js', async (original) => ({
  ...(await original<typeof import('./pty.js')>()),
  stopAgents,
}));

import { injectSubTaskPreamble } from '../mcp/preamble.js';
import { getWorktreeStatus, mergeTask } from './git.js';
import { deleteTask } from './tasks.js';

const BRANCH = 'task/x';
let root: string;
let worktree: string;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
}
const write = (cwd: string, name: string, text: string) =>
  fs.writeFileSync(path.join(cwd, name), text);
const branches = () => git(root, 'branch', '--format=%(refname:short)').split('\n');

beforeEach(() => {
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'finish-cleanup-it-')));
  worktree = path.join(root, '.worktrees', 'task', 'x');
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 'test@test.local');
  git(root, 'config', 'user.name', 'Test');
  git(root, 'config', 'commit.gpgsign', 'false');
  write(root, 'app.js', 'let a = 1;\n');
  write(root, '.gitignore', '.worktrees/\n*.log\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'Initial');
  git(root, 'worktree', 'add', '-q', '-b', BRANCH, worktree);
  write(worktree, 'app.js', 'let a = 2;\n');
  git(worktree, 'commit', '-qam', 'Task work');
});

afterEach(() => {
  stopAgents.mockReset();
  fs.rmSync(root, { recursive: true, force: true });
});

/** Finish with "Delete branch and worktree after merge", as the desktop runs it. */
async function finish(opts: { squash?: boolean; teardownScript?: string } = {}) {
  const merge = await mergeTask(
    root,
    BRANCH,
    opts.squash ?? false,
    opts.squash ? 'Squashed' : null,
    true,
    'main',
    worktree,
  );
  // The merge itself lands in every case.
  expect(git(root, 'show', 'main:app.js')).toBe('let a = 2;');
  if (merge.kept) return { kept: merge.kept };
  return deleteTask({
    agentIds: ['agent'],
    branchName: BRANCH,
    deleteBranch: true,
    projectRoot: root,
    worktreePath: worktree,
    mergedHead: merge.merged_head,
    teardownScript: opts.teardownScript,
  });
}

/** Commits in the worktree the moment the merge has landed, as a running agent may. */
function commitAfterMerge(): void {
  const hook = [
    '#!/bin/sh',
    'unset GIT_DIR GIT_INDEX_FILE GIT_WORK_TREE',
    `cd "${worktree.replace(/\\/g, '/')}" && echo late > late.txt && git add late.txt && git commit -qm "Late work"`,
    '',
  ];
  fs.writeFileSync(path.join(root, '.git', 'hooks', 'post-merge'), hook.join('\n'), {
    mode: 0o755,
  });
}

it('removes the worktree and branch of a task the merge has all of', async () => {
  // Ignored files are not work.
  write(worktree, 'build.log', 'done\n');
  expect(await finish()).toEqual({});
  expect(stopAgents).toHaveBeenCalledWith(['agent']);
  expect(fs.existsSync(worktree)).toBe(false);
  expect(branches()).toEqual(['main']);
});

it('keeps uncommitted changes, without stopping the agents', async () => {
  write(worktree, 'app.js', 'let a = 3;\n');
  write(worktree, 'my notes.md', 'half written\n');
  const { kept } = await finish();
  expect(kept).toBe(
    'The task stays open: its worktree has uncommitted changes that are not in the merge ' +
      '(app.js, my notes.md). Commit them and finish it again, or close it to discard them.',
  );
  expect(stopAgents).not.toHaveBeenCalled();
  expect(git(worktree, 'status', '--porcelain')).toBe('M app.js\n?? "my notes.md"');
  expect(branches()).toEqual(['main', BRANCH]);
});

it('keeps untracked files a repository hides from git status', async () => {
  git(root, 'config', 'status.showUntrackedFiles', 'no');
  write(worktree, 'new.js', 'let b;\n');
  expect((await finish()).kept).toContain('(new.js)');
  expect(fs.existsSync(path.join(worktree, 'new.js'))).toBe(true);
});

it.each([{ squash: false }, { squash: true }])(
  'keeps a commit made once the merge had landed: %j',
  async ({ squash }) => {
    commitAfterMerge();
    const { kept } = await finish({ squash });
    expect(kept).toBe(
      'The task stays open: its branch has commits that are not in the merge. ' +
        'Finish it again to merge them, or close it to discard them.',
    );
    expect(stopAgents).not.toHaveBeenCalled();
    expect(git(root, 'log', '-1', '--format=%s', BRANCH)).toBe('Late work');
    expect(fs.existsSync(path.join(worktree, 'late.txt'))).toBe(true);

    // Finishing again brings the rest in and then closes the task.
    fs.rmSync(path.join(root, '.git', 'hooks', 'post-merge'));
    expect(await finish({ squash })).toEqual({});
    expect(git(root, 'show', 'main:late.txt')).toBe('late');
    expect(branches()).toEqual(['main']);
  },
);

it.each([
  ['an edit', () => write(worktree, 'app.js', 'let a = 4;\n'), 'uncommitted changes'],
  [
    'a commit',
    () => {
      write(worktree, 'late.txt', 'late\n');
      git(worktree, 'add', '.');
      git(worktree, 'commit', '-qm', 'Late work');
    },
    'its branch has commits',
  ],
  [
    'a commit on no branch',
    () => {
      git(worktree, 'checkout', '-q', '--detach');
      write(worktree, 'late.txt', 'late\n');
      git(worktree, 'add', '.');
      git(worktree, 'commit', '-qm', 'Late work');
    },
    'its branch has commits',
  ],
  // Unknown is not clean.
  [
    'an index Git cannot read',
    () => fs.writeFileSync(git(worktree, 'rev-parse', '--git-path', 'index'), 'broken'),
    'could not be checked',
  ],
  [
    'a folder that is no worktree any more',
    () => fs.rmSync(path.join(worktree, '.git')),
    'could not be checked',
  ],
])('keeps the task for %s an agent left while it was being stopped', async (_, act, reason) => {
  stopAgents.mockImplementation(async () => act());
  const teardown = path.join(root, 'torn-down');
  const { kept } = await finish({ teardownScript: `touch "${teardown}"` });
  expect(kept).toMatch(/^The task stays open: /);
  expect(kept).toContain(reason);
  expect(fs.existsSync(path.join(worktree, 'app.js'))).toBe(true);
  expect(branches()).toContain(BRANCH);
  // The project's teardown would take away what the task still needs.
  expect(fs.existsSync(teardown)).toBe(false);
});

it('does not take a tag for the base when the commit of a squash fails', async () => {
  write(worktree, 'more.js', 'let b;\n');
  git(worktree, 'add', '-A');
  git(worktree, 'commit', '-qm', 'More work');
  // Git means the tag by that name, which has all of the task.
  git(root, 'update-ref', 'refs/tags/main', BRANCH);
  git(root, 'config', 'commit.gpgSign', 'true');
  git(root, 'config', 'gpg.format', 'openpgp');
  git(root, 'config', 'gpg.program', path.join(root, 'no-such-program'));
  await expect(finish({ squash: true })).rejects.toThrow('Commit failed');
  expect(fs.existsSync(path.join(worktree, 'more.js'))).toBe(true);
});

it('is done with a squashed task once what kept it is gone', async () => {
  write(worktree, 'more.js', 'let b;\n');
  git(worktree, 'add', '-A');
  git(worktree, 'commit', '-qm', 'More work');
  write(worktree, 'late.txt', 'late\n');
  expect(await finish({ squash: true })).toEqual({ kept: expect.stringContaining('(late.txt)') });
  const merged = git(root, 'rev-parse', 'main');
  fs.rmSync(path.join(worktree, 'late.txt'));
  // The base has all of it by now, so there is nothing for Git to commit.
  expect(await finish({ squash: true })).toEqual({});
  expect(git(root, 'rev-parse', 'main')).toBe(merged);
  expect(git(root, 'status', '--porcelain')).toBe('');
  expect(fs.existsSync(path.join(root, '.git', 'SQUASH_MSG'))).toBe(false);
  expect(fs.existsSync(worktree)).toBe(false);
});

it.skipIf(process.platform === 'win32')(
  'removes what only the teardown script left, but not what was committed during it',
  async () => {
    expect(await finish({ teardownScript: 'echo stopped > services.txt' })).toEqual({});
    expect(fs.existsSync(worktree)).toBe(false);

    git(root, 'worktree', 'add', '-q', '-b', BRANCH, worktree);
    const commit = 'echo late > late.txt && git add late.txt && git commit -qm "Late work"';
    const result = await finish({ teardownScript: `${commit}\nexit 3` });
    expect(result.kept).toContain('its branch has commits');
    expect(result).toMatchObject({ teardownWarning: expect.stringContaining('code 3') });
    expect(git(root, 'log', '-1', '--format=%s', BRANCH)).toBe('Late work');
  },
);

it("does not take the app's own sub-task instructions for work", async () => {
  await injectSubTaskPreamble({
    worktreePath: worktree,
    agentCommand: 'codex',
    queue: new Map(),
  });
  expect(git(worktree, 'status', '--porcelain')).toContain('AGENTS.md');
  const status = await getWorktreeStatus(worktree, 'main', BRANCH);
  expect(status).toMatchObject({ has_uncommitted_changes: false, current_branch: BRANCH });
  expect(await finish()).toEqual({});
  expect(fs.existsSync(worktree)).toBe(false);
});

it('removes the branch of a task whose folder is already gone', async () => {
  fs.rmSync(worktree, { recursive: true, force: true });
  expect(await finish()).toEqual({});
  expect(branches()).toEqual(['main']);
});

it('reports a worktree that could not be removed as part of the landed merge', async () => {
  // A held ref lock makes deleting the merged branch fail.
  fs.mkdirSync(path.join(root, '.git', 'refs', 'heads', 'task'), { recursive: true });
  const lock = path.join(root, '.git', 'refs', 'heads', 'task', 'x.lock');
  stopAgents.mockImplementation(async () => fs.writeFileSync(lock, ''));
  const result = await finish();
  expect(result.kept).toBeUndefined();
  expect(result).toMatchObject({
    removalWarning: expect.stringMatching(
      /^The task's worktree .+ and branch task\/x could not be removed: /,
    ),
  });
});

it.each([
  ['no longer has its .git file', () => fs.rmSync(path.join(worktree, '.git'))],
  ['is gone', () => fs.rmSync(worktree, { recursive: true, force: true })],
  [
    'has an index Git cannot read',
    () => fs.writeFileSync(git(worktree, 'rev-parse', '--git-path', 'index'), 'broken'),
  ],
])('says so before a close when the worktree %s', async (_, damage) => {
  damage();
  expect(await getWorktreeStatus(worktree, 'main', BRANCH)).toMatchObject({ unreadable: true });
});
