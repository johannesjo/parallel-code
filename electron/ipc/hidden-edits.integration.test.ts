// Integration test against real git: another git has the index locked at the very moment the app
// flags files with edits that it was told not to look for, or takes that back; see hidden-edits.ts.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { mergeBaseIntoTask, mergeTask } from './git.js';
import { flagFiles } from './git-undo.js';
import { readKanbanBoard, writeKanbanBoard } from './kanban.js';
import { recoverMerges, reopenMerges } from './merge-checkout.js';
import { newMerge, noteMerge } from './merge-journal.js';
import {
  BRANCH,
  createRepo,
  EDITED_BOARD,
  git,
  read,
  removeHook,
  tempFolder,
  type TestRepo,
  withGitPaths,
  withoutChanges,
  write,
} from './merge-test-helpers.js';

vi.setConfig({ testTimeout: 60_000 });

let base: string;
let journal: string;
beforeAll(() => {
  base = tempFolder('hidden-edits-it-');
  journal = path.join(base, 'merge-journal.json');
});
beforeEach(() => {
  // A test that failed may have left something in it.
  fs.rmSync(journal, { force: true });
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
  const merge = ({ root, worktree }: Pick<TestRepo, 'root' | 'worktree'>, branch = BRANCH) =>
    mergeTask(root, branch, false, null, false, 'main', worktree);
  /** What the user is told of the files in `dir`, but for the path that git gives of the lock. */
  function expectNote(said: string, dir: string): void {
    expect(withGitPaths(said).replace(/'[^'\n]*index\.lock'/g, '<lock>')).toContain(
      `Git may still skip settings.txt in ${withGitPaths(dir)}, where you have edits that it was ` +
        'told not to look for: Unable to create <lock>: File exists. Parallel Code tries to end ' +
        'that again at the next merge there or at its next start; `git update-index ' +
        '--no-skip-worktree <file>` ends it, too.',
    );
  }

  /** Has git end with a lock that nobody takes away, in the checkout that it works in. */
  function lockAfter({ root }: TestRepo, hook: 'post-merge' | 'post-rewrite'): void {
    const lines = '#!/bin/sh\n: > "$(git rev-parse --git-path index.lock)"\n';
    fs.writeFileSync(path.join(root, '.git', 'hooks', hook), lines, { mode: 0o755 });
  }
  /** As another git that is done, and with another commit to merge. */
  function unlock(repo: TestRepo, dir: string, hook = 'post-merge'): void {
    removeHook(repo, hook);
    fs.rmSync(lockOf(dir));
    write(repo.worktree, 'more.txt', 'more\n');
    git(repo.worktree, 'add', 'more.txt');
    git(repo.worktree, 'commit', '-qm', 'more');
  }

  it('has git look at the files again at the next merge', async () => {
    const repo = repoWithSettings();
    const { root } = repo;
    lockAfter(repo, 'post-merge');
    expectNote((await merge(repo)).warning ?? '', root);
    expect(settings(repo)).toEqual([SKIPPED, HIDDEN]);

    unlock(repo, root);
    expect(await merge(repo)).not.toHaveProperty('warning');
    expect(git(root, 'show', 'main:more.txt')).toBe('more');
    expect(settings(repo)).toEqual([HIDDEN, HIDDEN]);
    expect(fs.existsSync(journal)).toBe(false);
  });

  it('has git look at the files again at the next start', async () => {
    const repo = repoWithSettings();
    const { root } = repo;
    lockAfter(repo, 'post-merge');
    await merge(repo);
    unlock(repo, root);
    const interrupted = reopenMerges(journal);
    // The board is back already, so the app writes it to its file.
    const edited = `${EDITED_BOARD}- [ ] Added after the merge\n`;
    writeKanbanBoard(root, edited, readKanbanBoard(root));
    expect(read(path.join(root, 'KANBAN.md'))).toBe(edited);

    expect(await recoverMerges(interrupted)).toEqual([]);

    expect(settings(repo)).toEqual([HIDDEN, HIDDEN]);
    expect(read(path.join(root, 'KANBAN.md'))).toBe(edited);
    expect(fs.existsSync(journal)).toBe(false);
  });

  it('does so in the task’s worktree after an update as well', async () => {
    const repo = repoWithSettings();
    const { root, worktree } = repo;
    lockAfter(repo, 'post-merge');
    expectNote((await mergeBaseIntoTask(worktree, 'main')) ?? '', worktree);
    expect(settings(repo)).toEqual([HIDDEN, SKIPPED]);

    unlock(repo, worktree);
    expect(await merge(repo)).not.toHaveProperty('warning');
    expect(git(root, 'show', 'main:more.txt')).toBe('more');
    expect(settings(repo)).toEqual([HIDDEN, HIDDEN]);
    expect(fs.existsSync(journal)).toBe(false);
  });

  it('keeps no other task from merging when that is in a worktree', async () => {
    const repo = repoWithSettings();
    const { root, worktree } = repo;
    const other = path.join(root, '.worktrees', 'task', 'b');
    git(root, 'worktree', 'add', '-q', '-b', 'task/b', other);
    write(other, 'other.txt', 'other\n');
    git(other, 'add', 'other.txt');
    git(other, 'commit', '-qm', 'other');
    // The task is rebased before it is merged.
    lockAfter(repo, 'post-rewrite');
    expectNote((await merge(repo)).warning ?? '', worktree);
    expect(settings(repo)).toEqual([HIDDEN, SKIPPED]);

    removeHook(repo, 'post-rewrite');
    expect(await merge({ root, worktree: other }, 'task/b')).not.toHaveProperty('warning');
    expect(git(root, 'show', 'main:other.txt')).toBe('other');
    // It is behind again, but git cannot rebase it now.
    const refused = String(await merge(repo).catch((err: unknown) => err));
    expect(refused).toContain('Another git process seems to be running');
    expectNote(refused, worktree);
    expectNote((await recoverMerges(reopenMerges(journal))).join(), worktree);
    expect(await merge({ root, worktree: other }, 'task/b')).not.toHaveProperty('warning');

    fs.rmSync(lockOf(worktree));
    expect(await recoverMerges(reopenMerges(journal))).toEqual([]);
    expect(settings(repo)).toEqual([HIDDEN, HIDDEN]);
    expect(fs.existsSync(journal)).toBe(false);
  });

  it('is unlocked at the next start when that git was killed with the app', async () => {
    const { root, worktree } = repoWithSettings();
    const branch = { branch: BRANCH, base: 'main' };
    const merge = newMerge({ kind: 'merge', root, repo: path.join(root, '.git'), ...branch });
    noteMerge(merge, { skipped: [{ cwd: worktree, files: ['settings.txt'] }] });
    git(worktree, 'update-index', '--skip-worktree', 'settings.txt');
    fs.writeFileSync(lockOf(worktree), '');

    expect(await recoverMerges(reopenMerges(journal))).toEqual([
      `“${BRANCH}” was not merged into main.`,
    ]);

    expect(git(worktree, 'ls-files', '-v', 'settings.txt')).toBe('h settings.txt');
    expect(fs.existsSync(lockOf(worktree))).toBe(false);
  });
});
