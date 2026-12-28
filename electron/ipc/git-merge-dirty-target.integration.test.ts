// Integration test against real git: Finish merges into a base checkout with
// uncommitted changes by setting them aside and putting them back afterwards.
import { describe, it, expect, beforeAll, afterAll, onTestFinished, vi } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { checkMergeStatus, mergeTask } from './git.js';
import {
  forgetSandboxedWorktree,
  loadSandboxedWorktrees,
  markSandboxedCheckout,
} from './sandboxed-worktrees.js';

// Each case runs git dozens of times, on machines that may be busy.
vi.setConfig({ testTimeout: 60_000 });

let base: string;

function run(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });
}

beforeAll(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-dirty-target-it-'));
});

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

/** A repo on main with a task worktree whose branch adds feature.txt. */
function repo(): { root: string; worktree: string } {
  const root = fs.mkdtempSync(path.join(base, 'repo-'));
  run(root, ['init', '-b', 'main']);
  run(root, ['config', 'user.email', 'test@test.local']);
  run(root, ['config', 'user.name', 'Test']);
  run(root, ['config', 'commit.gpgsign', 'false']);
  fs.appendFileSync(path.join(root, '.git', 'info', 'exclude'), '/.worktrees/\n');
  fs.writeFileSync(path.join(root, 'README.md'), 'hello\n');
  fs.writeFileSync(path.join(root, 'notes.txt'), 'notes\n');
  run(root, ['add', '.']);
  run(root, ['commit', '-m', 'initial']);
  const worktree = path.join(root, '.worktrees', 'task', 'a');
  run(root, ['worktree', 'add', '-b', 'task/a', worktree]);
  fs.writeFileSync(path.join(worktree, 'feature.txt'), 'work\n');
  fs.writeFileSync(path.join(worktree, 'README.md'), 'hello from the task\n');
  run(worktree, ['add', '.']);
  run(worktree, ['commit', '-m', 'work']);
  return { root, worktree };
}

