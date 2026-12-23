// Integration test against real git: people and agents go on working while a
// merge waits for a hook or a filter. Whatever becomes of the merge, it must not
// take what they did in the meantime, nor lose what it had set aside.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { MERGE_CANCELLED, UPDATE_CANCELLED } from '../shared/git-cancelled.js';
import { mergeBaseIntoTask, mergeTask, rebaseTask } from './git.js';
import {
  BRANCH,
  cancelWhileHanging,
  createRepo,
  git,
  hangingFilter,
  hangingHook,
  hookRuns,
  noteAsWritten,
  read,
  releaseHook,
  removeHook,
  type Shape,
  snapshot,
  tempFolder,
  type TestRepo,
  write,
} from './merge-test-helpers.js';

// Most of these wait for git to start a hook, on machines that may be busy.
vi.setConfig({ testTimeout: 60_000 });

let base: string;
beforeAll(() => {
  base = tempFolder('merge-meanwhile-it-');
});
afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

const mergeInto = ({ root, worktree }: TestRepo, squash: boolean) =>
  mergeTask(root, BRANCH, squash, null, false, 'main', worktree, undefined, true);
const merge = (repo: TestRepo) => mergeInto(repo, false);
const squash = (repo: TestRepo) => mergeInto(repo, true);
const rebaseOnBase = (repo: TestRepo) => rebaseTask(repo.worktree, 'main');
const mergeBase = (repo: TestRepo) => mergeBaseIntoTask(repo.worktree, 'main');

const EDIT = 'edited meanwhile\n';

/** Where a message says that edits to `file` in `dir` were saved. */
function savedIn(message: string, file: string, dir: string): string | undefined {
  const said = `Edits made meanwhile to ${file} in ${dir} are saved in the stash “`;
  return message.split(said)[1]?.split('”.')[0];
}

