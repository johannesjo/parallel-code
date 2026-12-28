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
import { describeNestedWork } from '../shared/uncommitted-work.js';
import { getWorktreeStatus, mergeTask } from './git.js';
import type { LandedMerge, MergeRequest } from './git-merge.js';
import { findNestedWork } from './nested-work.js';
import { withRepoLock } from './repo-lock.js';
import { deleteTask } from './tasks.js';
import type { MayGo } from './unmerged-work.js';

// Each case runs git dozens of times, on machines that may be busy.
vi.setConfig({ testTimeout: 60_000 });

const BRANCH = 'task/x';
let root: string;
let worktree: string;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
}
const write = (cwd: string, name: string, text: string) =>
  fs.writeFileSync(path.join(cwd, name), text);
const branches = () => git(root, 'branch', '--format=%(refname:short)').split('\n');
const BRANCH_HAS_MORE = 'The branch has commits that are not in the merge.';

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
async function finish(opts: MayGo & { squash?: boolean; teardownScript?: string } = {}) {
  const { squash = false, teardownScript, ...mayGo } = opts;
  const merge = await mergeTask(
    root,
    BRANCH,
    squash,
    squash ? 'Squashed' : null,
    true,
    'main',
    worktree,
    undefined,
    undefined,
    mayGo,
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
    teardownScript,
    ...mayGo,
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
  expect(kept).toEqual([
    'The worktree has 2 uncommitted changed files (app.js, my notes.md), 1 of them new.',
  ]);
  expect(stopAgents).not.toHaveBeenCalled();
  expect(git(worktree, 'status', '--porcelain')).toBe('M app.js\n?? "my notes.md"');
  expect(branches()).toEqual(['main', BRANCH]);
});

it('removes the changes the user was told about, but not one that came since', async () => {
  write(worktree, 'app.js', 'let a = 3;\n');
  write(worktree, 'my notes.md', 'half written\n');
  const shown = { files: ['app.js', 'my notes.md', 'gone by now.md'], repositories: [] };
  const late = path.join(worktree, 'late.md');
  stopAgents.mockImplementationOnce(async () => write(worktree, 'late.md', 'late\n'));
  expect((await finish({ shown })).kept).toEqual([
    'The worktree has 3 uncommitted changed files (app.js, late.md, my notes.md), 2 of them new.',
  ]);
  expect(fs.existsSync(late)).toBe(true);

  fs.rmSync(late);
  expect(await finish({ shown })).toEqual({});
  expect(fs.existsSync(worktree)).toBe(false);
  expect(branches()).toEqual(['main']);
});

// Rebasing the task sets its uncommitted changes aside, and may be unable to put them back.
it('keeps a task whose uncommitted changes the merge had to leave in a stash', async () => {
  const lines = (fifth: string) => `1\n2\n3\n4\n${fifth}\n6\n7\n8\n9\n`;
  write(root, 'old.txt', lines('5'));
  git(root, 'add', 'old.txt');
  git(root, 'commit', '-qm', 'A file');
  git(worktree, 'rebase', '-q', 'main');
  git(worktree, 'mv', 'old.txt', 'new.txt');
  git(worktree, 'commit', '-qm', 'Rename it');
  write(root, 'old.txt', lines('five on main'));
  git(root, 'commit', '-qam', 'Fix it');
  write(worktree, 'new.txt', lines('five by the agent'));
  const { kept } = await finish();
  expect(kept?.join(' ')).toContain('stash');
  expect(git(root, 'show', 'stash@{0}:new.txt')).toContain('five by the agent');
  expect(fs.existsSync(worktree)).toBe(true);
  expect(branches()).toEqual(['main', BRANCH]);
});

