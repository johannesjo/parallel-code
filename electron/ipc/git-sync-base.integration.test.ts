import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  appendFileSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkMergeStatus, mergeBaseIntoTask, mergeTask, rebaseTask } from './git.js';
import { injectSubTaskPreamble, SUB_TASK_MODE_PREAMBLE } from '../mcp/preamble.js';

// Each case runs git dozens of times, on machines that may be busy.
vi.setConfig({ testTimeout: 60_000 });

const directories: string[] = [];
function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}
function commit(cwd: string, file: string, content: string): void {
  writeFileSync(join(cwd, file), content);
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-m', `${file}: ${content.trim()}`);
}
/** A repo whose `main` moved on after the `child` task branch was created. */
function fixture(childEdit: { file: string; content: string }) {
  const root = mkdtempSync(join(tmpdir(), 'sync-base-'));
  directories.push(root);
  git(root, 'init', '-b', 'main');
  git(root, 'config', 'user.email', 'test@example.test');
  git(root, 'config', 'user.name', 'Test');
  git(root, 'config', 'commit.gpgsign', 'false');
  appendFileSync(join(root, '.git/info/exclude'), '/.worktrees/\n');
  writeFileSync(join(root, 'settings.txt'), 'defaults\n');
  commit(root, 'base.txt', 'base\n');
  const child = join(root, '.worktrees/child');
  git(root, 'worktree', 'add', '-b', 'child', child);
  commit(child, childEdit.file, childEdit.content);
  commit(root, 'base.txt', 'main moved on\n');
  return { root, child };
}
afterEach(() => {
  vi.unstubAllEnvs();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe('mergeBaseIntoTask', () => {
  it('merges the base into the task branch and keeps the task commits', async () => {
    const { child } = fixture({ file: 'result.txt', content: 'task work\n' });
    const before = git(child, 'rev-parse', 'HEAD');

    await mergeBaseIntoTask(child, 'main');

    expect(() => git(child, 'merge-base', '--is-ancestor', 'main', 'HEAD')).not.toThrow();
    expect(() => git(child, 'merge-base', '--is-ancestor', before, 'HEAD')).not.toThrow();
    expect(git(child, 'status', '--porcelain')).toBe('');
  });

  it('aborts a conflicting merge and leaves the branch as it was', async () => {
    const { child } = fixture({ file: 'base.txt', content: 'task edit\n' });
    const before = git(child, 'rev-parse', 'HEAD');

    await expect(mergeBaseIntoTask(child, 'main')).rejects.toThrow(
      'Merge stopped on conflicts in base.txt and was undone; the branch is unchanged.',
    );

    expect(git(child, 'rev-parse', 'HEAD')).toBe(before);
    expect(git(child, 'status', '--porcelain')).toBe('');
    expect(existsSync(join(git(child, 'rev-parse', '--git-dir'), 'MERGE_HEAD'))).toBe(false);
  });

  it('names a conflicting file with accents as it is, not quoted', async () => {
    const { root, child } = fixture({ file: 'café.txt', content: 'task\n' });
    commit(root, 'café.txt', 'main\n');

    await expect(mergeBaseIntoTask(child, 'main')).rejects.toThrow(
      'Merge stopped on conflicts in café.txt and was undone; the branch is unchanged.',
    );
  });

  it('keeps uncommitted changes the base does not touch', async () => {
    const { child } = fixture({ file: 'result.txt', content: 'task work\n' });
    writeFileSync(join(child, 'result.txt'), 'still editing\n');

    await mergeBaseIntoTask(child, 'main');

    expect(() => git(child, 'merge-base', '--is-ancestor', 'main', 'HEAD')).not.toThrow();
    expect(readFileSync(join(child, 'result.txt'), 'utf8')).toBe('still editing\n');
    expect(git(child, 'stash', 'list')).toBe('');
  });
});

describe('a branch update while git is in the middle of something', () => {
  // Both end in an "--abort", which would take the agent's own operation with it.
  it.each([
    ['merge', 'MERGE_HEAD'],
    ['rebase', 'rebase-merge'],
  ])('leaves a %s that waits for its conflicts alone', async (operation, state) => {
    const { child } = fixture({ file: 'base.txt', content: 'child\n' });
    expect(() => git(child, operation, 'main')).toThrow();
    // Settled, but not finished: no file here is one the base changed any more.
    git(child, 'checkout', '--ours', 'base.txt');
    git(child, 'add', 'base.txt');
    const before = git(child, 'status');
    for (const update of [mergeBaseIntoTask, rebaseTask])
      await expect(update(child, 'main')).rejects.toThrow(
        `A merge, rebase, cherry-pick or revert is in progress in ${child}. Finish or abort it first.`,
      );
    expect(git(child, 'status')).toBe(before);
    expect(existsSync(join(git(child, 'rev-parse', '--git-dir'), state))).toBe(true);
  });
});

describe('rebaseTask', () => {
  it('keeps uncommitted changes the base does not touch', async () => {
    const { child } = fixture({ file: 'result.txt', content: 'task work\n' });
    writeFileSync(join(child, 'result.txt'), 'still editing\n');
    writeFileSync(join(child, 'new.txt'), 'untracked\n');

    await rebaseTask(child, 'main');

    expect(() => git(child, 'merge-base', '--is-ancestor', 'main', 'HEAD')).not.toThrow();
    expect(readFileSync(join(child, 'result.txt'), 'utf8')).toBe('still editing\n');
    expect(readFileSync(join(child, 'new.txt'), 'utf8')).toBe('untracked\n');
    expect(git(child, 'stash', 'list')).toBe('');
  });

  it('refuses when uncommitted changes touch files the base changed', async () => {
    const { child } = fixture({ file: 'result.txt', content: 'task work\n' });
    writeFileSync(join(child, 'base.txt'), 'local edit\n');
    const before = git(child, 'rev-parse', 'HEAD');

    await expect(rebaseTask(child, 'main')).rejects.toThrow(
      'Commit or stash your changes to base.txt first: main changed them too.',
    );

    expect(git(child, 'rev-parse', 'HEAD')).toBe(before);
    expect(readFileSync(join(child, 'base.txt'), 'utf8')).toBe('local edit\n');
  });

  /** Turns the file `result.txt` into a folder of that name, and `lib` the other way round. */
  function swapFileAndFolder(child: string): void {
    mkdirSync(join(child, 'lib'));
    commit(child, 'lib/one.txt', 'one\n');
    rmSync(join(child, 'result.txt'));
    mkdirSync(join(child, 'result.txt'));
    writeFileSync(join(child, 'result.txt/part.txt'), 'part\n');
    rmSync(join(child, 'lib'), { recursive: true });
    writeFileSync(join(child, 'lib'), 'all in one\n');
  }
  function expectSwapped(child: string): void {
    expect(readFileSync(join(child, 'result.txt/part.txt'), 'utf8')).toBe('part\n');
    expect(readFileSync(join(child, 'lib'), 'utf8')).toBe('all in one\n');
  }

  it.each([
    ['rebase', rebaseTask],
    ['merge', mergeBaseIntoTask],
  ])('refuses a %s where git would delete files instead of stashing them', async (_, update) => {
    const { child } = fixture({ file: 'result.txt', content: 'task work\n' });
    swapFileAndFolder(child);
    const before = git(child, 'rev-parse', 'HEAD');

    await expect(update(child, 'main')).rejects.toThrow(
      `Commit or move lib, result.txt in ${child} first: the last commit has something else in ` +
        'their place, and Git would delete them when it sets your changes aside.',
    );

    expect(git(child, 'rev-parse', 'HEAD')).toBe(before);
    expectSwapped(child);
  });

  /** Checks that git still takes the task's own settings as unchanged. */
  function expectHidden({ root, child }: { root: string; child: string }): void {
    expect(readFileSync(join(child, 'settings.txt'), 'utf8')).toBe('my own\n');
    expect(git(child, 'ls-files', '-v', 'settings.txt')).toBe('h settings.txt');
    expect(git(root, 'stash', 'list')).toBe('');
  }
  function hideSettings(child: string): void {
    git(child, 'update-index', '--assume-unchanged', 'settings.txt');
    writeFileSync(join(child, 'settings.txt'), 'my own\n');
  }

  it.each([
    ['rebase', false, rebaseTask],
    ['merge', false, mergeBaseIntoTask],
    // There, git does not skip a file because it was told to.
    ['rebase', true, rebaseTask],
  ])(
    'keeps edits that git was told not to look for when a %s stops (sparse checkout: %s)',
    async (_, sparse, update) => {
      const repo = fixture({ file: 'base.txt', content: 'task edit\n' });
      const { child } = repo;
      if (sparse) git(child, 'sparse-checkout', 'set', '--no-cone', '/*');
      hideSettings(child);
      writeFileSync(join(child, 'draft.txt'), 'staged\n');
      git(child, 'add', 'draft.txt');

      await expect(update(child, 'main')).rejects.toThrow('stopped on conflicts in base.txt');

      expect(readFileSync(join(child, 'base.txt'), 'utf8')).toBe('task edit\n');
      expect(git(child, 'status', '--porcelain')).toBe('A  draft.txt');
      expectHidden(repo);
    },
  );

  it.each([
    ['rebase', rebaseTask],
    ['merge', mergeBaseIntoTask],
  ])('leaves everything as it was when git refuses a %s', async (_, update) => {
    const repo = fixture({ file: 'result.txt', content: 'task work\n' });
    const { root, child } = repo;
    hideSettings(child);
    // The base has a folder by now where the worktree has a new file. Only git notices.
    mkdirSync(join(root, 'plan'));
    commit(root, 'plan/today.txt', 'the plan\n');
    writeFileSync(join(child, 'plan'), 'my plan\n');
    writeFileSync(join(child, 'draft.txt'), 'staged\n');
    git(child, 'add', 'draft.txt');
    const before = git(child, 'rev-parse', 'HEAD');

    await expect(update(child, 'main')).rejects.toThrow(/would be overwritten by \w+:\s+plan\n/);

    expect(git(child, 'rev-parse', 'HEAD')).toBe(before);
    expect(git(child, 'status', '--porcelain')).toBe('A  draft.txt\n?? plan');
    expect(readFileSync(join(child, 'plan'), 'utf8')).toBe('my plan\n');
    expectHidden(repo);
  });

  // An agent may have committed its settings by mistake. Git does not write over them as it
  // replays that commit.
  it.each([
    ['as it was then', '', false],
    ['edited since', 'and more\n', false],
    ['as it was then, and ignored', '', true],
    ['edited since, and ignored', 'and more\n', true],
  ])('leaves a file alone that the task took out of git again (%s)', async (_, more, ignored) => {
    const { root, child } = fixture({ file: 'result.txt', content: 'task work\n' });
    commit(child, 'local.env', 'secret\n');
    git(child, 'rm', '-q', '--cached', 'local.env');
    if (ignored) {
      writeFileSync(join(child, '.gitignore'), 'local.env\n');
      git(child, 'add', '.gitignore');
    }
    git(child, 'commit', '-qm', 'take it out again');
    appendFileSync(join(child, 'local.env'), more);
    const before = git(child, 'rev-parse', 'HEAD');

    await expect(rebaseTask(child, 'main')).rejects.toThrow('local.env');

    expect(git(child, 'rev-parse', 'HEAD')).toBe(before);
    expect(git(child, 'status', '--porcelain')).toBe(ignored ? '' : '?? local.env');
    expect(readFileSync(join(child, 'local.env'), 'utf8')).toBe(`secret\n${more}`);
    expect(git(root, 'stash', 'list')).toBe('');
  });

  /**
   * Expects an update to fail among the files that git writes, and to leave the task as it was, with
   * changes to its files that look like what git writes: one is gone, as in the base, one is back at
   * the base's version, and one is out of git and ignored, where the base still has it.
   */
  async function expectUndone(
    { root, child }: { root: string; child: string },
    update: typeof rebaseTask | typeof mergeBaseIntoTask,
    message: string,
  ): Promise<void> {
    commit(root, 'a-plan.txt', 'the plan\n');
    commit(root, 'base.txt', 'main moved on again\n');
    commit(child, 'gone.txt', 'task work\n');
    commit(child, 'list.txt', 'one\ntwo\n');
    git(child, 'rm', '-q', '--cached', 'local.env');
    commit(child, '.gitignore', 'local.env\n');
    hideSettings(child);
    rmSync(join(child, 'gone.txt'));
    writeFileSync(join(child, 'list.txt'), 'one\n');
    appendFileSync(join(child, 'result.txt'), 'and more\n');
    writeFileSync(join(child, 'draft.txt'), 'staged\n');
    git(child, 'add', 'draft.txt');
    writeFileSync(join(child, 'scratch.txt'), 'untracked\n');
    const before = [git(child, 'rev-parse', 'HEAD'), git(child, 'status', '--porcelain')];

    await expect(update(child, 'main')).rejects.toThrow(message);

    expect([git(child, 'rev-parse', 'HEAD'), git(child, 'status', '--porcelain')]).toEqual(before);
    expect(readFileSync(join(child, 'list.txt'), 'utf8')).toBe('one\n');
    expect(readFileSync(join(child, 'result.txt'), 'utf8')).toBe('task work\nand more\n');
    expect(readFileSync(join(child, 'local.env'), 'utf8')).toBe('secret\n');
    expect(git(root, 'stash', 'list')).toBe('');
    expectHidden({ root, child });
  }

  /** A task that is up to date with the base, where a file and a folder come from. */
  async function upToDate(update: typeof rebaseTask | typeof mergeBaseIntoTask) {
    const repo = fixture({ file: 'result.txt', content: 'task work\n' });
    mkdirSync(join(repo.root, 'data'));
    writeFileSync(join(repo.root, 'data/one.txt'), 'one\n');
    writeFileSync(join(repo.root, 'local.env'), 'secret\n');
    commit(repo.root, 'list.txt', 'one\n');
    await update(repo.child, 'main');
    return repo;
  }

  // Such as Git LFS without a network.
  it.each([
    ['rebase', rebaseTask],
    ['merge', mergeBaseIntoTask],
  ])('takes out what a %s had written when a filter fails', async (_, update) => {
    const repo = await upToDate(update);
    const { root } = repo;
    git(root, 'config', 'filter.broken.clean', 'cat');
    git(root, 'config', 'filter.broken.smudge', 'false');
    git(root, 'config', 'filter.broken.required', 'true');
    appendFileSync(join(root, '.git/info/attributes'), 'data.bin filter=broken\n');
    commit(root, 'data.bin', 'data\n');
    await expectUndone(repo, update, 'smudge filter broken failed');
  });

  /**
   * Git before 2.36 takes the failure of a post-checkout hook for its own, when it is on the base
   * already. The hook does here what that git does then, and ends a newer one, which then seems
   * to have failed by itself. In the checkout, someone does `before` and `after` it has put the
   * changes back.
   */
  function endOnBase(root: string, { before = ':', after = ':' } = {}): void {
    const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    const bin = join(root, '.git/bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'git'), `#!/bin/sh\n'${real}' "$@" || exit 1\n`, { mode: 0o755 });
    vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
    const hook = `#!/bin/sh
${before}
echo 'refused by the hook' >&2
dir=$(git rev-parse --git-path rebase-merge)
stash=$(cat "$dir/autostash")
if git stash apply -q "$stash" >/dev/null 2>&1; then
  echo 'Applied autostash.' >&2
else
  git stash store -m autostash "$stash"
  echo 'Applying autostash resulted in conflicts.' >&2
  echo 'Your changes are safe in the stash.' >&2
  echo 'You can run "git stash pop" or "git stash drop" at any time.' >&2
fi
rm -r "$dir"
${after}
kill -9 $PPID
`;
    writeFileSync(join(root, '.git/hooks/post-checkout'), hook, { mode: 0o755 });
  }

  it.skipIf(process.platform === 'win32').each([
    ['has put back', false],
    ['has left in a stash, as they conflict with the base', true],
  ])('returns to the branch when git ends on the base, with changes it %s', async (_, conflict) => {
    const { root, child } = fixture({ file: 'result.txt', content: 'task work\n' });
    commit(child, 'debug.txt', 'debug\n');
    endOnBase(root);
    hideSettings(child);
    if (conflict) appendFileSync(join(child, 'result.txt'), 'and more\n');
    // The base has no such file either, so there this is no change.
    rmSync(join(child, 'debug.txt'));
    writeFileSync(join(child, 'draft.txt'), 'staged\n');
    git(child, 'add', 'draft.txt');
    writeFileSync(join(child, 'scratch.txt'), 'untracked\n');
    const state = () => [
      git(child, 'status', '--porcelain', '--branch'),
      git(child, 'rev-parse', 'HEAD'),
      ...['result.txt', 'draft.txt'].map((file) => readFileSync(join(child, file), 'utf8')),
      git(root, 'stash', 'list'),
    ];
    const before = state();

    const failure = String(await rebaseTask(child, 'main').catch((err: unknown) => err));

    expect(failure).toContain('Rebase failed: refused by the hook');
    // Git says where the checkout and the changes are, which is not so any more.
    expect(failure).not.toMatch(/HEAD is now|autostash|stash pop/);
    expect(state()).toEqual(before);
    expectHidden({ root, child });
  });

  it.skipIf(process.platform === 'win32').each([
    { edited: 'settings.txt', changed: 'result.txt', comesBack: true },
    { edited: 'base.txt', changed: 'result.txt', comesBack: false },
    { edited: 'settings.txt', changed: 'settings.txt', comesBack: false },
    { edited: 'result.txt', changed: 'result.txt', when: 'after', comesBack: false },
  ])(
    'keeps what an agent does on the base to $edited, and earlier changes to $changed',
    async ({ edited, changed, when = 'before', comesBack }) => {
      const { root, child } = fixture({ file: 'result.txt', content: 'task work\n' });
      endOnBase(root, { [when]: `echo agent >> ${edited}` });
      appendFileSync(join(child, changed), 'and more\n');

      const failure = String(await rebaseTask(child, 'main').catch((err: unknown) => err));

      expect(failure).toContain('refused by the hook');
      expect(git(child, 'symbolic-ref', '--short', 'HEAD')).toBe('child');
      expect(readFileSync(join(child, changed), 'utf8')).toContain('and more\n');
      expect(git(child, 'status', '--porcelain')).not.toContain('Stashed changes');
      const saved = /are saved in the stash “(Parallel Code: unfinished rebase of [^”]+)”/;
      const stash = saved.exec(failure)?.[1] ?? '';
      expect(git(root, 'stash', 'list', '--format=%gs')).toBe(stash);
      expect(stash === '').toBe(comesBack);
      const kept = comesBack
        ? readFileSync(join(child, edited), 'utf8')
        : git(root, 'show', `stash@{0}:${edited}`);
      expect(kept).toContain('agent');
    },
  );

  it.skipIf(process.platform === 'win32')(
    'puts such an edit under the new name of a file that the task has renamed',
    async () => {
      const { root, child } = fixture({ file: 'result.txt', content: 'task work\n' });
      git(child, 'mv', 'settings.txt', 'options.txt');
      git(child, 'commit', '-m', 'options');
      endOnBase(root, { before: 'echo agent >> settings.txt' });

      await expect(rebaseTask(child, 'main')).rejects.toThrow('refused by the hook');

      expect(git(child, 'status', '--porcelain')).toBe('M options.txt');
      expect(readFileSync(join(child, 'options.txt'), 'utf8')).toBe('defaults\nagent\n');
    },
  );

  it.skipIf(process.platform === 'win32')(
    'stays on the base when someone has switched to it while a hook ran',
    async () => {
      const { root, child } = fixture({ file: 'result.txt', content: 'task work\n' });
      const hook = `#!/bin/sh
unset GIT_REFLOG_ACTION
git checkout -q --detach main
echo 'refused by the hook' >&2
exit 1
`;
      writeFileSync(join(root, '.git/hooks/pre-rebase'), hook, { mode: 0o755 });

      await expect(rebaseTask(child, 'main')).rejects.toThrow('refused by the hook');

      expect(git(child, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('HEAD');
      expect(git(child, 'rev-parse', 'HEAD')).toBe(git(root, 'rev-parse', 'main'));
    },
  );

  it.for([['rebase', rebaseTask] as const, ['merge', mergeBaseIntoTask] as const])(
    'takes out what a %s had written when it may not write a file',
    async ([, update], ctx) => {
      const repo = await upToDate(update);
      const { root, child } = repo;
      commit(root, 'data/two.txt', 'two\n');
      chmodSync(join(child, 'data'), 0o555);
      try {
        let writable = true;
        try {
          writeFileSync(join(child, 'data/probe.txt'), '');
          rmSync(join(child, 'data/probe.txt'));
        } catch {
          writable = false;
        }
        ctx.skip(writable, 'this user may write anywhere');
        await expectUndone(repo, update, 'data/two.txt');
      } finally {
        chmodSync(join(child, 'data'), 0o755);
      }
    },
  );

  it.each([
    ['rebase', rebaseTask],
    ['merge', mergeBaseIntoTask],
  ])('names such edits to a file that a %s has to write', async (operation, update) => {
    const { child } = fixture({ file: 'result.txt', content: 'task work\n' });
    git(child, 'update-index', '--assume-unchanged', 'settings.txt', 'base.txt');
    writeFileSync(join(child, 'settings.txt'), 'my own\n');
    writeFileSync(join(child, 'base.txt'), 'my own, too\n');

    await expect(update(child, 'main')).rejects.toThrow(
      `This ${operation} may have to write base.txt in ${child}, but you have edits there.`,
    );

    expect(readFileSync(join(child, 'settings.txt'), 'utf8')).toBe('my own\n');
    expect(readFileSync(join(child, 'base.txt'), 'utf8')).toBe('my own, too\n');
  });

  // Git leaves our version of a file in such a conflict, and since 2.34 it writes that by force.
  it.each<[string, (root: string, child: string) => void, typeof rebaseTask]>([
    [
      'merge that conflicts in it',
      (root, child) => {
        git(root, 'rm', '-q', 'settings.txt');
        git(root, 'commit', '-m', 'no settings');
        commit(child, 'settings.txt', 'of the task\n');
      },
      mergeBaseIntoTask,
    ],
    [
      'rebase that conflicts in it on the way',
      (root, child) => {
        for (const [dir, text] of [
          [root, 'of the base'],
          [child, 'of the task'],
          [child, 'of the base'],
        ]) {
          // Git does not merge what is binary.
          writeFileSync(join(dir, 'settings.txt'), `\0${text}\n`);
          git(dir, 'commit', '-am', text);
        }
      },
      rebaseTask,
    ],
    [
      'rebase that changes it and changes it back',
      (_root, child) => {
        commit(child, 'settings.txt', 'for now\n');
        commit(child, 'settings.txt', 'defaults\n');
      },
      rebaseTask,
    ],
  ])('keeps such edits to a file from a %s', async (operation, prepare, update) => {
    const { root, child } = fixture({ file: 'result.txt', content: 'task work\n' });
    prepare(root, child);
    hideSettings(child);
    const before = git(child, 'rev-parse', 'HEAD');

    await expect(update(child, 'main')).rejects.toThrow(
      `This ${operation.split(' ')[0]} may have to write settings.txt in ${child}, but you have edits there.`,
    );

    expect(git(child, 'rev-parse', 'HEAD')).toBe(before);
    expectHidden({ root, child });
  });

  it('does not mind such edits to a file that only commits the base has as well come to', async () => {
    const { root, child } = fixture({ file: 'result.txt', content: 'task work\n' });
    commit(child, 'settings.txt', 'for all\n');
    git(root, 'cherry-pick', 'child');
    commit(root, 'base.txt', 'main moved on again\n');
    hideSettings(child);

    await rebaseTask(child, 'main');

    expect(() => git(child, 'merge-base', '--is-ancestor', 'main', 'HEAD')).not.toThrow();
    expectHidden({ root, child });
  });

  it('does not mind such edits where it has nothing to rebase', async () => {
    const { root, child } = fixture({ file: 'result.txt', content: 'task work\n' });
    git(child, 'rebase', 'main');
    git(child, 'update-index', '--assume-unchanged', 'result.txt');
    writeFileSync(join(child, 'result.txt'), 'my own\n');

    await mergeTask(root, 'child', false, null, false, 'main', child);

    expect(git(root, 'show', 'main:result.txt')).toBe('task work');
    expect(readFileSync(join(child, 'result.txt'), 'utf8')).toBe('my own\n');
    expect(git(child, 'ls-files', '-v', 'result.txt')).toBe('h result.txt');
  });

  it('leaves such files alone when it merges the task', async () => {
    const { root, child } = fixture({ file: 'result.txt', content: 'task work\n' });
    swapFileAndFolder(child);
    const before = git(child, 'rev-parse', 'HEAD');

    await mergeTask(root, 'child', false, null, false, 'main', child);

    expect(git(root, 'rev-parse', 'main^2')).toBe(before);
    expect(git(child, 'rev-parse', 'HEAD')).toBe(before);
    expectSwapped(child);
  });

  it('keeps such files once they are staged', async () => {
    const { child } = fixture({ file: 'result.txt', content: 'task work\n' });
    swapFileAndFolder(child);
    git(child, 'add', '-A');

    await rebaseTask(child, 'main');

    expect(() => git(child, 'merge-base', '--is-ancestor', 'main', 'HEAD')).not.toThrow();
    expectSwapped(child);
  });

  it('names a new file of which the index has only the name', async () => {
    const { root, child } = fixture({ file: 'result.txt', content: 'task work\n' });
    writeFileSync(join(child, 'plan.txt'), 'plan\n');
    git(child, 'add', '--intent-to-add', 'plan.txt');
    const before = git(child, 'rev-parse', 'HEAD');

    for (const update of [rebaseTask, mergeBaseIntoTask])
      await expect(update(child, 'main')).rejects.toThrow(
        `Stage or unstage plan.txt in ${child} first: the index has no more than its name`,
      );
    // It does not keep the task from being merged.
    await mergeTask(root, 'child', false, null, false, 'main', child);

    expect(git(root, 'rev-parse', 'main^2')).toBe(before);
    expect(git(child, 'status', '--porcelain')).toBe('A plan.txt');
    expect(readFileSync(join(child, 'plan.txt'), 'utf8')).toBe('plan\n');
  });

  // As a container leaves one behind that has made it its own.
  it('does not mind a folder that it may not look into', async ({ skip }) => {
    const { root, child } = fixture({ file: 'result.txt', content: 'task work\n' });
    mkdirSync(join(root, 'data'));
    commit(root, 'data/.gitkeep', '');
    await rebaseTask(child, 'main');
    commit(root, 'later.txt', 'later\n');
    chmodSync(join(child, 'data'), 0o000);
    try {
      let open = true;
      try {
        readdirSync(join(child, 'data'));
      } catch {
        open = false;
      }
      skip(open, 'this user may look into any folder');

      await rebaseTask(child, 'main');
      commit(root, 'last.txt', 'last\n');
      await mergeTask(root, 'child', false, null, false, 'main', child);
      commit(root, 'after.txt', 'after\n');
      await mergeBaseIntoTask(child, 'main');
    } finally {
      chmodSync(join(child, 'data'), 0o755);
    }
    expect(existsSync(join(root, 'result.txt'))).toBe(true);
    expect(git(child, 'status', '--porcelain')).toBe('');
  });

  it('says the base is gone rather than blaming merge commits', async () => {
    const { child } = fixture({ file: 'result.txt', content: 'task work\n' });
    await expect(rebaseTask(child, 'deleted-base')).rejects.toThrow(
      'The base branch deleted-base was not found.',
    );
  });

  it('names the conflicting files when the rebase stops', async () => {
    const { child } = fixture({ file: 'base.txt', content: 'task edit\n' });
    const before = git(child, 'rev-parse', 'HEAD');

    await expect(rebaseTask(child, 'main')).rejects.toThrow(
      'Rebase stopped on conflicts in base.txt and was undone; the branch is unchanged.',
    );

    expect(git(child, 'rev-parse', 'HEAD')).toBe(before);
    expect(git(child, 'status', '--porcelain')).toBe('');
  });
});

describe('a task whose worktree has unresolved conflicts', () => {
  /** As `git stash pop` leaves them, with no operation in progress. */
  function conflicted() {
    const { root, child } = fixture({ file: 'plan.txt', content: 'plan\n' });
    writeFileSync(join(child, 'plan.txt'), 'set aside\n');
    git(child, 'stash');
    commit(child, 'plan.txt', 'committed\n');
    expect(() => git(child, 'stash', 'pop')).toThrow();
    const state = () => ({
      index: git(child, 'ls-files', '--unmerged'),
      file: readFileSync(join(child, 'plan.txt'), 'utf8'),
    });
    return { root, child, state, before: state() };
  }

  it.each([
    ['merge the base in', mergeBaseIntoTask],
    ['rebase', rebaseTask],
  ])('is not updated, and keeps them: %s', async (_how, update) => {
    const { child, state, before } = conflicted();
    await expect(update(child, 'main')).rejects.toThrow(
      `${child} has unresolved conflicts. Resolve them first.`,
    );
    expect(state()).toEqual(before);
  });

  it('is merged, and keeps them', async () => {
    const { root, child, state, before } = conflicted();
    await mergeTask(root, 'child', false, null, false, 'main', child);
    expect(git(root, 'show', 'main:plan.txt')).toBe('committed');
    expect(state()).toEqual(before);
  });
});

// The app writes them into AGENTS.md, where git would stop once the base changes that too.
describe('the rules the app gives a sub-task', () => {
  const inject = (worktreePath: string) =>
    injectSubTaskPreamble({ worktreePath, agentCommand: 'codex', queue: new Map() });
  const rulesFile = (child: string) => readFileSync(join(child, 'AGENTS.md'), 'utf8');

  it.each([
    ['a merge of the base', mergeBaseIntoTask],
    ['a rebase', rebaseTask],
    [
      'a merge of the task',
      (child: string) =>
        mergeTask(join(child, '../..'), 'child', false, null, false, 'main', child),
    ],
  ])('do not stop %s, and stay', async (_, bringTogether) => {
    const { root, child } = fixture({ file: 'result.txt', content: 'task work\n' });
    commit(root, 'AGENTS.md', 'project\n');
    await rebaseTask(child, 'main');
    await inject(child);
    // As an agent does that is about to commit.
    git(child, 'add', '-A');
    commit(root, 'AGENTS.md', 'project, changed\n');

    const status = await checkMergeStatus(child, 'main');
    expect(status.main_ahead_count).toBe(1);
    expect(status.uncommitted_overlap).toBeUndefined();
    await bringTogether(child, 'main');

    expect(git(child, 'show', 'HEAD:AGENTS.md')).toBe('project, changed');
    expect(rulesFile(child)).toBe(`project, changed\n\n\n${SUB_TASK_MODE_PREAMBLE}`);
    expect(git(child, 'stash', 'list')).toBe('');
  });

  it('stay when an update stops on a conflict', async () => {
    const { child } = fixture({ file: 'base.txt', content: 'task edit\n' });
    await inject(child);
    for (const update of [mergeBaseIntoTask, rebaseTask])
      await expect(update(child, 'main')).rejects.toThrow('stopped on conflicts in base.txt');
    expect(rulesFile(child)).toBe(SUB_TASK_MODE_PREAMBLE);
    expect(git(child, 'status', '--porcelain')).toBe('?? AGENTS.md');
  });
});

describe('checkMergeStatus', () => {
  it('lists uncommitted files the base changed too', async () => {
    const { child } = fixture({ file: 'result.txt', content: 'task work\n' });
    writeFileSync(join(child, 'base.txt'), 'local edit\n');
    writeFileSync(join(child, 'result.txt'), 'still editing\n');

    const status = await checkMergeStatus(child, 'main');

    expect(status.uncommitted_overlap).toEqual(['base.txt']);
  });

  it('lists files with accents once, under their own names', async () => {
    const { root, child } = fixture({ file: 'café.txt', content: 'task\n' });
    commit(child, 'naïve.txt', 'same\n');
    commit(root, 'café.txt', 'main\n');
    // Another file in the commit, so --cherry-pick does not drop it as a copy of the task's.
    writeFileSync(join(root, 'other.txt'), 'other\n');
    commit(root, 'naïve.txt', 'same\n');

    const status = await checkMergeStatus(child, 'main');

    expect(status.conflicting_files).toEqual(['café.txt']);
    expect(status.overlapping_files).toEqual(['naïve.txt']);
  });
});