// Hooks here are shell scripts, and Windows ends git without asking.
describe.skipIf(process.platform === 'win32').concurrent('someone edits files meanwhile', () => {
  it.each<
    [string, (repo: TestRepo) => Promise<unknown>, Shape, string, 'root' | 'worktree', string]
  >([
    ['merging', merge, 'merge commit', 'pre-merge-commit', 'root', 'README.md'],
    ['squashing', squash, 'rebase', 'pre-commit', 'root', 'README.md'],
    ['merging the base in', mergeBase, 'rebase', 'pre-merge-commit', 'worktree', 'base.txt'],
    ['rebasing', rebaseOnBase, 'rebase', 'post-checkout', 'worktree', 'base.txt'],
  ])('saves edits to what git wrote, and leaves the others: %s', async (...args) => {
    const [, start, shape, hook, where, written] = args;
    const repo = createRepo(base, shape);
    const before = snapshot(repo);
    const dir = repo[where];
    // Nothing that git or the app changes for this.
    const other = where === 'root' ? 'base.txt' : 'notes.txt';
    hangingHook(repo, hook, { in: dir });
    const { message } = (await cancelWhileHanging(repo, start(repo), () => {
      for (const file of [written, other, 'new.txt']) write(dir, file, EDIT);
    })) as Error;
    removeHook(repo, hook);
    expect(message).toContain(where === 'root' ? MERGE_CANCELLED : UPDATE_CANCELLED);
    const stash = savedIn(message, written, dir);
    expect(stash).toMatch(/^Parallel Code: unfinished (merge|rebase) of task\/a \(.+\)$/);
    expect(git(dir, 'stash', 'list', '--format=%gs')).toBe(stash);
    expect(git(dir, 'show', '--format=', '--name-only', 'stash@{0}', '-m', '--first-parent')).toBe(
      written,
    );
    expect(`${git(dir, 'show', `stash@{0}:${written}`)}\n`).toBe(EDIT);
    for (const file of [other, 'new.txt']) expect(read(path.join(dir, file))).toBe(EDIT);

    // Without these, everything is as it was.
    git(dir, 'stash', 'drop', '-q');
    git(dir, 'checkout', '-q', 'HEAD', '--', other);
    fs.rmSync(path.join(dir, 'new.txt'));
    expect(snapshot(repo)).toEqual(before);
  });

  it.each<[string, (repo: TestRepo) => Promise<unknown>, 'root' | 'worktree', string]>([
    ['merging', merge, 'root', 'base.txt'],
    ['merging the base in', mergeBase, 'worktree', 'notes.txt'],
  ])('leaves staged edits where they are: %s', async (_when, start, where, file) => {
    const repo = createRepo(base, 'merge commit');
    const before = snapshot(repo);
    const dir = repo[where];
    hangingHook(repo, 'pre-merge-commit', { in: dir });
    const { message } = (await cancelWhileHanging(repo, start(repo), () => {
      write(dir, file, EDIT);
      git(dir, 'add', file);
    })) as Error;
    removeHook(repo, 'pre-merge-commit');
    expect(`${git(dir, 'show', `:${file}`)}\n`).toBe(EDIT);
    expect(read(path.join(dir, file))).toBe(EDIT);
    git(dir, 'checkout', '-q', 'HEAD', '--', file);
    if (where === 'root') {
      // Git cannot stage again beside it what the app had set aside.
      const [, stash = ''] =
        /could not be put back; they are saved in the stash “(.+)”\.$/.exec(message) ?? [];
      expect(git(dir, 'stash', 'list', '--format=%gs')).toBe(`On dev: ${stash}`);
      git(dir, 'stash', 'pop', '-q', '--index');
    } else {
      expect(message).toBe(UPDATE_CANCELLED);
    }
    expect(snapshot(repo)).toEqual(before);
  });

  it.each([
    ['switching to the base', 'plan.txt', 'dev.txt'],
    ['merging', 'feature.txt', 'side.txt'],
  ])('leaves edits that git had not come to yet: %s', async (_when, hangsAt, edited) => {
    const repo = createRepo(base, 'merge commit');
    const before = snapshot(repo);
    hangingFilter(repo, hangsAt, repo.root);
    const ended = await cancelWhileHanging(repo, merge(repo), () => write(repo.root, edited, EDIT));
    expect(ended).toEqual(new Error(MERGE_CANCELLED));
    expect(read(path.join(repo.root, edited))).toBe(EDIT);
    if (edited === 'dev.txt') git(repo.root, 'checkout', '-q', 'HEAD', '--', edited);
    else fs.rmSync(path.join(repo.root, edited));
    expect(snapshot(repo)).toEqual(before);
  });

  it('undoes a merge although git has cleaned up what it last noted', async () => {
    const repo = createRepo(base, 'merge commit');
    noteAsWritten(repo, '12'.repeat(20));
    const before = snapshot(repo);
    hangingFilter(repo, 'feature.txt', repo.root);
    const edit = () => write(repo.root, 'side.txt', EDIT);
    expect(await cancelWhileHanging(repo, merge(repo), edit)).toEqual(new Error(MERGE_CANCELLED));
    expect(read(path.join(repo.root, 'side.txt'))).toBe(EDIT);
    fs.rmSync(path.join(repo.root, 'side.txt'));
    expect(snapshot(repo)).toEqual(before);
  });

  // It puts them back then, and notes them as if it had merged them.
  it.each<[string, (repo: TestRepo) => Promise<unknown>, 'root' | 'worktree', boolean]>([
    ['squash', squash, 'root', false],
    ['squash, with the edits staged', squash, 'root', true],
    ['rebase', rebaseOnBase, 'worktree', false],
  ])('keeps edits over which git refuses to %s', async (_what, start, where, staged) => {
    const repo = createRepo(base, 'conflict');
    const before = snapshot(repo);
    const dir = repo[where];
    hangingHook(repo, 'post-checkout', { in: dir });
    const running = start(repo).catch((err: unknown) => err as Error);
    await hookRuns(repo);
    write(dir, 'both.txt', EDIT);
    if (staged) git(dir, 'add', 'both.txt');
    releaseHook(repo);
    const { message } = (await running) as Error;
    expect(message).toMatch(/would be overwritten by (merge|rebase)/);
    if (savedIn(message, 'both.txt', dir)) {
      expect(`${git(dir, 'show', 'stash@{0}:both.txt')}\n`).toBe(EDIT);
      git(dir, 'stash', 'drop', '-q');
    } else {
      expect(read(path.join(dir, 'both.txt'))).toBe(EDIT);
      git(dir, 'checkout', '-q', 'HEAD', '--', 'both.txt');
    }
    expect(snapshot(repo)).toEqual(before);
  });

  it('saves what a hook formatted before it refused', async () => {
    const repo = createRepo(base, 'rebase');
    const before = snapshot(repo);
    const hook = path.join(repo.root, '.git', 'hooks', 'pre-commit');
    const lines = ['#!/bin/sh', 'echo formatted > feature.txt', 'echo not formatted >&2', 'exit 1'];
    fs.writeFileSync(hook, lines.join('\n'), { mode: 0o755 });
    const { message } = (await squash(repo).catch((err: unknown) => err)) as Error;
    expect(message).toMatch(/^Commit failed: not formatted /);
    expect(git(repo.root, 'stash', 'list', '--format=%gs')).toBe(
      savedIn(message, 'feature.txt', repo.root),
    );
    expect(git(repo.root, 'show', 'stash@{0}:feature.txt')).toBe('formatted');
    git(repo.root, 'stash', 'drop', '-q');
    expect(snapshot(repo)).toEqual(before);
  });
});

