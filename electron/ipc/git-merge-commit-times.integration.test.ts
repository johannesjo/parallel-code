// Integration test against real git for "Keep original commit times when
// merging". On: a commit that a merge or an update from the base re-creates
// gets its author date as committer date, and a commit the app adds gets the
// newest author date among the task's own commits. Off: they get the time the
// app ran git.
import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commitTimesUnsupported, setKeepCommitTimes } from './commit-times.js';
import { getChangedFilesFromBranch, mergeBaseIntoTask, mergeTask, rebaseTask } from './git.js';
import {
  loadSandboxedWorktrees,
  markSandboxedCheckout,
  markSandboxedWorktree,
} from './sandboxed-worktrees.js';

// When the task's commits were written. The second is the newest: the third
// only looks later until the time zones count.
const FIRST = '2026-03-02T09:15:00+01:00';
const NEWEST = '2026-03-04T23:30:00-05:00';
const LAST = '2026-03-05T03:00:00+01:00';
// When they were last applied, as by an earlier rebase.
const APPLIED = '2026-03-06T12:00:00+01:00';
// The base's commits: before the task's, and after all of them.
const STARTED = '2026-03-01T08:00:00+01:00';
const MOVED = '2026-03-09T08:00:00+01:00';
// When the agent merged the base into the task itself, after its other commits.
const MERGED = '2026-03-10T10:00:00+01:00';

/** The task's commits once a rebase re-created them: `subject author-date committer-date`. */
const KEPT = [
  `first.txt ${FIRST} ${FIRST}`,
  `second.txt ${NEWEST} ${NEWEST}`,
  `third.txt ${LAST} ${LAST}`,
];

const directories: string[] = [];

function tempDir(): string {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'merge-times-')));
  directories.push(directory);
  return directory;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

/** Commits a file as the task's agent, so that the committer is someone else. */
function commit(
  cwd: string,
  file: string,
  { written, applied = written, text = file }: { written: string; applied?: string; text?: string },
): void {
  writeFileSync(join(cwd, file), `${text}\n`);
  git(cwd, 'add', file);
  const author = ['--author=Agent <agent@example.test>', `--date=${written}`];
  execFileSync('git', ['commit', '-q', ...author, '-m', `${file}\n\nWhy it is needed.`], {
    cwd,
    env: { ...process.env, GIT_COMMITTER_DATE: applied },
  });
}

/** Merges `ref` as the task's agent would. */
function mergeAsAgent(cwd: string, ref: string, made: string): void {
  execFileSync('git', ['merge', '-q', '--no-edit', ref], {
    cwd,
    env: { ...process.env, GIT_AUTHOR_DATE: made, GIT_COMMITTER_DATE: made },
  });
}

/** A repo with a task branch in a worktree, as yet without commits. */
function fixture(): { root: string; child: string } {
  const root = tempDir();
  git(root, 'init', '-b', 'main');
  git(root, 'config', 'user.email', 'test@example.test');
  git(root, 'config', 'user.name', 'Test');
  git(root, 'config', 'commit.gpgsign', 'false');
  appendFileSync(join(root, '.git/info/exclude'), '/.worktrees/\n');
  commit(root, 'base.txt', { written: STARTED });
  const child = join(root, '.worktrees/child');
  git(root, 'worktree', 'add', '-b', 'child', child);
  return { root, child };
}

function commitTaskWork(child: string): void {
  commit(child, 'first.txt', { written: FIRST, applied: APPLIED });
  commit(child, 'second.txt', { written: NEWEST, applied: APPLIED });
  commit(child, 'third.txt', { written: LAST, applied: APPLIED });
}

/** Adds a commit to the base and returns its id. */
function moveBase(root: string, file = 'moved.txt'): string {
  commit(root, file, { written: MOVED });
  return git(root, 'rev-parse', 'main');
}

/** `subject author-date committer-date` of each commit in `range`, oldest first. */
function times(cwd: string, range: string): string[] {
  return git(cwd, 'log', '--reverse', '--format=%s %aI %cI', range).split('\n');
}

/** The author and committer date of the commit `ref` names. */
function dates(cwd: string, ref: string): string[] {
  return git(cwd, 'log', '-1', '--format=%aI %cI', ref).split(' ');
}

/** What must survive a rebase besides the times: people, messages and changes. */
function contents(cwd: string, range: string): string {
  return git(cwd, 'log', '--reverse', '-p', '--format=%an <%ae> %cn <%ce> %B', range);
}

function parentCount(cwd: string, ref: string): number {
  return git(cwd, 'log', '-1', '--format=%P', ref).split(' ').length;
}

beforeEach(() => {
  loadSandboxedWorktrees(join(tempDir(), 'sandboxed-worktrees.json'), null);
});

