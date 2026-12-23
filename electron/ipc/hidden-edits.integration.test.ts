// Integration test against real git: another git has the index locked at the very moment the app
// flags files with edits that it was told not to look for, or takes that back; see hidden-edits.ts.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { mergeBaseIntoTask, mergeTask } from './git.js';
import { flagFiles } from './git-undo.js';
import { recoverMerges, reopenMerges } from './merge-checkout.js';
import {
  BRANCH,
  createRepo,
  EDITED_BOARD,
  git,
  read,
  removeHook,
  tempFolder,
  type TestRepo,
  withoutChanges,
  write,
} from './merge-test-helpers.js';

vi.setConfig({ testTimeout: 60_000 });

let base: string;
let journal: string;
beforeAll(() => {
  base = tempFolder('hidden-edits-it-');
  journal = path.join(base, 'merge-journal.json');
  reopenMerges(journal);
});
afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

const lockOf = (dir: string) =>
  path.resolve(dir, git(dir, 'rev-parse', '--git-path', 'index.lock'));
/** The settings in both checkouts, and by which letter git knows that it is not to look at them. */
const settings = ({ root, worktree }: TestRepo) =>
  [root, worktree].map((dir) => [
    git(dir, 'ls-files', '-v', 'settings.txt'),
    read(path.join(dir, 'settings.txt')),
  ]);
const HIDDEN = ['h settings.txt', 'my own\n'];
const SKIPPED = ['s settings.txt', 'my own\n'];

/** A task behind its base, where the edits to the settings and the board are all that is not committed. */
function repoWithSettings(): TestRepo {
  const repo = createRepo(base, 'rebase');
  withoutChanges(repo);
  git(repo.root, 'checkout', '-q', 'main');
  for (const dir of [repo.root, repo.worktree]) {
    git(dir, 'update-index', '--assume-unchanged', 'settings.txt');
    write(dir, 'settings.txt', 'my own\n');
  }
  return repo;
}

describe('flagging files while another git has the index locked', () => {
  it('waits for a moment', async () => {
    const { root } = repoWithSettings();
    fs.writeFileSync(lockOf(root), '');
    const flagging = flagFiles(root, '--skip-worktree', ['settings.txt']);
    await new Promise((resolve) => setTimeout(resolve, 500));
    fs.rmSync(lockOf(root));
    await flagging;
    expect(git(root, 'ls-files', '-v', 'settings.txt')).toBe('s settings.txt');
  });

  it('gives up with what git says', async () => {
    const { root } = repoWithSettings();
    fs.writeFileSync(lockOf(root), '');
    await expect(flagFiles(root, '--skip-worktree', ['settings.txt'])).rejects.toThrow(
      /^fatal: .*index\.lock/,
    );
    fs.rmSync(lockOf(root));
  });
});

describe('an index that stays locked as a merge ends', () => {
  const merge = ({ root, worktree }: TestRepo) =>
    mergeTask(root, BRANCH, false, null, false, 'main', worktree);
  const noteFor = (dir: string) =>
    `Git may still skip settings.txt in ${dir}, where you have edits that it was told not to look ` +
    'for. Parallel Code ends that at the next merge or start; `git update-index ' +
    '--no-skip-worktree <file>` does so now.';

  /** Has a merge end with a lock that nobody takes away, in the checkout that it works in. */
  function lockAfterMerge({ root }: TestRepo): void {
    const hook = '#!/bin/sh\n: > "$(git rev-parse --git-path index.lock)"\n';
    fs.writeFileSync(path.join(root, '.git', 'hooks', 'post-merge'), hook, { mode: 0o755 });
  }
  /** As another git that is done, and with another commit to merge. */
  function unlock(repo: TestRepo, dir: string): void {
    removeHook(repo, 'post-merge');
    fs.rmSync(lockOf(dir));
    write(repo.worktree, 'more.txt', 'more\n');
    git(repo.worktree, 'add', 'more.txt');
    git(repo.worktree, 'commit', '-qm', 'more');
  }

  it('has git look at the files again at the next merge', async () => {
    const repo = repoWithSettings();
    const { root } = repo;
    lockAfterMerge(repo);
    expect(await merge(repo)).toMatchObject({ warning: noteFor(root) });
    expect(settings(repo)).toEqual([SKIPPED, HIDDEN]);
    // Not while the index is still locked.
    await expect(merge(repo)).rejects.toThrow(
      `An earlier merge in ${root} could not put everything back yet. ${noteFor(root)}`,
    );

    unlock(repo, root);
    expect(await merge(repo)).not.toHaveProperty('warning');
    expect(git(root, 'show', 'main:more.txt')).toBe('more');
    expect(settings(repo)).toEqual([HIDDEN, HIDDEN]);
    expect(fs.existsSync(journal)).toBe(false);
  });

  it('has git look at the files again at the next start', async () => {
    const repo = repoWithSettings();
    const { root } = repo;
    lockAfterMerge(repo);
    await merge(repo);
    unlock(repo, root);
    // The board is back already, and may have changed since.
    write(root, 'KANBAN.md', `${EDITED_BOARD}- [ ] Added after the merge\n`);

    expect(await recoverMerges(reopenMerges(journal))).toEqual([]);

    expect(settings(repo)).toEqual([HIDDEN, HIDDEN]);
    expect(read(path.join(root, 'KANBAN.md'))).toBe(`${EDITED_BOARD}- [ ] Added after the merge\n`);
    expect(fs.existsSync(journal)).toBe(false);
  });

  it('does so in the task’s worktree after an update as well', async () => {
    const repo = repoWithSettings();
    const { root, worktree } = repo;
    lockAfterMerge(repo);
    expect(await mergeBaseIntoTask(worktree, 'main')).toBe(noteFor(worktree));
    expect(settings(repo)).toEqual([HIDDEN, SKIPPED]);

    unlock(repo, worktree);
    expect(await merge(repo)).not.toHaveProperty('warning');
    expect(git(root, 'show', 'main:more.txt')).toBe('more');
    expect(settings(repo)).toEqual([HIDDEN, HIDDEN]);
    expect(fs.existsSync(journal)).toBe(false);
  });
});