describe.skipIf(process.platform === 'win32').concurrent('someone uses git meanwhile', () => {
  it('puts edits back although their stash was dropped', async () => {
    const repo = createRepo(base);
    const before = snapshot(repo);
    hangingHook(repo, 'post-merge', { in: repo.root });
    const running = merge(repo);
    await hookRuns(repo);
    // The list is the same in every worktree of a repository.
    git(repo.worktree, 'stash', 'drop', '-q');
    releaseHook(repo);
    expect(await running).not.toHaveProperty('warning');
    expect(git(repo.root, 'show', 'main:feature.txt')).toBe('work');
    expect(snapshot(repo).rest).toEqual(before.rest);
  });

  it.each<[string, (repo: TestRepo) => Promise<unknown>]>([
    ['an update', rebaseOnBase],
    ['a merge', merge],
  ])('keeps the commits an agent makes during the rebase of %s', async (_what, start) => {
    const repo = createRepo(base, 'rebase');
    const before = snapshot(repo);
    hangingHook(repo, 'post-checkout', { in: repo.worktree });
    const { message } = (await cancelWhileHanging(repo, start(repo), () => {
      write(repo.worktree, 'new.txt', EDIT);
      git(repo.worktree, 'add', 'new.txt');
      git(repo.worktree, 'commit', '-qm', 'Agent');
    })) as Error;
    const [, name = ''] = / are on the branch “(.+)”\.$/.exec(message) ?? [];
    expect(message).toContain(
      `Commits made meanwhile in ${repo.worktree} are on the branch “${name}”.`,
    );
    expect(git(repo.root, 'log', '-1', '--format=%s', name)).toBe('Agent');
    expect(snapshot(repo)).toEqual(before);
  });

  it('puts a file back to what is committed when edits to it conflict', async () => {
    const repo = createRepo(base, 'merge commit');
    git(repo.root, 'reset', '-q', '--', 'notes.txt');
    hangingHook(repo, 'post-merge', { in: repo.root });
    const running = merge(repo);
    await hookRuns(repo);
    // The main checkout is on main meanwhile, so an agent can have dev.
    const other = path.join(repo.state, 'dev');
    git(repo.root, 'worktree', 'add', '-q', other, 'dev');
    write(other, 'notes.txt', EDIT);
    git(other, 'commit', '-qam', 'Agent');
    git(repo.root, 'worktree', 'remove', other);
    releaseHook(repo);
    const { warning = '' } = (await running) as { warning?: string };
    expect(warning).toContain('could not be put back; they are saved in the stash');
    expect(git(repo.root, 'show', 'stash@{0}:notes.txt')).toBe('staged, then edited');
    expect(read(path.join(repo.root, 'notes.txt'))).toBe(EDIT);
    expect(git(repo.root, 'status', '--porcelain')).toBe(' M KANBAN.md\n?? scratch.txt');
  });

  it('says so when git has put edits on the stash list without a word', async () => {
    const repo = createRepo(base, 'rebase');
    write(repo.worktree, 'notes.txt', 'notes of the agent\n');
    hangingHook(repo, 'pre-merge-commit', { in: repo.worktree });
    const running = mergeBase(repo);
    await hookRuns(repo);
    write(repo.worktree, 'plan.txt', EDIT);
    releaseHook(repo);
    expect(await running).toBe(
      `Your uncommitted changes in ${repo.worktree} could not be put back; they are saved in the stash “autostash”.`,
    );
    expect(git(repo.root, 'show', 'stash@{0}:notes.txt')).toBe('notes of the agent');
    expect(read(path.join(repo.worktree, 'plan.txt'))).toBe(EDIT);
  });

  it('leaves what git has put on the stash list for another worktree', async () => {
    const repo = createRepo(base, 'rebase');
    const status = () => git(repo.worktree, 'status', '--porcelain');
    const before = status();
    hangingHook(repo, 'pre-merge-commit', { in: repo.worktree });
    const running = mergeBase(repo);
    await hookRuns(repo);
    const theirs = git(repo.root, 'stash', 'create');
    git(repo.root, 'stash', 'store', '-m', 'autostash', theirs);
    releaseHook(repo);
    expect(await running).toBeUndefined();
    expect(status()).toBe(before);
    expect(git(repo.root, 'rev-parse', 'stash@{0}')).toBe(theirs);
  });
});

it('returns to the branch, not to a tag with its name', async () => {
  const repo = createRepo(base);
  git(repo.root, 'tag', 'dev', 'main');
  const before = snapshot(repo);
  expect(await merge(repo)).not.toHaveProperty('warning');
  expect(git(repo.root, 'show', 'main:feature.txt')).toBe('work');
  expect(snapshot(repo).rest).toEqual(before.rest);
});