it('does not merge a commit made after the one that was approved, while it waited', async () => {
  const approved = { head: git(worktree, 'rev-parse', 'HEAD') };
  const main = git(root, 'rev-parse', 'main');
  const mergeApproved = () =>
    mergeTask(
      root,
      BRANCH,
      false,
      null,
      true,
      'main',
      worktree,
      undefined,
      false,
      {},
      { approved },
    );
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  const holding = withRepoLock(root, () => released);
  const merging = mergeApproved().catch((err: unknown) => String(err));
  write(worktree, 'late.txt', 'late\n');
  git(worktree, 'add', 'late.txt');
  git(worktree, 'commit', '-qm', 'Late work');
  release();
  await holding;
  expect(await merging).toContain('has new commits since it was approved; nothing was merged.');
  expect(git(root, 'rev-parse', 'main')).toBe(main);

  git(worktree, 'reset', '-q', '--hard', approved.head);
  expect((await mergeApproved()).merged_head).toBe(approved.head);
});

it('asks whether it is still wanted once the merges before it have landed', async () => {
  const merge = (request: MergeRequest) =>
    mergeTask(root, BRANCH, true, 'Once', false, 'main', worktree, undefined, false, {}, request);
  let landed: LandedMerge | undefined;
  const first = merge({
    onLanded: async (it) => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      landed = it;
    },
  });
  const second = merge({
    confirm: async () => {
      if (landed) throw new Error('Merged already.');
    },
  });
  await expect(second).rejects.toThrow('Merged already.');
  const head = git(worktree, 'rev-parse', 'HEAD');
  expect(landed).toEqual({ head, into: 'main' });
  expect((await first).merged_head).toBe(head);
  expect(
    git(root, 'log', '--format=%s', 'main')
      .split('\n')
      .filter((it) => it === 'Once'),
  ).toEqual(['Once']);
});

/** A repository in the worktree with a commit of its own. */
function makeRepository(folder: string): string {
  const repo = path.join(worktree, folder);
  git(root, 'init', '-q', '-b', 'main', repo);
  write(repo, 'one.js', 'one\n');
  git(repo, 'add', '-A');
  git(repo, '-c', 'user.email=t@t.test', '-c', 'user.name=T', 'commit', '-qm', 'One');
  return repo;
}

// Git lists some of them in one way and not in another, so that a dialog could miss them.
it.each<[string, () => void]>([
  [
    'a new file that was staged and then deleted',
    () => {
      write(worktree, 'gone.js', 'gone\n');
      git(worktree, 'add', 'gone.js');
      fs.rmSync(path.join(worktree, 'gone.js'));
    },
  ],
  [
    'a staged change that was taken back in the file',
    () => {
      write(worktree, 'app.js', 'let a = 3;\n');
      git(worktree, 'add', 'app.js');
      write(worktree, 'app.js', 'let a = 2;\n');
    },
  ],
  [
    'moved files, one of them staged',
    () => {
      git(worktree, 'mv', 'app.js', 'moved.js');
      fs.renameSync(path.join(worktree, '.gitignore'), path.join(worktree, 'ignored'));
    },
  ],
  [
    'files next to an empty .git folder',
    () => {
      fs.mkdirSync(path.join(worktree, 'lib', '.git'), { recursive: true });
      write(worktree, 'lib/one.js', 'one\n');
    },
  ],
  [
    'a staged link to a repository',
    () => {
      fs.symlinkSync(makeRepository('lib'), path.join(worktree, 'linked'), 'junction');
      git(worktree, 'add', 'linked');
    },
  ],
  [
    'a new file in a repository that the task has committed',
    () => {
      const repo = makeRepository('lib');
      git(worktree, 'add', 'lib');
      git(worktree, 'commit', '-qm', 'Take the repository along');
      write(repo, 'two.js', 'two\n');
    },
  ],
])('removes %s once the user was told', async (_what, prepare) => {
  prepare();
  const squash = true;
  expect((await finish({ squash })).kept).toBeDefined();
  // What the dialog names, and hands over.
  const { uncommitted_files: files = [] } = await getWorktreeStatus(worktree, 'main', true);
  const repositories = describeNestedWork(await findNestedWork(worktree));
  const shown = { files: files.map((file) => file.path), repositories };
  expect(await finish({ squash, shown })).toEqual({});
  expect(fs.existsSync(worktree)).toBe(false);
});

