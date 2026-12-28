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

// Most of these wait for git to start a hook, on machines that may be busy. The git calls of the
// tests that run at the same time hold each other up.
vi.setConfig({ testTimeout: 120_000 });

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
  it.each<[string, (repo: TestRepo) => Promise<unknown>, 'root' | 'worktree', boolean, string?]>([
    ['squash', squash, 'root', false],
    ['squash, with the edits staged', squash, 'root', true],
    // The user's settings would have git merge first, and leave the edits in conflict with that.
    ['squash, with an autostash', squash, 'root', false, 'merge.autoStash'],
    ['merge, with an autostash', merge, 'root', true, 'merge.autoStash'],
    ['rebase', rebaseOnBase, 'worktree', false],
  ])('keeps edits over which git refuses to %s', async (...args) => {
    const [, start, where, staged, setting] = args;
    const repo = createRepo(base, 'conflict');
    if (setting) git(repo.root, 'config', setting, 'true');
    const before = snapshot(repo);
    const dir = repo[where];
    hangingHook(repo, 'post-checkout', { in: dir });
    const running = start(repo).catch((err: unknown) => err as Error);
    await hookRuns(repo, running);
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

  it.each<[string, (repo: TestRepo) => Promise<unknown>]>([
    ['an update', rebaseOnBase],
    ['a merge', merge],
  ])('saves edits that an agent took from a stash during %s', async (_what, start) => {
    const repo = createRepo(base, 'rebase');
    const { worktree } = repo;
    const before = snapshot(repo);
    hangingHook(repo, 'prepare-commit-msg', { in: worktree });
    const { message } = (await cancelWhileHanging(repo, start(repo), () => {
      // The commit adds this file, so git stages it again when it takes it from the stash.
      write(worktree, 'feature.txt', EDIT);
      git(worktree, 'stash', 'push', '-q');
      git(worktree, 'stash', 'pop', '-q');
    })) as Error;
    expect(git(worktree, 'stash', 'list', '--format=%gs')).toContain(
      savedIn(message, 'feature.txt', worktree) ?? 'no word of it',
    );
    expect(`${git(worktree, 'show', 'stash@{0}:feature.txt')}\n`).toBe(EDIT);
    git(worktree, 'stash', 'drop', '-q');
    expect(snapshot(repo)).toEqual(before);
  });

  it.each<[string, (repo: TestRepo) => Promise<unknown>, 'root' | 'worktree']>([
    ['merging', merge, 'root'],
    ['squashing', squash, 'root'],
    ['merging the base in', mergeBase, 'worktree'],
    ['rebasing', rebaseOnBase, 'worktree'],
  ])('saves edits to a file that is in conflict by then: %s', async (_when, start, where) => {
    const repo = createRepo(base, 'conflict');
    const before = snapshot(repo);
    const dir = repo[where];
    const file = path.join(dir, 'README.md');
    // Git writes the files by name, and this one after that in conflict.
    hangingFilter(
      repo,
      where === 'root' || start === rebaseOnBase ? 'feature.txt' : 'base.txt',
      dir,
    );
    const outcome = start(repo).catch((err: unknown) => err);
    await hookRuns(repo, outcome);
    const conflict = read(file) ?? '';
    expect(conflict).toContain('<<<<<<<');
    fs.appendFileSync(file, EDIT);
    releaseHook(repo);
    const { message } = (await outcome) as Error;
    expect(message).toContain('stopped on conflicts in README.md');
    expect(savedIn(message, 'README.md', dir)).toBeDefined();
    expect(`${git(dir, 'show', 'stash@{0}:README.md')}\n`).toBe(conflict + EDIT);
    git(dir, 'stash', 'drop', '-q');
    expect(snapshot(repo)).toEqual(before);
  });

  it('keeps edits from while a rebase is undone', async () => {
    const repo = createRepo(base, 'conflict');
    const { worktree } = repo;
    // As it checks out the base, as it stops on the conflict, and as the app takes that back.
    hangingFilter(repo, 'README.md', worktree, 3);
    const outcome = rebaseOnBase(repo).catch((err: unknown) => err);
    await hookRuns(repo, outcome);
    write(worktree, 'notes.txt', EDIT);
    releaseHook(repo);
    const { message } = (await outcome) as Error;
    expect(message).toContain('stopped on conflicts in README.md');
    expect(message).not.toContain('meanwhile');
    expect(read(path.join(worktree, 'notes.txt'))).toBe(EDIT);
    expect(git(worktree, 'stash', 'list')).toBe('');
  });

  /** Puts a folder in place of a file, with `inside.txt` in it. */
  const putFolder = (folder: string) => {
    fs.rmSync(folder);
    fs.mkdirSync(folder);
    write(folder, 'inside.txt', EDIT);
  };

  it('leaves a folder in place of a file whose edits are set aside', async () => {
    const repo = createRepo(base);
    const folder = path.join(repo.root, 'notes.txt');
    hangingHook(repo, 'post-merge', { in: repo.root });
    const running = merge(repo);
    await hookRuns(repo, running);
    putFolder(folder);
    releaseHook(repo);
    expect(await running).toMatchObject({
      warning: expect.stringContaining('could not be put back; they are saved in the stash'),
    });
    expect(read(path.join(folder, 'inside.txt'))).toBe(EDIT);
    expect(git(repo.root, 'show', 'stash@{0}:notes.txt')).toBe('staged, then edited');
  });

  it('saves a folder in place of a file that git wrote', async () => {
    const repo = createRepo(base, 'merge commit');
    const before = snapshot(repo);
    hangingHook(repo, 'pre-merge-commit', { in: repo.root });
    const { message } = (await cancelWhileHanging(repo, merge(repo), () =>
      putFolder(path.join(repo.root, 'README.md')),
    )) as Error;
    removeHook(repo, 'pre-merge-commit');
    expect(savedIn(message, 'README.md/inside.txt', repo.root)).toBeDefined();
    expect(`${git(repo.root, 'show', 'stash@{0}:README.md/inside.txt')}\n`).toBe(EDIT);
    git(repo.root, 'stash', 'drop', '-q');
    expect(snapshot(repo)).toEqual(before);
  });

  it('leaves a folder in place of a file while git still writes others', async () => {
    const repo = createRepo(base, 'merge commit');
    const before = snapshot(repo);
    const folder = path.join(repo.root, 'README.md');
    hangingFilter(repo, 'feature.txt', repo.root);
    await cancelWhileHanging(repo, merge(repo), () => putFolder(folder));
    expect(read(path.join(folder, 'inside.txt'))).toBe(EDIT);
    fs.rmSync(folder, { recursive: true });
    git(repo.root, 'checkout', '-q', 'HEAD', '--', 'README.md');
    expect(snapshot(repo)).toEqual(before);
  });

  it('puts a folder in place of a file back after a rebase', async () => {
    const repo = createRepo(base, 'rebase');
    const folder = path.join(repo.worktree, 'notes.txt');
    hangingHook(repo, 'post-checkout', { in: repo.worktree });
    const ended = await cancelWhileHanging(repo, rebaseOnBase(repo), () => putFolder(folder));
    expect(ended).toEqual(new Error(UPDATE_CANCELLED));
    expect(read(path.join(folder, 'inside.txt'))).toBe(EDIT);
    expect(git(repo.worktree, 'stash', 'list')).toBe('');
  });

  it('saves what a hook formatted before it refused', async () => {
    const repo = createRepo(base, 'rebase');
    const before = snapshot(repo);
    const hook = path.join(repo.root, '.git', 'hooks', 'pre-commit');
    const lines = ['#!/bin/sh', 'echo formatted > feature.txt', 'echo not formatted >&2', 'exit 1'];
    fs.writeFileSync(hook, lines.join('\n'), { mode: 0o755 });
    const { message } = (await squash(repo).catch((err: unknown) => err)) as Error;
    expect(message).toMatch(/^Commit failed: not formatted\. Edits made meanwhile /);
    expect(git(repo.root, 'stash', 'list', '--format=%gs')).toBe(
      savedIn(message, 'feature.txt', repo.root),
    );
    expect(git(repo.root, 'show', 'stash@{0}:feature.txt')).toBe('formatted');
    git(repo.root, 'stash', 'drop', '-q');
    expect(snapshot(repo)).toEqual(before);
  });
});