/** Makes a folder a repository of its own, with a commit. */
function initIn(folder: string): void {
  run(folder, ['init', '-q']);
  const identity = ['-c', 'user.name=Test', '-c', 'user.email=test@test.local'];
  const commit = ['commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'inner'];
  run(folder, [...identity, ...commit]);
}

const read = (root: string, file: string) => fs.readFileSync(path.join(root, file), 'utf8');

/** Staged, unstaged and untracked changes the task branch does not touch. */
function dirty(root: string): void {
  fs.writeFileSync(path.join(root, 'notes.txt'), 'staged\n');
  run(root, ['add', 'notes.txt']);
  fs.writeFileSync(path.join(root, 'notes.txt'), 'staged then edited\n');
  fs.writeFileSync(path.join(root, 'scratch.txt'), 'untracked\n');
}

function expectDirtyKept(root: string): void {
  expect(read(root, 'notes.txt')).toBe('staged then edited\n');
  expect(read(root, 'scratch.txt')).toBe('untracked\n');
  expect(run(root, ['diff', '--cached', '--name-only']).trim()).toBe('notes.txt');
  expect(run(root, ['stash', 'list'])).toBe('');
}

it('still refuses a dirty base checkout unless allowed', async () => {
  const { root, worktree } = repo();
  dirty(root);
  await expect(mergeTask(root, 'task/a', false, null, false, 'main', worktree)).rejects.toThrow(
    `${root} has uncommitted changes: notes.txt, scratch.txt. Commit or stash them before merging.`,
  );
  expectDirtyKept(root);
});

it('merges into a dirty base checkout and puts the changes back', async () => {
  const { root, worktree } = repo();
  dirty(root);
  const result = await mergeTask(
    root,
    'task/a',
    false,
    null,
    false,
    'main',
    worktree,
    undefined,
    true,
  );
  expect(result.warning).toBeUndefined();
  expect(read(root, 'feature.txt')).toBe('work\n');
  expect(() => run(root, ['merge-base', '--is-ancestor', 'task/a', 'main'])).not.toThrow();
  expectDirtyKept(root);
});

it('squash merges into a dirty base checkout and puts the changes back', async () => {
  const { root, worktree } = repo();
  dirty(root);
  await mergeTask(root, 'task/a', true, 'Squash', false, 'main', worktree, undefined, true);
  expect(run(root, ['log', '-1', '--format=%s']).trim()).toBe('Squash');
  expect(run(root, ['show', '--name-only', '--format=', 'HEAD']).trim().split('\n').sort()).toEqual(
    ['README.md', 'feature.txt'],
  );
  expectDirtyKept(root);
});

it('keeps the changes when the merge fails', async () => {
  const { root, worktree } = repo();
  // Main moves README.md the other way: the merge conflicts and is aborted.
  fs.writeFileSync(path.join(root, 'README.md'), 'hello from main\n');
  run(root, ['commit', '-am', 'main edit']);
  dirty(root);
  const head = run(root, ['rev-parse', 'HEAD']);
  await expect(
    mergeTask(root, 'task/a', false, null, false, 'main', worktree, undefined, true),
  ).rejects.toThrow('Merge stopped on conflicts in README.md; nothing was merged.');
  expect(run(root, ['rev-parse', 'HEAD'])).toBe(head);
  expectDirtyKept(root);
});

it('refuses when the uncommitted changes touch files the merge changes', async () => {
  const { root, worktree } = repo();
  fs.writeFileSync(path.join(root, 'README.md'), 'local edit\n');
  const head = run(root, ['rev-parse', 'HEAD']);
  await expect(
    mergeTask(root, 'task/a', false, null, false, 'main', worktree, undefined, true),
  ).rejects.toThrow(/README\.md/);
  expect(run(root, ['rev-parse', 'HEAD'])).toBe(head);
  expect(read(root, 'README.md')).toBe('local edit\n');
  expect(run(root, ['stash', 'list'])).toBe('');
});

it.each([false, true])(
  'leaves a file alone that git refuses to merge over (squash: %s)',
  async (squash) => {
    const { root, worktree } = repo();
    run(root, ['checkout', '-q', '-b', 'dev']);
    // It comes with the switch to the base, just as the task has committed it.
    const lines = [
      '#!/bin/sh',
      '[ "$(git branch --show-current)" = dev ] || echo work > feature.txt',
    ];
    fs.writeFileSync(path.join(root, '.git/hooks/post-checkout'), `${lines.join('\n')}\n`, {
      mode: 0o755,
    });
    await expect(
      mergeTask(root, 'task/a', squash, 'Squash', false, 'main', worktree),
    ).rejects.toThrow(/would be overwritten by merge:\s+feature\.txt/);
    expect(run(root, ['branch', '--show-current']).trim()).toBe('dev');
    expect(read(root, 'feature.txt')).toBe('work\n');
  },
);

describe('with something in place of a committed file', () => {
  /** Has git list no deleted file. */
  function stageRename(root: string): void {
    fs.writeFileSync(path.join(root, 'old-notes.txt'), 'notes\n');
    run(root, ['add', 'old-notes.txt']);
    run(root, ['rm', '-q', '--cached', 'notes.txt']);
    expect(run(root, ['status', '--porcelain'])).toBe('R  notes.txt -> old-notes.txt\n');
  }

  /** A checkout where the folder `notes.txt` has replaced the file, with `today.log` in it. */
  function withFolder(): { root: string; worktree: string; today: string } {
    const { root, worktree } = repo();
    fs.appendFileSync(path.join(root, '.git', 'info', 'exclude'), '*.log\n');
    fs.rmSync(path.join(root, 'notes.txt'));
    fs.mkdirSync(path.join(root, 'notes.txt'));
    const today = path.join('notes.txt', 'today.log');
    fs.writeFileSync(path.join(root, today), 'today\n');
    return { root, worktree, today };
  }
  const merge = (root: string, worktree: string, squash: boolean) =>
    mergeTask(root, 'task/a', squash, 'Squash', false, 'main', worktree, undefined, true);

  /** Has the folder hold nothing but a repository, which is staged. */
  function stageRepository(root: string): void {
    const inside = path.join(root, 'notes.txt', 'lib');
    fs.mkdirSync(inside);
    initIn(inside);
    run(root, ['add', '-A', '-f', 'notes.txt']);
    expect(run(root, ['ls-files', '--others', 'notes.txt'])).toBe('');
  }

  it.each<[string, boolean, (root: string) => void]>([
    ['an ignored file in a folder', false, () => {}],
    ['an ignored file in a folder', true, () => {}],
    ['an ignored file in a folder where the file was renamed', false, stageRename],
    ['a repository', false, (root) => initIn(path.join(root, 'notes.txt'))],
    ['a repository', true, (root) => initIn(path.join(root, 'notes.txt'))],
    // Git does not list it, and stashes nothing of it.
    ['a repository without a commit', false, (root) => run(path.join(root, 'notes.txt'), ['init'])],
    ['a repository in a staged folder', false, stageRepository],
  ])('refuses to delete %s (squash: %s)', async (_, squash, prepare) => {
    const { root, worktree, today } = withFolder();
    prepare(root);
    await expect(merge(root, worktree, squash)).rejects.toThrow(
      `Commit or move notes.txt in ${root} first: the last commit has something else in its ` +
        'place, and Git would delete it when it sets your changes aside.',
    );
    expect(read(root, today)).toBe('today\n');
    expect(run(root, ['stash', 'list'])).toBe('');
    expect(run(root, ['log', '-1', '--format=%s', 'main']).trim()).toBe('initial');
  });

  it('puts it back when git can stash it, as it is staged', async () => {
    const { root, worktree, today } = withFolder();
    run(root, ['add', '-A', '-f', 'notes.txt']);
    await merge(root, worktree, false);
    expect(read(root, today)).toBe('today\n');
    expect(run(root, ['stash', 'list'])).toBe('');
    expect(run(root, ['merge-base', '--is-ancestor', 'task/a', 'main'])).toBe('');
  });

  it('does not mind an empty folder', async () => {
    const { root, worktree, today } = withFolder();
    fs.rmSync(path.join(root, today));
    await merge(root, worktree, false);
    expect(run(root, ['merge-base', '--is-ancestor', 'task/a', 'main'])).toBe('');
  });
});

describe('with edits that git was told not to look for', () => {
  /** A checkout like that, as people keep local settings. */
  function withHiddenEdit(): { root: string; worktree: string } {
    const { root, worktree } = repo();
    run(root, ['update-index', '--assume-unchanged', 'notes.txt']);
    fs.writeFileSync(path.join(root, 'notes.txt'), 'my own settings\n');
    return { root, worktree };
  }
  const merge = (root: string, worktree: string, squash: boolean) =>
    mergeTask(root, 'task/a', squash, 'Squash', false, 'main', worktree, undefined, true);
  const BY_NAME =
    'Commit it by name, or move your edits first: Git was told to take that file as unchanged ' +
    '(git update-index --assume-unchanged), so `git status` and `git commit -a` leave them out.';
  const NOT_SKIPPED =
    'Commit or move them first, after `git update-index --no-skip-worktree <file>`: Git was told ' +
    'to skip that file, so `git status` and `git commit` leave them out.';

  /** Checks that they are as they were, and that git still does not look for them. */
  function expectHidden(root: string): void {
    expect(read(root, 'notes.txt')).toBe('my own settings\n');
    expect(run(root, ['ls-files', '-v', 'notes.txt'])).toBe('h notes.txt\n');
    expect(run(root, ['stash', 'list'])).toBe('');
  }

  it.each([false, true])('keeps them as it stashes other changes (squash: %s)', async (squash) => {
    const { root, worktree } = withHiddenEdit();
    fs.writeFileSync(path.join(root, 'staged.txt'), 'staged\n');
    run(root, ['add', 'staged.txt']);
    // One that needs the local settings.
    const hook = '#!/bin/sh\ncp notes.txt .git/seen\n';
    const name = squash ? 'pre-commit' : 'post-merge';
    fs.mkdirSync(path.join(root, '.git', 'hooks'), { recursive: true });
    fs.writeFileSync(path.join(root, '.git', 'hooks', name), hook, { mode: 0o755 });

    const { warning } = await merge(root, worktree, squash);

    expect(warning).toBeUndefined();
    expect(read(root, 'feature.txt')).toBe('work\n');
    expect(read(root, path.join('.git', 'seen'))).toBe('my own settings\n');
    expect(run(root, ['status', '--porcelain'])).toBe('A  staged.txt\n');
    expectHidden(root);
  });

  /** Moves the base on, and has the task add a file whose name is too long for any disk. */
  function makeUnwritable(root: string, worktree: string): void {
    const commitBase = (text: string) => {
      fs.writeFileSync(path.join(root, 'base.txt'), text);
      run(root, ['add', 'base.txt']);
      run(root, ['commit', '-m', 'base moved on']);
    };
    commitBase('one\n');
    // A task that holds merge commits is not rebased.
    run(worktree, ['merge', '--no-edit', 'main']);
    commitBase('two\n');
    const blob = run(worktree, ['rev-parse', 'HEAD:feature.txt']).trim();
    run(worktree, ['update-index', '--add', '--cacheinfo', `100644,${blob},${'x'.repeat(300)}`]);
    run(worktree, ['commit', '-m', 'long name']);
  }

  // From 2.38 on, git resets the whole checkout then.
  it.each([
    ['merge', false, false],
    ['merge', false, true],
    ['squash', true, false],
    ['squash', true, true],
  ])('keeps them when git fails at a %s (%s, other changes: %s)', async (_, squash, others) => {
    const { root, worktree } = withHiddenEdit();
    makeUnwritable(root, worktree);
    if (others) fs.writeFileSync(path.join(root, 'staged.txt'), 'staged\n');
    run(root, ['add', '.']);
    const before = run(root, ['status', '--porcelain']);

    await expect(merge(root, worktree, squash)).rejects.toThrow('File name too long');

    expect(run(root, ['log', '-1', '--format=%s', 'main']).trim()).toBe('base moved on');
    expect(run(root, ['status', '--porcelain'])).toBe(before);
    expectHidden(root);
  });

  it('keeps a folder that someone has put in place of such a file', async () => {
    const { root, worktree } = withHiddenEdit();
    fs.rmSync(path.join(root, 'notes.txt'));
    fs.mkdirSync(path.join(root, 'notes.txt', 'deep'), { recursive: true });
    fs.writeFileSync(path.join(root, 'notes.txt', 'deep', 'mine.txt'), 'mine\n');
    fs.writeFileSync(path.join(root, 'staged.txt'), 'staged\n');
    run(root, ['add', 'staged.txt']);

    const { warning } = await merge(root, worktree, false);

    expect(warning).toBeUndefined();
    expect(read(root, path.join('notes.txt', 'deep', 'mine.txt'))).toBe('mine\n');
    expect(run(root, ['status', '--porcelain', '-uall'])).toBe(
      'A  staged.txt\n?? notes.txt/deep/mine.txt\n',
    );
    expect(run(root, ['stash', 'list'])).toBe('');
  });

  it('leaves alone what someone does to such a file meanwhile', async () => {
    const { root, worktree } = withHiddenEdit();
    fs.writeFileSync(path.join(root, 'staged.txt'), 'staged\n');
    run(root, ['add', 'staged.txt']);
    fs.mkdirSync(path.join(root, '.git', 'hooks'), { recursive: true });
    const hook = '#!/bin/sh\necho "my newest settings" > notes.txt\n';
    fs.writeFileSync(path.join(root, '.git', 'hooks', 'post-merge'), hook, { mode: 0o755 });

    const { warning } = await merge(root, worktree, false);

    expect(warning).toBeUndefined();
    expect(read(root, 'notes.txt')).toBe('my newest settings\n');
    expect(run(root, ['status', '--porcelain'])).toBe('A  staged.txt\n');
  });

  it('merges when there is nothing else to stash', async () => {
    const { root, worktree } = withHiddenEdit();
    // The app sets the board's edits aside by itself, and new files and submodules stay.
    fs.writeFileSync(path.join(root, 'KANBAN.md'), '# Board\n');
    fs.mkdirSync(path.join(root, 'lib'));
    initIn(path.join(root, 'lib'));
    run(root, ['add', 'KANBAN.md', 'lib']);
    run(root, ['commit', '-m', 'board']);
    initIn(path.join(root, 'lib'));
    fs.appendFileSync(path.join(root, 'KANBAN.md'), 'a card\n');
    fs.writeFileSync(path.join(root, 'scratch.txt'), 'untracked\n');
    const before = run(root, ['status', '--porcelain']);
    expect(before).toBe(' M KANBAN.md\n M lib\n?? scratch.txt\n');

    await merge(root, worktree, false);

    expect(read(root, 'feature.txt')).toBe('work\n');
    expect(read(root, 'notes.txt')).toBe('my own settings\n');
    expect(run(root, ['status', '--porcelain'])).toBe(before);
  });

  it.each([
    ['merge', false, 'README.md'],
    ['squash', true, 'README.md'],
    // Renamed there, it is this file that git writes.
    ['merge', false, 'moved.md'],
  ])('refuses a %s that changes such a file (squash: %s, %s)', async (_, squash, file) => {
    const { root, worktree } = withHiddenEdit();
    if (file !== 'README.md') run(root, ['mv', 'README.md', file]);
    fs.writeFileSync(path.join(root, 'base.txt'), 'moved on\n');
    run(root, ['add', '.']);
    run(root, ['commit', '-m', 'base moved on']);
    run(root, ['update-index', '--assume-unchanged', file]);
    fs.appendFileSync(path.join(root, file), 'my own line\n');

    await expect(merge(root, worktree, squash)).rejects.toThrow(
      `This merge may have to write ${file} in ${root}, but you have edits there. ${BY_NAME}`,
    );
    expect(read(root, file)).toBe('hello\nmy own line\n');
    expect(run(root, ['log', '-1', '--format=%s', 'main']).trim()).toBe('base moved on');
    expectHidden(root);

    // As it says.
    run(root, ['commit', '-m', 'my own line', file]);
    await expect(merge(root, worktree, squash)).rejects.toThrow('stopped on conflicts');
    expectHidden(root);
  });

  it('refuses one that changes a file whose place a folder has taken', async () => {
    const { root, worktree } = repo();
    run(root, ['update-index', '--assume-unchanged', 'README.md']);
    fs.rmSync(path.join(root, 'README.md'));
    fs.mkdirSync(path.join(root, 'README.md'));
    fs.writeFileSync(path.join(root, 'README.md', 'mine.txt'), 'mine\n');
    await expect(merge(root, worktree, false)).rejects.toThrow(
      `This merge may have to write README.md in ${root}, but you have edits there.`,
    );
    expect(read(root, path.join('README.md', 'mine.txt'))).toBe('mine\n');
  });

  // Git leaves our version of the file then. Since 2.34 it writes that by force.
  it.each([
    ['is deleted there', false, '--assume-unchanged'],
    ['is deleted there', true, '--assume-unchanged'],
    ['is binary', false, '--assume-unchanged'],
    ['is binary', true, '--skip-worktree'],
  ])(
    'refuses one that conflicts in a file that %s (squash: %s, %s)',
    async (what, squash, flag) => {
      const { root, worktree } = repo();
      const binary = what === 'is binary' ? '\0' : '';
      if (binary) {
        fs.writeFileSync(path.join(worktree, 'notes.txt'), `${binary}of the task\n`);
        run(worktree, ['commit', '-am', 'other notes']);
      } else {
        run(worktree, ['rm', '-q', 'notes.txt']);
        run(worktree, ['commit', '-m', 'no notes']);
      }
      fs.writeFileSync(path.join(root, 'notes.txt'), `${binary}of the base\n`);
      run(root, ['commit', '-am', 'base moved on']);
      run(root, ['update-index', flag, 'notes.txt']);
      fs.writeFileSync(path.join(root, 'notes.txt'), `${binary}my own\n`);
      const before = run(root, ['ls-files', '-v']);

      await expect(merge(root, worktree, squash)).rejects.toThrow(
        `This merge may have to write notes.txt in ${root}, but you have edits there. ` +
          (flag === '--skip-worktree' ? NOT_SKIPPED : BY_NAME),
      );
      expect(read(root, 'notes.txt')).toBe(`${binary}my own\n`);
      expect(run(root, ['ls-files', '-v'])).toBe(before);

      // As it says.
      if (flag === '--skip-worktree')
        run(root, ['update-index', '--no-skip-worktree', 'notes.txt']);
      run(root, ['commit', '-m', 'my own notes', 'notes.txt']);
      await expect(merge(root, worktree, squash)).rejects.toThrow('stopped on conflicts');
      expect(read(root, 'notes.txt')).toBe(`${binary}my own\n`);
    },
  );

  // The app has git merge in memory first, which goes by the attributes that are there then.
  it.each([
    ['of the branch that is checked out', true],
    ['that are not committed', false],
  ])('refuses one that conflicts without the attributes %s', async (_, committed) => {
    const { root, worktree } = repo();
    for (const dir of [root, worktree]) {
      // Git does not merge what is binary.
      fs.writeFileSync(path.join(dir, 'notes.txt'), `\0${dir}\n`);
      run(dir, ['commit', '-am', 'other notes']);
    }
    run(root, ['config', 'merge.ours.driver', 'true']);
    if (committed) run(root, ['checkout', '-b', 'dev']);
    fs.writeFileSync(path.join(root, '.gitattributes'), 'notes.txt merge=ours\n');
    run(root, ['add', '.gitattributes']);
    if (committed) run(root, ['commit', '-m', 'keep our notes']);
    run(root, ['update-index', '--assume-unchanged', 'notes.txt']);
    fs.writeFileSync(path.join(root, 'notes.txt'), 'my own settings\n');

    await expect(merge(root, worktree, false)).rejects.toThrow(
      `This merge may have to write notes.txt in ${root}, but you have edits there. ${BY_NAME}`,
    );
    expectHidden(root);
  });

  // Git takes what one side does in a folder to the name that the other has given it.
  it.each([
    ['the task has', 'lib/mine.txt'],
    ['the checkout has', 'src/mine.txt'],
  ])('refuses one that may write such a file as %s renamed its folder', async (who, file) => {
    const { root, worktree } = repo();
    fs.mkdirSync(path.join(root, 'lib'));
    fs.writeFileSync(path.join(root, 'lib', 'a.txt'), 'a\n');
    run(root, ['add', '.']);
    run(root, ['commit', '-m', 'lib']);
    run(worktree, ['merge', 'main']);
    if (who === 'the task has') run(worktree, ['mv', 'lib', 'src']);
    else {
      run(root, ['mv', 'lib', 'src']);
      fs.writeFileSync(path.join(worktree, 'lib', 'mine.txt'), 'of the task\n');
    }
    fs.writeFileSync(path.join(root, file), 'of the base\n');
    for (const dir of [root, worktree]) {
      run(dir, ['add', '.']);
      run(dir, ['commit', '-m', 'folders']);
    }
    // Without these, a newer git can tell what it is going to write.
    fs.writeFileSync(path.join(root, '.gitattributes'), '*.md merge=union\n');
    run(root, ['add', '.gitattributes']);
    run(root, ['update-index', '--assume-unchanged', file]);
    fs.writeFileSync(path.join(root, file), 'my own\n');

    await expect(merge(root, worktree, false)).rejects.toThrow(
      `This merge may have to write ${file} in ${root}, but you have edits there. ${BY_NAME}`,
    );
    expect(read(root, file)).toBe('my own\n');
  });

  it('does not mind attributes that change when the task does not come near the file', async () => {
    const { root, worktree } = repo();
    fs.writeFileSync(path.join(root, 'later.txt'), 'later\n');
    fs.writeFileSync(path.join(root, '.gitattributes'), '*.md merge=union\n');
    run(root, ['add', 'later.txt']);
    run(root, ['commit', '-m', 'later']);
    run(root, ['add', '.gitattributes']);
    run(root, ['update-index', '--assume-unchanged', 'later.txt']);
    fs.writeFileSync(path.join(root, 'later.txt'), 'my own\n');

    await merge(root, worktree, false);

    expect(read(root, 'feature.txt')).toBe('work\n');
    expect(read(root, 'later.txt')).toBe('my own\n');
    expect(run(root, ['status', '--porcelain'])).toBe('A  .gitattributes\n');
  });

  it('leaves alone what git was told to skip', async () => {
    const { root, worktree } = repo();
    run(root, ['update-index', '--skip-worktree', 'notes.txt']);
    fs.writeFileSync(path.join(root, 'notes.txt'), 'my own settings\n');
    fs.writeFileSync(path.join(root, 'staged.txt'), 'staged\n');
    run(root, ['add', 'staged.txt']);

    await merge(root, worktree, false);

    expect(read(root, 'feature.txt')).toBe('work\n');
    expect(read(root, 'notes.txt')).toBe('my own settings\n');
    // The user's own flag stays.
    expect(run(root, ['ls-files', '-v', 'notes.txt'])).toBe('S notes.txt\n');
    expect(run(root, ['status', '--porcelain'])).toBe('A  staged.txt\n');
    expect(run(root, ['stash', 'list'])).toBe('');
  });

  it('refuses when git has to write such a file on the way to the base', async () => {
    const { root, worktree } = withHiddenEdit();
    // The task's own changes do not come near it.
    run(root, ['checkout', '-b', 'dev']);
    run(root, ['commit', '-m', 'the settings of dev', 'notes.txt']);
    run(root, ['update-index', '--assume-unchanged', 'notes.txt']);
    fs.writeFileSync(path.join(root, 'notes.txt'), 'my own on dev\n');

    await expect(merge(root, worktree, false)).rejects.toThrow(
      `This merge may have to write notes.txt in ${root}, but you have edits there. ${BY_NAME}`,
    );
    expect(run(root, ['branch', '--show-current'])).toBe('dev\n');
    expect(read(root, 'notes.txt')).toBe('my own on dev\n');
    expect(run(root, ['log', '-1', '--format=%s', 'main'])).toBe('initial\n');
  });

  // Git could not set such a file aside.
  it.each([
    ['--assume-unchanged', 'h', BY_NAME],
    ['--skip-worktree', 'S', NOT_SKIPPED],
  ])('refuses to stash edits on top of what is staged (%s)', async (flag, letter, advice) => {
    const { root, worktree } = repo();
    fs.writeFileSync(path.join(root, 'notes.txt'), 'staged\n');
    run(root, ['add', 'notes.txt']);
    run(root, ['update-index', flag, 'notes.txt']);
    fs.writeFileSync(path.join(root, 'notes.txt'), 'my own settings\n');

    await expect(merge(root, worktree, false)).rejects.toThrow(
      `Git cannot set aside staged changes to notes.txt in ${root} with later edits on top. ${advice}`,
    );
    expect(run(root, ['status', '--porcelain'])).toBe('M  notes.txt\n');
    expect(read(root, 'notes.txt')).toBe('my own settings\n');
    expect(run(root, ['ls-files', '-v', 'notes.txt'])).toBe(`${letter} notes.txt\n`);
    expect(run(root, ['stash', 'list'])).toBe('');

    if (letter === 'S') run(root, ['update-index', '--no-skip-worktree', 'notes.txt']);
    run(root, ['commit', '-m', 'my settings', 'notes.txt']);
    await merge(root, worktree, false);
    expect(run(root, ['show', 'main:notes.txt'])).toBe('my own settings\n');
  });

  it('refuses in a sparse checkout, where git cannot be told to skip a file', async () => {
    const { root, worktree } = withHiddenEdit();
    run(root, ['config', 'core.sparseCheckout', 'true']);
    fs.mkdirSync(path.join(root, '.git', 'info'), { recursive: true });
    fs.writeFileSync(path.join(root, '.git', 'info', 'sparse-checkout'), '/*\n');
    await expect(merge(root, worktree, false)).rejects.toThrow(
      `Git can erase your edits to notes.txt when a merge stops in ${root}, a sparse checkout. ${BY_NAME}`,
    );
    expectHidden(root);
  });

  it('does not take a file for edited that is as git has written it', async () => {
    const { root, worktree } = repo();
    const plan = path.join(root, 'plan.txt');
    fs.writeFileSync(plan, 'one\r\n');
    run(root, ['add', '.']);
    run(root, ['commit', '-m', 'plan']);
    // Git looks into a file that is as new as its index.
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(plan, old, old);
    run(root, ['update-index', '--refresh']);
    run(root, ['update-index', '--assume-unchanged', 'plan.txt']);
    // From here on, git would store it with other line endings.
    fs.writeFileSync(path.join(root, '.gitattributes'), '*.txt text\n');
    run(root, ['add', '.gitattributes']);
    run(root, ['commit', '-m', 'attributes']);
    run(worktree, ['merge', '--no-edit', 'main']);
    fs.appendFileSync(path.join(worktree, 'plan.txt'), 'two\n');
    run(worktree, ['commit', '-am', 'more of the plan']);

    await merge(root, worktree, false);

    expect(read(root, 'plan.txt')).toBe('one\ntwo\n');
  });

  it('finds them where git flags every file', async () => {
    const { root, worktree } = repo();
    run(root, ['config', 'core.ignoreStat', 'true']);
    fs.writeFileSync(path.join(root, 'staged.txt'), 'staged\n');
    run(root, ['add', '.']);
    run(root, ['update-index', '--assume-unchanged', 'notes.txt', 'README.md']);
    // As long as the committed one.
    fs.writeFileSync(path.join(root, 'notes.txt'), 'NOTES\n');

    await merge(root, worktree, false);

    expect(read(root, 'feature.txt')).toBe('work\n');
    expect(read(root, 'notes.txt')).toBe('NOTES\n');
    expect(run(root, ['ls-files', '-v', 'notes.txt'])).toBe('h notes.txt\n');
    expect(run(root, ['stash', 'list'])).toBe('');
  });

  it('does not mind what is staged, which git does put back', async () => {
    const { root, worktree } = repo();
    // Git flags every file that it writes or adds.
    run(root, ['config', 'core.ignoreStat', 'true']);
    fs.writeFileSync(path.join(root, 'staged.txt'), 'staged\n');
    fs.writeFileSync(path.join(root, 'notes.txt'), 'staged too\n');
    run(root, ['add', '.']);
    expect(run(root, ['ls-files', '-v', 'notes.txt'])).toBe('h notes.txt\n');

    await merge(root, worktree, false);

    expect(read(root, 'feature.txt')).toBe('work\n');
    expect(read(root, 'staged.txt')).toBe('staged\n');
    expect(read(root, 'notes.txt')).toBe('staged too\n');
    expect(run(root, ['diff', '--cached', '--name-only'])).toBe('notes.txt\nstaged.txt\n');
    expect(run(root, ['stash', 'list'])).toBe('');
  });

  it('does not mind such a file without edits', async () => {
    const { root, worktree } = withHiddenEdit();
    fs.writeFileSync(path.join(root, 'notes.txt'), 'notes\n');
    fs.writeFileSync(path.join(root, 'staged.txt'), 'staged\n');
    run(root, ['add', 'staged.txt']);
    await merge(root, worktree, false);
    expect(read(root, 'feature.txt')).toBe('work\n');
    expect(run(root, ['status', '--porcelain'])).toBe('A  staged.txt\n');
  });
});

it('names new files of which the index has only the name, as git cannot stash then', async () => {
  const { root, worktree } = repo();
  fs.writeFileSync(path.join(root, 'plan.txt'), 'plan\n');
  run(root, ['add', '--intent-to-add', 'plan.txt']);
  await expect(
    mergeTask(root, 'task/a', false, null, false, 'main', worktree, undefined, true),
  ).rejects.toThrow(
    `Stage or unstage plan.txt in ${root} first: the index has no more than its name ` +
      '(git add --intent-to-add), and Git cannot set your changes aside like that.',
  );
  expect(read(root, 'plan.txt')).toBe('plan\n');
  expect(run(root, ['status', '--porcelain'])).toBe(' A plan.txt\n');

  // A committed one, taken out of the index first.
  run(root, ['reset', '-q', '--', 'plan.txt']);
  run(root, ['rm', '-q', '--cached', 'notes.txt']);
  run(root, ['add', '--intent-to-add', 'notes.txt']);
  await expect(mergeSettingAside(root, worktree)).rejects.toThrow('Stage or unstage notes.txt in');
  expect(read(root, 'notes.txt')).toBe('notes\n');
});

describe('with edits to a file outside a sparse checkout', () => {
  /** Git leaves a file with edits where it is, although it is no longer wanted there. */
  function leaveOut(root: string): string {
    fs.writeFileSync(path.join(root, 'notes.txt'), 'edited\n');
    run(root, ['config', 'core.sparseCheckout', 'true']);
    fs.mkdirSync(path.join(root, '.git', 'info'), { recursive: true });
    fs.writeFileSync(path.join(root, '.git', 'info', 'sparse-checkout'), '/*\n!/notes.txt\n');
    run(root, ['sparse-checkout', 'reapply']);
    fs.writeFileSync(path.join(root, 'staged.txt'), 'staged\n');
    run(root, ['add', 'staged.txt']);
    return run(root, ['status', '--porcelain']);
  }

  it.each([
    [' M', 'notes\n'],
    ['MM', 'staged\n'],
  ])('puts them back (%s)', async (state, staged) => {
    const { root, worktree } = repo();
    fs.writeFileSync(path.join(root, 'notes.txt'), staged);
    run(root, ['add', 'notes.txt']);
    const before = leaveOut(root);
    expect(before).toBe(`${state} notes.txt\nA  staged.txt\n`);

    const { warning } = await mergeSettingAside(root, worktree);

    expect(warning).toBeUndefined();
    expect(read(root, 'feature.txt')).toBe('work\n');
    expect(read(root, 'notes.txt')).toBe('edited\n');
    expect(run(root, ['show', ':notes.txt'])).toBe(staged);
    expect(run(root, ['status', '--porcelain'])).toBe(before);
    expect(run(root, ['stash', 'list'])).toBe('');
  });

  it('does not lose them once the file is out of the index', async () => {
    const { root, worktree } = repo();
    run(root, ['rm', '-q', '--cached', 'notes.txt']);
    const before = leaveOut(root);
    expect(before).toBe('D  notes.txt\nA  staged.txt\n?? notes.txt\n');

    const { warning } = await mergeSettingAside(root, worktree);

    // Git before 2.35 puts them back without this file, and does not say so. A newer one cannot.
    if (warning) expect(warning).toContain('they are saved in the stash');
    else expect(run(root, ['status', '--porcelain'])).toBe(before);
    expect(warning ? run(root, ['show', 'stash@{0}:notes.txt']) : read(root, 'notes.txt')).toBe(
      'edited\n',
    );
  });
});

it.each([
  ['merge', false],
  ['squash', true],
])('leaves files out of a sparse checkout when a %s stops', async (_, squash) => {
  const { root, worktree } = repo();
  fs.mkdirSync(path.join(root, 'docs'));
  for (const file of ['changed', 'deleted']) fs.writeFileSync(path.join(root, 'docs', file), 'a\n');
  run(root, ['add', '.']);
  run(root, ['commit', '-m', 'docs']);
  run(worktree, ['rebase', '-q', 'main']);
  fs.writeFileSync(path.join(worktree, 'docs', 'changed'), 'b\n');
  fs.rmSync(path.join(worktree, 'docs', 'deleted'));
  fs.writeFileSync(path.join(worktree, 'docs', 'added'), 'b\n');
  run(worktree, ['add', '.']);
  run(worktree, ['commit', '-m', 'more docs']);
  fs.writeFileSync(path.join(root, 'README.md'), 'hello from main\n');
  run(root, ['commit', '-am', 'main edit']);
  run(root, ['sparse-checkout', 'set', '--no-cone', '/*', '!/docs/']);
  const listed = () => [run(root, ['ls-files', '-v']), fs.readdirSync(root).sort()];
  const before = listed();
  expect(before[1]).not.toContain('docs');

  await expect(mergeTask(root, 'task/a', squash, null, false, 'main', worktree)).rejects.toThrow(
    'stopped on conflicts in README.md',
  );

  expect(listed()).toEqual(before);
  expect(run(root, ['status', '--porcelain'])).toBe('');
});

it.each([
  ['merge', false],
  ['squash', true],
])('has git still skip a file that it was told to when a %s stops', async (_, squash) => {
  const { root, worktree } = repo();
  fs.writeFileSync(path.join(worktree, 'notes.txt'), 'of the task\n');
  run(worktree, ['commit', '-am', 'notes']);
  fs.writeFileSync(path.join(root, 'README.md'), 'hello from main\n');
  run(root, ['commit', '-am', 'main edit']);
  // As it is now, for edits to come.
  run(root, ['update-index', '--skip-worktree', 'notes.txt']);

  await expect(mergeTask(root, 'task/a', squash, null, false, 'main', worktree)).rejects.toThrow(
    'stopped on conflicts in README.md',
  );

  expect(read(root, 'notes.txt')).toBe('notes\n');
  expect(run(root, ['ls-files', '-v', 'notes.txt'])).toBe('S notes.txt\n');
  expect(run(root, ['status', '--porcelain'])).toBe('');
});

// Windows has no room for such long paths.
it.skipIf(process.platform === 'win32')('merges with any number of new files', async () => {
  const { root, worktree } = repo();
  // More than a megabyte of names, although macOS takes no path of more than 1,024 characters.
  const folder = path.join(root, ...Array.from({ length: 4 }, () => 'x'.repeat(200)));
  fs.mkdirSync(folder, { recursive: true });
  for (let i = 0; i < 1400; i++) fs.writeFileSync(path.join(folder, `${i}.txt`), '');
  const { target_uncommitted: uncommitted } = await checkMergeStatus(worktree, 'main', root);
  expect(uncommitted?.overlap).toEqual([]);

  await mergeTask(root, 'task/a', false, null, false, 'main', worktree, undefined, true);
  expect(read(root, 'feature.txt')).toBe('work\n');
});

it('reports the base checkout changes and those the merge touches', async () => {
  const { root, worktree } = repo();
  dirty(root);
  fs.writeFileSync(path.join(root, 'README.md'), 'local edit\n');
  const status = await checkMergeStatus(worktree, 'main', root);
  expect(status.target_uncommitted).toEqual({
    path: root,
    files: ['README.md', 'notes.txt', 'scratch.txt'],
    overlap: ['README.md'],
  });
});

it('says when a Docker agent can write the base checkout, whose changes stay unstashed', async () => {
  const { root, worktree } = repo();
  dirty(root);
  loadSandboxedWorktrees(path.join(base, 'sandboxed-worktrees.json'), null);
  markSandboxedCheckout(root);
  onTestFinished(() => forgetSandboxedWorktree(root));
  const status = await checkMergeStatus(worktree, 'main', root);
  expect(status.target_uncommitted).toEqual({
    path: root,
    files: ['notes.txt', 'scratch.txt'],
    overlap: [],
    blocked: 'docker',
  });
});

/** Leaves `operation` in the base checkout stopped on a conflict in notes.txt. */
function stopOnConflict(root: string, operation: string): void {
  run(root, ['checkout', '-b', 'other']);
  fs.writeFileSync(path.join(root, 'notes.txt'), 'theirs\n');
  run(root, ['commit', '-am', 'theirs']);
  run(root, ['checkout', 'main']);
  fs.writeFileSync(path.join(root, 'notes.txt'), 'ours\n');
  run(root, ['commit', '-am', 'ours']);
  expect(() => run(root, [operation, 'other'])).toThrow();
}

const mergeSettingAside = (root: string, worktree: string) =>
  mergeTask(root, 'task/a', false, null, false, 'main', worktree, undefined, true);

it.each([
  ['merge', 'MERGE_HEAD'],
  ['cherry-pick', 'CHERRY_PICK_HEAD'],
  ['revert', 'REVERT_HEAD'],
  ['rebase', 'rebase-merge'],
])('leaves a %s the user has not finished alone', async (operation, state) => {
  const { root, worktree } = repo();
  stopOnConflict(root, operation);
  fs.writeFileSync(path.join(root, 'notes.txt'), 'resolved\n');
  run(root, ['add', 'notes.txt']);

  const status = await checkMergeStatus(worktree, 'main', root);
  expect(status.target_uncommitted).toEqual({
    path: root,
    files: ['notes.txt'],
    overlap: [],
    blocked: 'operation',
  });
  await expect(mergeSettingAside(root, worktree)).rejects.toThrow(
    `in progress in ${root}. Finish or abort it first.`,
  );
  expect(fs.existsSync(path.join(root, '.git', state))).toBe(true);
  expect(read(root, 'notes.txt')).toBe('resolved\n');
});

it('leaves an unfinished merge alone even when resolving it changed no file', async () => {
  const { root, worktree } = repo();
  stopOnConflict(root, 'merge');
  run(root, ['checkout', '--ours', 'notes.txt']);
  run(root, ['add', 'notes.txt']);
  expect(run(root, ['status', '--porcelain'])).toBe('');
  const status = await checkMergeStatus(worktree, 'main', root);
  expect(status.target_uncommitted).toEqual({
    path: root,
    files: [],
    overlap: [],
    blocked: 'operation',
  });
  await expect(mergeSettingAside(root, worktree)).rejects.toThrow('Finish or abort it first.');
  expect(fs.existsSync(path.join(root, '.git', 'MERGE_HEAD'))).toBe(true);
});

it('leaves conflicts from a stash alone: git cannot stash them again', async () => {
  const { root, worktree } = repo();
  fs.writeFileSync(path.join(root, 'notes.txt'), 'stashed\n');
  run(root, ['stash', 'push']);
  fs.writeFileSync(path.join(root, 'notes.txt'), 'committed\n');
  run(root, ['commit', '-am', 'notes']);
  expect(() => run(root, ['stash', 'pop'])).toThrow();
  const conflicted = read(root, 'notes.txt');

  const status = await checkMergeStatus(worktree, 'main', root);
  expect(status.target_uncommitted).toEqual({
    path: root,
    files: ['notes.txt'],
    overlap: [],
    blocked: 'conflicts',
  });
  await expect(mergeSettingAside(root, worktree)).rejects.toThrow(
    `${root} has unresolved conflicts. Resolve them first.`,
  );
  expect(read(root, 'notes.txt')).toBe(conflicted);
});

it('reports nothing for a clean base checkout', async () => {
  const { root, worktree } = repo();
  const status = await checkMergeStatus(worktree, 'main', root);
  expect(status.target_uncommitted).toBeUndefined();
});

it('sees overlap in paths git quotes', async () => {
  const { root, worktree } = repo();
  for (const name of ['my notes.txt', 'café.txt']) {
    fs.writeFileSync(path.join(worktree, name), 'task\n');
    fs.writeFileSync(path.join(root, name), 'local\n');
  }
  run(worktree, ['add', '.']);
  run(worktree, ['commit', '-m', 'quoted names']);
  const status = await checkMergeStatus(worktree, 'main', root);
  expect(status.target_uncommitted?.overlap.sort()).toEqual(['café.txt', 'my notes.txt']);
  await expect(
    mergeTask(root, 'task/a', false, null, false, 'main', worktree, undefined, true),
  ).rejects.toThrow(/my notes\.txt/);
});

it('returns a detached checkout to its commit with its changes', async () => {
  const { root, worktree } = repo();
  run(root, ['checkout', '--detach']);
  const head = run(root, ['rev-parse', 'HEAD']);
  dirty(root);
  await mergeTask(root, 'task/a', false, null, false, 'main', worktree, undefined, true);
  expect(() => run(root, ['symbolic-ref', '-q', 'HEAD'])).toThrow();
  expect(run(root, ['rev-parse', 'HEAD'])).toBe(head);
  expect(run(root, ['show', 'main:feature.txt'])).toBe('work\n');
  expectDirtyKept(root);
});

it.each([false, true])('merges into another name for a branch (squash: %s)', async (squash) => {
  const { root, worktree } = repo();
  run(root, ['branch', '-m', 'main', 'trunk']);
  run(root, ['symbolic-ref', 'refs/heads/main', 'refs/heads/trunk']);
  run(root, ['checkout', '-q', '-b', 'dev']);
  await mergeTask(root, 'task/a', squash, 'Squashed', false, 'main', worktree);
  expect(run(root, ['show', 'trunk:feature.txt'])).toBe('work\n');
  expect(run(root, ['branch', '--show-current']).trim()).toBe('dev');
});

it('refuses a base that is not a branch here, where no branch would have the merge', async () => {
  const { root, worktree } = repo();
  run(root, ['update-ref', 'refs/remotes/origin/main', 'main']);
  dirty(root);
  await expect(
    mergeTask(root, 'task/a', false, null, true, 'origin/main', worktree, undefined, true),
  ).rejects.toThrow(/^Nothing was merged: there is no local branch origin\/main\.$/);
  expectDirtyKept(root);
  expect(run(root, ['branch', '--show-current']).trim()).toBe('main');
});

it('says what a cleanup would lose, back on the branch the changes belong to', async () => {
  const { root, worktree } = repo();
  run(root, ['checkout', '-b', 'other']);
  dirty(root);
  fs.writeFileSync(path.join(worktree, 'unfinished.txt'), 'later\n');
  const result = await mergeTask(
    root,
    'task/a',
    true,
    'Squash',
    true,
    'main',
    worktree,
    undefined,
    true,
  );
  expect(result.kept).toEqual([
    'The worktree has 1 uncommitted changed file (unfinished.txt), a new file.',
  ]);
  expect(result.warning).toBeUndefined();
  expect(run(root, ['log', '-1', '--format=%s', 'main']).trim()).toBe('Squash');
  expect(run(root, ['symbolic-ref', '--short', 'HEAD']).trim()).toBe('other');
  expectDirtyKept(root);
});