it('removes a repository inside the worktree only with the work the user was told of', async () => {
  fs.appendFileSync(path.join(root, '.git', 'info', 'exclude'), 'tool/\n');
  const tool = path.join(worktree, 'tool');
  git(root, 'init', '-q', '-b', 'main', tool);
  const commit = (message: string) =>
    git(
      tool,
      ...['-c', 'user.name=t', '-c', 'user.email=t@t.local', '-c', 'commit.gpgsign=false'],
      ...['commit', '-q', '--allow-empty', '-m', message],
    );
  commit('One');
  const told = 'The repository tool in this worktree has 1 commit that is on no remote.';
  expect(await finish()).toEqual({ kept: [told] });

  const shown = { files: [], repositories: [told] };
  stopAgents.mockImplementationOnce(async () => void commit('Two'));
  expect(await finish({ shown })).toEqual({
    kept: ['The repository tool in this worktree has 2 commits that are on no remote.'],
  });
  git(tool, 'update-ref', 'HEAD', 'HEAD~1');
  expect(await finish({ shown })).toEqual({});
  expect(fs.existsSync(worktree)).toBe(false);
});

it('lets a build change a dependency it cloned, where that may go', async () => {
  fs.appendFileSync(path.join(root, '.git', 'info', 'exclude'), 'dependency/\n');
  const dependency = path.join(worktree, 'dependency');
  git(root, 'clone', '-q', root, dependency);
  write(dependency, 'app.js', 'patched\n');
  expect((await finish()).kept).toEqual([
    'The repository dependency in this worktree has 1 uncommitted changed file (app.js).',
  ]);
  expect(await finish({ nestedChanges: true })).toEqual({});
  expect(fs.existsSync(worktree)).toBe(false);
});

it('keeps untracked files a repository hides from git status', async () => {
  git(root, 'config', 'status.showUntrackedFiles', 'no');
  write(worktree, 'new.js', 'let b;\n');
  expect((await finish()).kept).toEqual([expect.stringContaining('(new.js)')]);
  expect(fs.existsSync(path.join(worktree, 'new.js'))).toBe(true);
});

it.each([{ squash: false }, { squash: true }])(
  'keeps a commit made once the merge had landed: %j',
  async ({ squash }) => {
    commitAfterMerge();
    const { kept } = await finish({ squash });
    expect(kept).toEqual([BRANCH_HAS_MORE]);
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
  ['an edit', () => write(worktree, 'app.js', 'let a = 4;\n'), 'uncommitted changed file (app.js)'],
  [
    'a commit',
    () => {
      write(worktree, 'late.txt', 'late\n');
      git(worktree, 'add', '.');
      git(worktree, 'commit', '-qm', 'Late work');
    },
    BRANCH_HAS_MORE,
  ],
  [
    'a commit on no branch',
    () => {
      git(worktree, 'checkout', '-q', '--detach');
      write(worktree, 'late.txt', 'late\n');
      git(worktree, 'add', '.');
      git(worktree, 'commit', '-qm', 'Late work');
    },
    "not on the task's branch and has commits",
  ],
  // Unknown is not clean.
  [
    'an index Git cannot read',
    () => fs.writeFileSync(git(worktree, 'rev-parse', '--git-path', 'index'), 'broken'),
    'Could not check the worktree',
  ],
  [
    'a folder that is no worktree any more',
    () => fs.rmSync(path.join(worktree, '.git')),
    'Could not check the worktree',
  ],
])('keeps the task for %s an agent left while it was being stopped', async (_, act, reason) => {
  stopAgents.mockImplementation(async () => act());
  const teardown = path.join(root, 'torn-down');
  const { kept } = await finish({ teardownScript: `touch "${teardown}"` });
  expect(kept).toEqual([expect.stringContaining(reason)]);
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
  expect(await finish({ squash: true })).toEqual({ kept: [expect.stringContaining('(late.txt)')] });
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
    expect(result.kept).toEqual([BRANCH_HAS_MORE]);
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
  const status = await getWorktreeStatus(worktree, 'main', true);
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
  // The dialogs tell by these that nobody could look.
  const unreadable = { current_branch: null, base_branch: null };
  expect(await getWorktreeStatus(worktree, 'main', true)).toMatchObject(unreadable);
});