afterEach(() => {
  setKeepCommitTimes(false);
  vi.unstubAllEnvs();
  loadSandboxedWorktrees(join(tempDir(), 'sandboxed-worktrees.json'), null);
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

// A Docker task's folders have their own way to merge and rebase.
const FOLDERS = process.platform === 'win32' ? ['normal'] : ['normal', 'sandboxed'];

describe.each(FOLDERS)('keeping commit times in %s folders', (folders) => {
  function task(): { root: string; child: string } {
    const { root, child } = fixture();
    commitTaskWork(child);
    if (folders === 'sandboxed') {
      markSandboxedCheckout(root);
      markSandboxedWorktree(child);
    }
    return { root, child };
  }

  beforeEach(() => setKeepCommitTimes(true));

  it('keeps the time of every commit it replays onto a base that moved on', async () => {
    const { root, child } = task();
    const moved = moveBase(root);
    const before = contents(root, 'main..child');

    await mergeTask(root, 'child', false, null, false, 'main', child);

    expect(times(root, `${moved}..main`)).toEqual(KEPT);
    expect(contents(root, `${moved}..main`)).toBe(before);
    expect(git(child, 'rev-parse', 'HEAD')).toBe(git(root, 'rev-parse', 'main'));
    expect(git(root, 'status', '--porcelain')).toBe('');
  });

  it('creates no new commits for a task that is up to date with its base', async () => {
    const { root, child } = task();
    const head = git(child, 'rev-parse', 'HEAD');

    await rebaseTask(child, 'main');
    expect(git(child, 'rev-parse', 'HEAD')).toBe(head);

    await mergeTask(root, 'child', false, null, false, 'main', child);
    expect(git(root, 'rev-parse', 'main')).toBe(head);
  });

  it('leaves the base commits alone when the task has none of its own', async () => {
    const { root, child } = fixture();
    if (folders === 'sandboxed') markSandboxedWorktree(child);
    const moved = moveBase(root);

    await rebaseTask(child, 'main');

    expect(git(child, 'rev-parse', 'HEAD')).toBe(moved);
  });

  it("dates a squash commit by the task's newest commit", async () => {
    const { root, child } = task();
    const moved = moveBase(root);

    await mergeTask(root, 'child', true, 'Land it', false, 'main', child);

    expect(times(root, `${moved}..main`)).toEqual([`Land it ${NEWEST} ${NEWEST}`]);
  });

  // A task that holds a merge commit is not rebased. The merge the task made
  // itself can be its newest commit.
  it.each([
    [LAST, NEWEST],
    [MERGED, MERGED],
  ])("dates a merge commit by the task's newest commit (its own merge: %s)", async (made, date) => {
    const { root, child } = task();
    moveBase(root);
    mergeAsAgent(child, 'main', made);
    const head = git(child, 'rev-parse', 'HEAD');
    moveBase(root, 'again.txt');

    await mergeTask(root, 'child', false, null, false, 'main', child);

    expect(parentCount(root, 'main')).toBe(2);
    expect(dates(root, 'main')).toEqual([date, date]);
    expect(git(root, 'rev-parse', 'main^2')).toBe(head);
  });

  it('dates the merge commit it makes when only replaying the commits conflicts', async () => {
    const { root, child } = task();
    commit(child, 'base.txt', { written: FIRST, text: 'tried out' });
    commit(child, 'base.txt', { written: FIRST });
    const head = git(child, 'rev-parse', 'HEAD');
    commit(root, 'base.txt', { written: MOVED, text: 'moved on' });

    await mergeTask(root, 'child', false, null, false, 'main', child);

    expect(git(root, 'rev-parse', 'main^2')).toBe(head);
    expect(dates(root, 'main')).toEqual([NEWEST, NEWEST]);
    expect(git(child, 'rev-parse', 'HEAD')).toBe(head);
  });

  it('still has the original times after an update by rebase', async () => {
    const { root, child } = task();
    moveBase(root);

    await rebaseTask(child, 'main');
    expect(times(child, 'main..HEAD')).toEqual(KEPT);

    const again = moveBase(root, 'again.txt');
    await mergeTask(root, 'child', false, null, false, 'main', child);
    expect(times(root, `${again}..main`)).toEqual(KEPT);
  });

  it.each([true, false])(
    'still has the original times after an update by merge (squash: %s)',
    async (squash) => {
      const { root, child } = task();
      moveBase(root);

      await mergeBaseIntoTask(child, 'main');
      expect(parentCount(child, 'HEAD')).toBe(2);
      expect(dates(child, 'HEAD')).toEqual([NEWEST, NEWEST]);

      moveBase(root, 'again.txt');
      await mergeTask(root, 'child', squash, null, false, 'main', child);
      expect(parentCount(root, 'main')).toBe(squash ? 1 : 2);
      expect(dates(root, 'main')).toEqual([NEWEST, NEWEST]);
    },
  );

  it('leaves uncommitted changes in the task folder alone', async () => {
    const { root, child } = task();
    moveBase(root);
    writeFileSync(join(child, 'first.txt'), 'still editing\n');
    writeFileSync(join(child, 'new.txt'), 'untracked\n');

    // A sandboxed task with changes is not rebased, so it lands with a merge commit.
    if (folders === 'normal') await rebaseTask(child, 'main');
    const moved = moveBase(root, 'again.txt');
    await mergeTask(root, 'child', false, null, false, 'main', child);

    expect(readFileSync(join(child, 'first.txt'), 'utf8')).toBe('still editing\n');
    expect(readFileSync(join(child, 'new.txt'), 'utf8')).toBe('untracked\n');
    expect(git(child, 'status', '--porcelain').split('\n')).toEqual(['M first.txt', '?? new.txt']);
    expect(git(child, 'stash', 'list')).toBe('');
    if (folders === 'normal') expect(times(root, `${moved}..main`)).toEqual(KEPT);
    else expect(dates(root, 'main')).toEqual([NEWEST, NEWEST]);
  });
});

// Git accepts the option there, but without `--merge` it ignores it.
it('keeps the times when git is set to rebase by applying patches', async () => {
  setKeepCommitTimes(true);
  const { root, child } = fixture();
  commitTaskWork(child);
  const moved = moveBase(root);
  git(root, 'config', 'rebase.backend', 'apply');

  await mergeTask(root, 'child', false, null, false, 'main', child);

  expect(times(root, `${moved}..main`)).toEqual(KEPT);
});

it("does not count the base's commits after the agent just rebased the task itself", async () => {
  setKeepCommitTimes(true);
  const { root, child } = fixture();
  commitTaskWork(child);
  // The app remembers for a while which commit the task starts from.
  await getChangedFilesFromBranch(root, 'child', 'main');
  const moved = moveBase(root);
  git(child, 'rebase', 'main');

  await mergeTask(root, 'child', true, 'Land it', false, 'main', child);

  expect(times(root, `${moved}..main`)).toEqual([`Land it ${NEWEST} ${NEWEST}`]);
});

it("does not count commits of origin's fresher base as the task's own", async () => {
  setKeepCommitTimes(true);
  const { root, child } = fixture();
  const local = git(root, 'rev-parse', 'main');
  // The task starts from origin/main, which is one commit ahead of the local main.
  const fetched = moveBase(root);
  git(root, 'reset', '--hard', local);
  git(root, 'update-ref', 'refs/remotes/origin/main', fetched);
  git(child, 'reset', '--hard', fetched);
  commitTaskWork(child);

  await mergeTask(root, 'child', true, 'Land it', false, 'main', child);

  expect(times(root, `${fetched}..main`)).toEqual([`Land it ${NEWEST} ${NEWEST}`]);
});

it('stamps commits with the time of the merge while the setting is off', async () => {
  const { root, child } = fixture();
  commitTaskWork(child);
  const moved = moveBase(root);
  const started = Math.floor(Date.now() / 1000) * 1000;

  await mergeTask(root, 'child', false, null, false, 'main', child);

  const written = git(root, 'log', '--reverse', '--format=%aI', `${moved}..main`).split('\n');
  expect(written).toEqual([FIRST, NEWEST, LAST]);
  for (const applied of git(root, 'log', '--format=%cI', `${moved}..main`).split('\n'))
    expect(Date.parse(applied)).toBeGreaterThanOrEqual(started);
});

describe.skipIf(process.platform === 'win32')('with an older git', () => {
  /** Has `git version` report `version`; every other command still runs the real git. */
  function installGit(version: string): void {
    const bin = tempDir();
    const script = [
      '#!/bin/sh',
      `if [ "$1" = version ]; then echo 'git version ${version}'; exit; fi`,
      `PATH='${process.env.PATH}'`,
      'exec git "$@"',
    ];
    writeFileSync(join(bin, 'git'), `${script.join('\n')}\n`, { mode: 0o755 });
    vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
  }

  it.each(['2.29.2', '2.30.0', '2.39.5 (Apple Git-154)', '2.53.0.windows.1', '3.0.0'])(
    'can keep commit times with git %s',
    async (version) => {
      installGit(version);
      expect(await commitTimesUnsupported()).toBeNull();
    },
  );

  // 2.29.0 and 2.29.1 have the option, but lose the committer's email.
  it.each(['1.9.5', '2.17.1', '2.28.0', '2.29.1'])('names git %s as too old', async (version) => {
    installGit(version);
    expect(await commitTimesUnsupported()).toBe(`Needs Git 2.29.2 or later; this is ${version}`);
  });

  it.each([true, false])('merges as without the setting (squash: %s)', async (squash) => {
    const { root, child } = fixture();
    commitTaskWork(child);
    const moved = moveBase(root);
    installGit('2.28.0');
    setKeepCommitTimes(true);
    const started = Math.floor(Date.now() / 1000) * 1000;

    await mergeTask(root, 'child', squash, 'Land it', false, 'main', child);

    const applied = git(root, 'log', '--format=%cI', `${moved}..main`).split('\n');
    expect(applied).toHaveLength(squash ? 1 : 3);
    for (const time of applied) expect(Date.parse(time)).toBeGreaterThanOrEqual(started);
  });
});