// The main checkout needs these to return to its branch, with the edits that it had there.
describe.skipIf(process.platform === 'win32').concurrent('a hook that changes other files', () => {
  /** Edits to the first are set aside, and that branch has another version of the second. */
  const NEEDED = ['notes.txt', 'plan.txt', 'new.txt'];
  const CHANGES = NEEDED.map((file) => `echo formatted > ${file}`);

  /** On no branch but that one is `new.txt`. */
  function createNeeded(shape: Shape): TestRepo {
    const repo = createRepo(base, shape);
    write(repo.root, 'new.txt', 'only on dev\n');
    git(repo.root, 'add', 'new.txt');
    git(repo.root, 'commit', '-qm', 'New on dev', '--', 'new.txt');
    return repo;
  }

  const installHook = ({ root }: TestRepo, name: string, lines: string[]) =>
    fs.writeFileSync(path.join(root, '.git', 'hooks', name), ['#!/bin/sh', ...lines].join('\n'), {
      mode: 0o755,
    });

  /** Takes the changes of the hook out of the stash that `message` names, and off the list. */
  function takeSaved({ root }: TestRepo, message: string | undefined): string | undefined {
    const stash = savedIn(message ?? '', NEEDED.join(', '), root);
    expect(git(root, 'stash', 'list', '--format=%gs')).toBe(stash);
    for (const file of NEEDED) expect(git(root, 'show', `stash@{0}:${file}`)).toBe('formatted');
    git(root, 'stash', 'drop', '-q');
    return stash;
  }

  /** Expects that the checkout could not return, and that nothing was done to get it there. */
  function expectStayed({ root }: TestRepo, message: string, branch = 'main'): void {
    expect(message).toContain(`${root} could not be switched back to dev: `);
    expect(message).not.toContain('Edits made meanwhile');
    expect(git(root, 'symbolic-ref', '--short', 'HEAD')).toBe(branch);
    const stashes = git(root, 'stash', 'list', '--format=%gs').split('\n');
    expect(stashes).toEqual([expect.stringContaining('Parallel Code: set aside to merge ')]);
    expect(message).toContain(`in the stash “${stashes[0].replace(/^On dev: /, '')}”.`);
  }

  it.each<[string, (repo: TestRepo) => Promise<unknown>, Shape, string]>([
    ['a squash', squash, 'rebase', 'pre-commit'],
    ['a merge', merge, 'merge commit', 'pre-merge-commit'],
  ])('leaves the checkout as it was when it refuses %s', async (_what, start, shape, hook) => {
    const repo = createNeeded(shape);
    const before = snapshot(repo);
    installHook(repo, hook, [...CHANGES, 'echo tests failed >&2', 'exit 1']);
    const { message } = (await start(repo).catch((err: unknown) => err)) as Error;
    expect(message).toMatch(/^(Commit|Merge) failed: tests failed/);
    takeSaved(repo, message);
    expect(snapshot(repo)).toEqual(before);
  });

  it('leaves the checkout as it was when the merge is cancelled', async () => {
    const repo = createNeeded('rebase');
    const before = snapshot(repo);
    hangingHook(repo, 'pre-commit', { in: repo.root, first: CHANGES.join('\n') });
    const { message } = (await cancelWhileHanging(repo, squash(repo))) as Error;
    expect(message).toMatch(new RegExp(`^${MERGE_CANCELLED} Edits made meanwhile `));
    takeSaved(repo, message);
    expect(snapshot(repo)).toEqual(before);
  });

  it.each<[string, (repo: TestRepo) => Promise<unknown>, Shape, string]>([
    ['a squash', squash, 'rebase', 'post-commit'],
    ['a merge', merge, 'merge commit', 'post-merge'],
  ])('leaves the checkout as it was once %s has landed', async (_what, start, shape, hook) => {
    const repo = createNeeded(shape);
    const before = snapshot(repo);
    installHook(repo, hook, CHANGES);
    const { warning } = (await start(repo)) as { warning?: string };
    expect(takeSaved(repo, warning)).toMatch(/^Parallel Code: merge of /);
    expect(git(repo.root, 'show', 'main:feature.txt')).toBe('work');
    expect(snapshot(repo).rest).toEqual(before.rest);
  });

  it.each<[string, (repo: TestRepo) => Promise<unknown>, Shape, string]>([
    ['a squash', squash, 'rebase', 'commit-msg'],
    ['a merge', merge, 'merge commit', 'pre-merge-commit'],
  ])('does not count what it takes back of %s', async (_what, start, shape, hook) => {
    const repo = createNeeded(shape);
    const before = snapshot(repo);
    installHook(repo, hook, ['git reset -q --hard']);
    expect(await start(repo)).not.toHaveProperty('warning');
    expect(git(repo.root, 'show', 'main:feature.txt')).toBe('work');
    expect(snapshot(repo).rest).toEqual(before.rest);
  });

  it.each<[string, string[], string]>([
    // A stash of the file would have the last of them only.
    ['two versions of a file', [CHANGES[1], 'git add plan.txt', 'echo again > plan.txt'], 'main'],
    ['another branch', ['git checkout -q -b hotfix', 'echo again > plan.txt'], 'hotfix'],
  ])('leaves %s there', async (_what, lines, branch) => {
    const repo = createNeeded('rebase');
    installHook(repo, 'pre-commit', [...lines, 'echo tests failed >&2', 'exit 1']);
    const { message } = (await squash(repo).catch((err: unknown) => err)) as Error;
    expectStayed(repo, message, branch);
    expect(git(repo.root, 'show', ':plan.txt')).toBe(branch === 'main' ? 'formatted' : 'plan');
    expect(read(path.join(repo.root, 'plan.txt'))).toBe('again\n');
  });

  // Git does not find a file by what is left of such a name here, so a stash would not have it.
  // Other systems do not have such names, or change them.
  it.skipIf(process.platform !== 'linux')('leaves a file whose name is not UTF-8', async () => {
    const repo = createRepo(base, 'rebase');
    const file = Buffer.concat([Buffer.from(`${repo.root}/`), Buffer.from('Grüße.txt', 'latin1')]);
    fs.writeFileSync(file, 'only on dev\n');
    git(repo.root, 'add', '--', 'Gr*');
    git(repo.root, 'commit', '-qm', 'New on dev', '--', 'Gr*');
    installHook(repo, 'post-commit', [
      "file=$(printf 'Gr\\374\\337e.txt')",
      'echo formatted > "$file"',
      'git add -- "$file"',
    ]);
    const { warning = '' } = (await squash(repo)) as { warning?: string };
    expectStayed(repo, warning);
    expect(fs.readFileSync(file, 'utf8')).toBe('formatted\n');
  });

  it('makes no stash of a file that git calls changed as it writes it', async () => {
    const repo = createRepo(base, 'rebase');
    const main = path.join(repo.state, 'main');
    git(repo.root, 'worktree', 'add', '-q', main, 'main');
    write(main, 'crlf.txt', 'only on main\r\n');
    git(main, 'add', 'crlf.txt');
    git(main, 'commit', '-qm', 'New on main');
    git(repo.root, 'worktree', 'remove', main);
    fs.appendFileSync(path.join(repo.root, '.git/info/attributes'), 'crlf.txt text\n');
    const { warning = '' } = (await squash(repo)) as { warning?: string };
    expectStayed(repo, warning);
  });
});

describe.skipIf(process.platform === 'win32').concurrent('someone uses git meanwhile', () => {
  it('puts edits back although their stash was dropped', async () => {
    const repo = createRepo(base);
    const before = snapshot(repo);
    hangingHook(repo, 'post-merge', { in: repo.root });
    const running = merge(repo);
    await hookRuns(repo, running);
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

  it.each<[string, (repo: TestRepo) => Promise<unknown>]>([
    ['an update', rebaseOnBase],
    ['a merge', merge],
  ])('keeps a commit from before the rebase of %s left the branch', async (_what, start) => {
    const repo = createRepo(base, 'rebase');
    const { worktree } = repo;
    const before = snapshot(repo);
    hangingHook(repo, 'pre-rebase', { in: worktree });
    const running = start(repo).catch((err: unknown) => err as Error);
    await hookRuns(repo, running);
    write(worktree, 'new.txt', EDIT);
    git(worktree, 'add', 'new.txt');
    git(worktree, 'commit', '-qm', 'Agent');
    releaseHook(repo);
    const { message } = (await running) as Error;
    const [, name = ''] = / are on the branch “(.+)”\.$/.exec(message) ?? [];
    expect(message).toContain(`Commits made meanwhile in ${worktree} are on the branch “${name}”.`);
    expect(git(repo.root, 'log', '-1', '--format=%s', name)).toBe('Agent');
    expect(snapshot(repo)).toEqual(before);
  });

  it.each<[string, (repo: TestRepo) => Promise<unknown>, Shape, string, 'root' | 'worktree']>([
    ['before it begins', merge, 'rebase', 'post-checkout', 'worktree'],
    ['during a merge', merge, 'merge commit', 'commit-msg', 'root'],
    ['during a squash', squash, 'rebase', 'pre-commit', 'root'],
  ])('fails when the checkout is on another branch by then: %s', async (...args) => {
    const [, start, shape, hook, where] = args;
    const repo = createRepo(base, shape);
    const { root } = repo;
    const before = snapshot(repo);
    hangingHook(repo, hook, { in: repo[where] });
    const running = start(repo).catch((err: unknown) => err as Error);
    await hookRuns(repo, running);
    git(root, '-c', 'core.hooksPath=/dev/null', 'checkout', '-q', '-b', 'hotfix');
    releaseHook(repo);
    const ended = await running;
    expect(ended).toBeInstanceOf(Error);
    // Git does not go on with a merge then, and says so itself.
    if (hook !== 'commit-msg')
      expect((ended as Error).message).toMatch(/is on hotfix(, not on main| by now)\./);
    const after = snapshot(repo);
    expect(after.main).toBe(before.main);
    expect(after.rest).toEqual(before.rest);
  });

  it.each([false, true])(
    'puts a file back when edits to it conflict (rerere %s)',
    async (learns) => {
      const repo = createRepo(base, 'merge commit');
      git(repo.root, 'config', 'rerere.enabled', String(learns));
      git(repo.root, 'reset', '-q', '--', 'notes.txt');
      hangingHook(repo, 'post-merge', { in: repo.root });
      const running = merge(repo);
      await hookRuns(repo, running);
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

      // Git may take the next commit for how to resolve it, which would hide the edits.
      removeHook(repo, 'post-merge');
      git(repo.root, 'commit', '-q', '--allow-empty', '-m', 'go on');
      expect(() => git(repo.root, 'stash', 'pop')).toThrow();
      expect(read(path.join(repo.root, 'notes.txt'))).toContain('staged, then edited');
    },
  );

  it('says so when git has put edits on the stash list without a word', async () => {
    const repo = createRepo(base, 'rebase');
    write(repo.worktree, 'notes.txt', 'notes of the agent\n');
    hangingHook(repo, 'pre-merge-commit', { in: repo.worktree });
    const running = mergeBase(repo);
    await hookRuns(repo, running);
    write(repo.worktree, 'plan.txt', EDIT);
    releaseHook(repo);
    expect(await running).toBe(
      `Your uncommitted changes in ${repo.worktree} could not be put back; they are saved in the stash “autostash”.`,
    );
    expect(git(repo.root, 'show', 'stash@{0}:notes.txt')).toBe('notes of the agent');
    expect(read(path.join(repo.worktree, 'plan.txt'))).toBe(EDIT);
  });

  it.each<[string, (repo: TestRepo) => Promise<unknown>, string]>([
    ['a rebase', rebaseOnBase, 'post-commit'],
    ['a merge', mergeBase, 'post-merge'],
  ])('leaves no conflict in a file that an agent commits during %s', async (_how, start, hook) => {
    const repo = createRepo(base, 'rebase');
    const { worktree } = repo;
    write(worktree, 'notes.txt', 'notes of the agent\n');
    hangingHook(repo, hook, { in: worktree });
    const running = start(repo);
    await hookRuns(repo, running);
    write(worktree, 'plan.txt', EDIT);
    git(worktree, '-c', 'core.hooksPath=/dev/null', 'commit', '-qam', 'Agent');
    releaseHook(repo);
    expect(await running).toBe(
      `Your uncommitted changes in ${worktree} could not be put back; they are saved in the stash “autostash”.`,
    );
    expect(read(path.join(worktree, 'plan.txt'))).toBe(EDIT);
    expect(git(worktree, 'status', '--porcelain')).toBe('?? draft.txt');
    expect(git(worktree, 'show', 'stash@{0}:plan.txt')).toBe('edited by the agent');
    expect(git(worktree, 'show', 'stash@{0}:notes.txt')).toBe('notes of the agent');
  });

  it('keeps what an agent has staged when edits conflict with that', async () => {
    const repo = createRepo(base, 'rebase');
    const { worktree } = repo;
    hangingHook(repo, 'post-merge', { in: worktree });
    const running = mergeBase(repo);
    await hookRuns(repo, running);
    write(worktree, 'plan.txt', EDIT);
    git(worktree, 'add', 'plan.txt');
    releaseHook(repo);
    expect(await running).toContain('they are saved in the stash “autostash”');
    expect(read(path.join(worktree, 'plan.txt'))).toBe(EDIT);
    expect(git(worktree, 'ls-files', '--unmerged')).toBe('');
    expect(git(worktree, 'show', 'stash@{0}:plan.txt')).toBe('edited by the agent');
  });

  it('says so when an update fails and git has put edits on the stash list', async () => {
    const repo = createRepo(base, 'rebase');
    const { worktree } = repo;
    hangingHook(repo, 'pre-rebase', { in: worktree });
    const running = rebaseOnBase(repo).catch((err: unknown) => err as Error);
    await hookRuns(repo, running);
    // Git cannot switch to the base over this one, nor put its stash back over the other.
    for (const file of ['base.txt', 'plan.txt']) write(worktree, file, EDIT);
    releaseHook(repo);
    const { message } = (await running) as Error;
    expect(message).toMatch(/^Rebase failed: /);
    expect(message).toContain('could not be put back; they are saved in the stash “autostash”.');
    expect(git(worktree, 'show', 'stash@{0}:plan.txt')).toBe('edited by the agent');
    for (const file of ['base.txt', 'plan.txt']) expect(read(path.join(worktree, file))).toBe(EDIT);
  });

  it.each([
    ['the main checkout', undefined],
    ['a task that began at the same commit', 'task/b'],
  ])('leaves what git has put on the stash list for %s', async (_whose, branch) => {
    const repo = createRepo(base, 'rebase');
    const status = () => git(repo.worktree, 'status', '--porcelain');
    const before = status();
    const other = branch ? path.join(repo.root, '.worktrees', branch) : repo.root;
    if (branch) {
      git(repo.root, 'worktree', 'add', '-q', '-b', branch, other, BRANCH);
      write(other, 'plan.txt', 'edited by another agent\n');
    }
    hangingHook(repo, 'pre-merge-commit', { in: repo.worktree });
    const running = mergeBase(repo);
    await hookRuns(repo, running);
    const theirs = git(other, 'stash', 'create', 'autostash');
    git(other, 'stash', 'store', '-m', 'autostash', theirs);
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
