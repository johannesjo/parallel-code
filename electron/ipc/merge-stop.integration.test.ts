// Integration test against real git: a merge that waits for a hook can be
// stopped, by the user or by the time limit. Whatever git had done by then,
// both checkouts have to be as they were, or the merge has to have landed.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';

const limit = vi.hoisted(() => ({ ms: undefined as number | undefined }));
/** Git fails where it is given this argument. */
const failing = vi.hoisted(() => ({ on: undefined as string | undefined }));
/** What someone does right before git gets a command, once. */
const meanwhile = vi.hoisted(() => ({
  before: undefined as ((args: string[]) => boolean) | undefined,
  act: () => {},
}));
vi.mock('./git-exec.js', async (original) => {
  const actual = await original<typeof import('./git-exec.js')>();
  return {
    ...actual,
    runGit: (args: string[], options: Parameters<typeof actual.runGit>[1]) => {
      if (meanwhile.before?.(args)) {
        meanwhile.before = undefined;
        meanwhile.act();
      }
      return failing.on && args.includes(failing.on)
        ? Promise.reject(new Error('No space left on device'))
        : actual.runGit(args, { ...options, timeoutMs: limit.ms ?? options.timeoutMs });
    },
  };
});

import { MERGE_CANCELLED, UPDATE_CANCELLED } from '../shared/git-cancelled.js';
import { checkoutBranch, commitAll, mergeBaseIntoTask, mergeTask, rebaseTask } from './git.js';
import { cancelGitOperations, gitOperationsRunning, stopGitOperations } from './git-operations.js';
import { recoverMerges } from './merge-checkout.js';
import { openMergeJournal, unfinishedMergesIn } from './merge-journal.js';
import {
  BRANCH,
  cancelWhileHanging,
  createRepo,
  git,
  hangingDriver,
  hangingFilter,
  hangingHook,
  hookRuns,
  isAlive,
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

// Hooks here are shell scripts, and Windows ends git without asking.
const describeOnPosix = describe.skipIf(process.platform === 'win32');

let base: string;
beforeAll(() => {
  base = tempFolder('merge-stop-it-');
  openMergeJournal(path.join(base, 'merge-journal.json'));
});
afterAll(() => {
  // Nothing that ended here is left for the next start to put back.
  const left = fs.existsSync(path.join(base, 'merge-journal.json'));
  fs.rmSync(base, { recursive: true, force: true });
  expect(left).toBe(false);
});

const merge = ({ root, worktree }: TestRepo, squash = false, cleanup = false) =>
  mergeTask(
    root,
    BRANCH,
    squash,
    squash ? 'Squashed' : null,
    cleanup,
    'main',
    worktree,
    undefined,
    true,
  );

/** Cancels what runs, and checks that nothing of it is left to put back. */
async function cancelInHook<T>(repo: TestRepo, running: Promise<T>): Promise<T | Error> {
  const ended = await cancelWhileHanging(repo, running);
  expect(unfinishedMergesIn(repo.root)).toEqual([]);
  return ended;
}

describeOnPosix.concurrent('cancelling a merge before it has landed', () => {
  it.each<[string, Shape, boolean, string, 'root' | 'worktree']>([
    ['switching to the base', 'fast-forward', false, 'post-checkout', 'root'],
    ['about to replay the task', 'rebase', false, 'pre-rebase', 'worktree'],
    ['replaying the task', 'rebase', false, 'post-checkout', 'worktree'],
    ['replayed the task', 'rebase', false, 'post-rewrite', 'worktree'],
    ['about to commit the merge', 'merge commit', false, 'pre-merge-commit', 'root'],
    ['wording the merge commit', 'merge commit', false, 'prepare-commit-msg', 'root'],
    ['checking the message', 'merge commit', false, 'commit-msg', 'root'],
    ['squashed the task', 'rebase', true, 'post-merge', 'root'],
    ['about to commit the squash', 'rebase', true, 'pre-commit', 'root'],
    ['wording the squash', 'rebase', true, 'prepare-commit-msg', 'root'],
  ])('%s (%s, squash %s, %s)', async (_when, shape, squash, hook, where) => {
    const repo = createRepo(base, shape);
    const before = snapshot(repo);
    hangingHook(repo, hook, { in: repo[where] });
    expect(await cancelInHook(repo, merge(repo, squash))).toEqual(new Error(MERGE_CANCELLED));
    const after = snapshot(repo);
    if (hook === 'post-rewrite') {
      // The task's branch is on the base by then, which leaves nothing to undo.
      expect(git(repo.root, 'merge-base', 'main', BRANCH)).toBe(before.main);
      after.branch = before.branch;
    }
    expect(after).toEqual(before);

    removeHook(repo, hook);
    await merge(repo, squash);
    expect(git(repo.root, 'show', 'main:feature.txt')).toBe('work');
    expect(snapshot(repo).rest).toEqual(before.rest);
  });

  it.each([
    [false, 'pre-merge-commit'],
    [true, 'pre-commit'],
  ])('leaves no empty folders behind (squash %s)', async (squash, hook) => {
    const repo = createRepo(base, 'merge commit');
    fs.mkdirSync(path.join(repo.worktree, 'crates', 'new', 'src'), { recursive: true });
    write(repo.worktree, path.join('crates', 'new', 'src', 'lib.rs'), 'new\n');
    git(repo.worktree, 'add', 'crates');
    git(repo.worktree, 'commit', '-qm', 'a new crate');
    const before = snapshot(repo);
    hangingHook(repo, hook, { in: repo.root });
    expect(await cancelInHook(repo, merge(repo, squash))).toEqual(new Error(MERGE_CANCELLED));
    expect(fs.existsSync(path.join(repo.root, 'crates'))).toBe(false);
    expect(snapshot(repo)).toEqual(before);
  });

  // Other systems do not have such names, or change them.
  it.skipIf(process.platform !== 'linux')('undoes files whose names are not UTF-8', async () => {
    const repo = createRepo(base, 'merge commit');
    const named = (dir: string, name: string) =>
      Buffer.concat([Buffer.from(`${dir}/`), Buffer.from(name, 'latin1')]);
    fs.writeFileSync(named(repo.worktree, 'Grüße.txt'), 'new\n');
    git(repo.worktree, 'add', '.');
    git(repo.worktree, 'commit', '-qm', 'a name in Latin-1');
    const before = snapshot(repo);
    hangingHook(repo, 'pre-merge-commit', { in: repo.root });
    const running = cancelWhileHanging(repo, merge(repo), () => {
      expect(fs.existsSync(named(repo.root, 'Grüße.txt'))).toBe(true);
    });
    expect(await running).toEqual(new Error(MERGE_CANCELLED));
    expect(fs.existsSync(named(repo.root, 'Grüße.txt'))).toBe(false);
    expect(snapshot(repo)).toEqual(before);
  });

  // It writes down too late what it would have to undo.
  it('does not depend on git’s other way to rebase', async () => {
    const repo = createRepo(base, 'rebase');
    git(repo.root, 'config', 'rebase.backend', 'apply');
    const before = snapshot(repo);
    hangingHook(repo, 'post-checkout', { in: repo.worktree });
    expect(await cancelInHook(repo, merge(repo))).toEqual(new Error(MERGE_CANCELLED));
    expect(snapshot(repo)).toEqual(before);
  });
});

describeOnPosix.concurrent('cancelling a merge that has landed', () => {
  it.each<[string, Shape, boolean, string]>([
    ['fast-forward', 'fast-forward', false, 'post-merge'],
    ['merge commit', 'merge commit', false, 'post-merge'],
    ['squash', 'rebase', true, 'post-commit'],
  ])('keeps it and the task (%s)', async (_how, shape, squash, hook) => {
    const repo = createRepo(base, shape);
    const before = snapshot(repo);
    hangingHook(repo, hook, { in: repo.root });
    expect(await cancelInHook(repo, merge(repo, squash, true))).toMatchObject({
      merged_head: git(repo.root, 'rev-parse', BRANCH),
      kept: [
        'The merge had landed when you cancelled.',
        expect.stringMatching(/^The worktree has .*plan\.txt/),
      ],
    });
    expect(git(repo.root, 'show', 'main:feature.txt')).toBe('work');
    expect(snapshot(repo).rest).toEqual(before.rest);
  });

  it('returns to the branch of the user without the hook that hung', async () => {
    const repo = createRepo(base);
    const before = snapshot(repo);
    // Runs once to switch to main, and hangs on the way back.
    hangingHook(repo, 'post-checkout', { in: repo.root, after: 1 });
    expect(await cancelInHook(repo, merge(repo))).toMatchObject({
      warning: 'The merge had landed when you cancelled.',
    });
    expect(git(repo.root, 'show', 'main:feature.txt')).toBe('work');
    expect(snapshot(repo).rest).toEqual(before.rest);
  });
});

describeOnPosix.concurrent('cancelling an update of the task’s branch from its base', () => {
  it.each<[string, typeof rebaseTask, string]>([
    ['rebase', rebaseTask, 'pre-rebase'],
    ['rebase', rebaseTask, 'post-checkout'],
    ['merge', mergeBaseIntoTask, 'pre-merge-commit'],
    ['merge', mergeBaseIntoTask, 'commit-msg'],
  ])('undoes a %s (%#)', async (_how, update, hook) => {
    const repo = createRepo(base, 'rebase');
    const before = snapshot(repo);
    hangingHook(repo, hook, { in: repo.worktree });
    expect(await cancelInHook(repo, update(repo.worktree, 'main'))).toEqual(
      new Error(UPDATE_CANCELLED),
    );
    expect(snapshot(repo)).toEqual(before);
    removeHook(repo, hook);
    expect(await update(repo.worktree, 'main')).toBeUndefined();
    expect(git(repo.root, 'merge-base', 'main', BRANCH)).toBe(before.main);
    expect(snapshot(repo).rest).toEqual(before.rest);
  });

  it.each(['pre-rebase', 'post-checkout'])('undoes a rebase on no branch (%s)', async (hook) => {
    const repo = createRepo(base, 'rebase');
    git(repo.worktree, 'checkout', '-q', '--detach');
    const before = snapshot(repo);
    hangingHook(repo, hook, { in: repo.worktree });
    expect(await cancelInHook(repo, rebaseTask(repo.worktree, 'main'))).toEqual(
      new Error(UPDATE_CANCELLED),
    );
    expect(snapshot(repo)).toEqual(before);
  });

  it.each<[string, typeof rebaseTask, string]>([
    ['rebase', rebaseTask, 'post-rewrite'],
    ['merge', mergeBaseIntoTask, 'post-merge'],
  ])('keeps a %s that is in, and puts back what git set aside', async (_how, update, hook) => {
    const repo = createRepo(base, 'rebase');
    const before = snapshot(repo);
    hangingHook(repo, hook, { in: repo.worktree });
    expect(await cancelInHook(repo, update(repo.worktree, 'main'))).toBeUndefined();
    expect(git(repo.root, 'merge-base', 'main', BRANCH)).toBe(before.main);
    expect(snapshot(repo).rest).toEqual(before.rest);
  });
});

describeOnPosix.concurrent('hooks that fail', () => {
  const failingHook = (repo: TestRepo, name: string, where: string) =>
    fs.writeFileSync(
      `${repo.root}/.git/hooks/${name}`,
      `#!/bin/sh\n[ "$(pwd -P)" = "${where}" ] || exit 0\necho refused >&2\nexit 1\n`,
      { mode: 0o755 },
    );

  it('puts the uncommitted edits back that git had set aside before a hook refused', async () => {
    const repo = createRepo(base, 'rebase');
    const before = snapshot(repo);
    failingHook(repo, 'pre-rebase', repo.worktree);
    await expect(rebaseTask(repo.worktree, 'main')).rejects.toThrow(/refused/);
    expect(snapshot(repo)).toEqual(before);
    await expect(merge(repo)).rejects.toThrow(/refused/);
    expect(snapshot(repo)).toEqual(before);
  });

  it('merges past a hook that fails after git has switched branches', async () => {
    const repo = createRepo(base);
    const before = snapshot(repo);
    failingHook(repo, 'post-checkout', repo.root);
    expect(await merge(repo)).not.toHaveProperty('warning');
    expect(git(repo.root, 'show', 'main:feature.txt')).toBe('work');
    expect(snapshot(repo).rest).toEqual(before.rest);
  });
});

describeOnPosix('undoing that fails', () => {
  afterEach(() => {
    failing.on = undefined;
  });

  it('still counts a merge that is in', async () => {
    const repo = createRepo(base);
    hangingHook(repo, 'post-merge', { in: repo.root });
    failing.on = '--quit';
    expect(await cancelWhileHanging(repo, merge(repo))).toMatchObject({
      warning:
        'The merge had landed when you cancelled. ' +
        `What Git left unfinished in ${repo.root} could not be undone: No space left on device.`,
    });
    expect(git(repo.root, 'show', 'main:feature.txt')).toBe('work');
  });

  it('leaves nothing of edits that git can only put back in part, as on a full disk', async () => {
    const repo = createRepo(base);
    write(repo.root, 'dev.txt', 'mine\n');
    const before = snapshot(repo);
    const cannotWrite = "awk '/^staged/ { exit 1 } { print }'";
    for (const [name, value] of [
      ['clean', 'cat'],
      ['smudge', cannotWrite],
      ['required', 'true'],
    ])
      git(repo.root, 'config', `filter.full.${name}`, value);
    write(repo.root, '.git/info/attributes', 'notes.txt filter=full\n');
    const { warning } = (await merge(repo)) as { warning?: string };
    expect(warning).toMatch(
      /^Your uncommitted changes in .* could not be put back; they are saved in the stash “[^”]+”\.$/,
    );
    expect(git(repo.root, 'status', '--porcelain')).toBe(' M KANBAN.md\n?? scratch.txt');
    git(repo.root, 'config', 'filter.full.smudge', 'cat');
    git(repo.root, 'stash', 'pop', '-q', '--index');
    expect(snapshot(repo).rest).toEqual(before.rest);
  });

  it.each([
    ['rebase', '--abort', rebaseTask],
    ['merge', '--quit', mergeBaseIntoTask],
  ])('says how to undo a %s, and with it get the edits back', async (kind, on, update) => {
    const repo = createRepo(base, 'conflict');
    const before = snapshot(repo);
    failing.on = on;
    const { message } = (await update(repo.worktree, 'main').catch((err: unknown) => err)) as Error;
    expect(message).toMatch(/ stopped on conflicts in README\.md; the branch is unchanged\. /);
    expect(message).toContain(
      `What Git left unfinished in ${repo.worktree} could not be undone: No space left on device. ` +
        `There, \`git ${kind} --abort\` undoes it, and puts back the uncommitted changes that Git set aside.`,
    );
    failing.on = undefined;
    git(repo.worktree, kind, '--abort');
    // Until a rebase has ended, git skips the edits that it would erase otherwise.
    expect(await recoverMerges(unfinishedMergesIn(repo.worktree))).toEqual([]);
    // Git deletes the ignored file that it had taken over from the base, which has it.
    if (kind === 'rebase') before.rest.worktree.alike[0] = undefined;
    expect(snapshot(repo)).toEqual(before);
  });
});

describeOnPosix('a rebase that fails before it has done anything', () => {
  afterEach(() => {
    failing.on = undefined;
  });

  it('leaves files alone that are like the base’s, as git writes them first', async () => {
    const repo = createRepo(base, 'rebase');
    write(repo.worktree, 'README.md', 'hello\n');
    fs.rmSync(path.join(repo.worktree, 'feature.txt'));
    const before = snapshot(repo);
    failing.on = 'rebase';
    await expect(rebaseTask(repo.worktree, 'main')).rejects.toThrow('No space left on device');
    expect(snapshot(repo)).toEqual(before);
  });
});

const script = (dir: string, name: string, lines: string[]) => {
  fs.writeFileSync(path.join(dir, name), ['#!/bin/sh', ...lines, ''].join('\n'), { mode: 0o755 });
  return path.join(dir, name);
};

const PATH = process.env.PATH;

/** Git before 2.34, which neither merges in memory nor notes what it writes in a conflict. */
function useOldGit({ state }: TestRepo): void {
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  script(state, 'git', [
    'case " $* " in',
    '  *" --write-tree "*) echo "usage: git merge-tree" >&2; exit 129;;',
    `  *" merge "*|*" rebase "*) "${real}" "$@"; code=$?`,
    `    rm -f "$("${real}" rev-parse --git-path AUTO_MERGE)"; exit $code;;`,
    'esac',
    `exec "${real}" "$@"`,
  ]);
  process.env.PATH = `${state}:${PATH}`;
}

// Neither is concurrent, as both change PATH.
describeOnPosix('a conflict', () => {
  afterEach(() => {
    process.env.PATH = PATH;
  });

  const actions: [string, (repo: TestRepo) => Promise<unknown>][] = [
    ['merging', (repo) => merge(repo)],
    ['squashing', (repo) => merge(repo, true)],
    ['merging the base in', (repo) => mergeBaseIntoTask(repo.worktree, 'main')],
    ['rebasing', (repo) => rebaseTask(repo.worktree, 'main')],
  ];

  it.each(
    actions.flatMap(([action, start]) => [
      ['conflict' as const, 'README.md', action, start] as const,
      // Git has put it where the task has the folder now.
      ['folder conflict' as const, 'pages/new.txt', action, start] as const,
    ]),
  )(
    'leaves nothing with a Git that is too old to tell: %s in %s, %s',
    async (shape, file, _action, start) => {
      const repo = createRepo(base, shape);
      const before = snapshot(repo);
      useOldGit(repo);
      const { message } = (await start(repo).catch((err: unknown) => err)) as Error;
      process.env.PATH = PATH;
      expect(message).toContain(`stopped on conflicts in ${file}`);
      expect(message).not.toContain('meanwhile');
      expect(snapshot(repo)).toEqual(before);
    },
  );

  it.each(actions)('leaves nothing where Git knows how to resolve it: %s', async (_, start) => {
    const repo = createRepo(base, 'conflict');
    git(repo.root, 'config', 'rerere.enabled', 'true');
    git(repo.root, 'config', 'rerere.autoUpdate', 'true');
    const once = path.join(repo.state, 'once');
    git(repo.root, 'worktree', 'add', '-q', '--detach', once, 'main');
    expect(() => git(once, 'merge', BRANCH)).toThrow();
    fs.writeFileSync(path.join(once, 'README.md'), 'hello from both\n');
    git(once, 'commit', '-qam', 'resolved');
    git(repo.root, 'worktree', 'remove', once);
    const before = snapshot(repo);
    const { message } = (await start(repo).catch((err: unknown) => err)) as Error;
    expect(message).toContain('stopped on conflicts in README.md');
    expect(message).not.toContain('meanwhile');
    expect(snapshot(repo)).toEqual(before);
  });

  it.each(actions)('leaves nothing of a file stored in another form: %s', async (_, start) => {
    const repo = createRepo(base, 'rebase');
    const { root, worktree, state } = repo;
    // As Git LFS has it, which stores one with conflict markers as yet another file.
    git(root, 'config', 'filter.capitals.clean', 'tr a-z A-Z');
    git(root, 'config', 'filter.capitals.smudge', 'tr A-Z a-z');
    fs.appendFileSync(path.join(root, '.git', 'info', 'attributes'), 'art.txt filter=capitals\n');
    const onBase = path.join(state, 'base');
    git(root, 'worktree', 'add', '-q', onBase, 'main');
    for (const dir of [onBase, worktree]) {
      write(dir, 'art.txt', dir === onBase ? 'art of the base\n' : 'art of the task\n');
      git(dir, 'add', 'art.txt');
      git(dir, 'commit', '-qm', 'art');
    }
    git(root, 'worktree', 'remove', onBase);
    const before = snapshot(repo);
    const { message } = (await start(repo).catch((err: unknown) => err)) as Error;
    expect(message).toContain('stopped on conflicts in art.txt');
    expect(message).not.toContain('meanwhile');
    expect(snapshot(repo)).toEqual(before);
  });

  // Built files, for example, that someone has added all the same.
  it.each(actions)('leaves nothing of a file that is ignored: %s', async (_, start) => {
    const repo = createRepo(base, 'conflict');
    const { root, worktree, state } = repo;
    const onBase = path.join(state, 'base');
    git(root, 'worktree', 'add', '-q', onBase, 'main');
    for (const [dir, file] of [
      [onBase, 'built-by-base.js'],
      [worktree, 'built-by-task.js'],
    ]) {
      write(dir, file, 'built\n');
      git(dir, 'add', file);
      git(dir, 'commit', '-qm', 'built');
    }
    git(root, 'worktree', 'remove', onBase);
    fs.appendFileSync(path.join(root, '.git', 'info', 'exclude'), 'built-*.js\n');
    const files = () => [root, worktree].map((dir) => fs.readdirSync(dir).sort());
    const before = [snapshot(repo), files()];
    await expect(start(repo)).rejects.toThrow('stopped on conflicts in README.md');
    expect([snapshot(repo), files()]).toEqual(before);
  });

  it.each([
    ['the Git that is installed', () => undefined],
    ['one that is too old to tell', useOldGit],
  ])('keeps edits to a file that it leaves alone: %s', async (_, use) => {
    const repo = createRepo(base, 'delete conflict');
    const before = snapshot(repo);
    hangingHook(repo, 'post-checkout', { in: repo.root });
    use(repo);
    const running = merge(repo, true).catch((err: unknown) => err as Error);
    await hookRuns(repo, running);
    // The task has deleted it, so there is nothing for Git to write.
    write(repo.root, 'two.txt', 'edited meanwhile\n');
    releaseHook(repo);
    const { message } = (await running) as Error;
    process.env.PATH = PATH;
    expect(message).toContain('stopped on conflicts in one.txt, two.txt');
    expect(message).toContain(`Edits made meanwhile to two.txt in ${repo.root} are saved in`);
    expect(git(repo.root, 'show', 'stash@{0}:two.txt')).toBe('edited meanwhile');
    git(repo.root, 'stash', 'drop', '-q');
    expect(snapshot(repo)).toEqual(before);
  });

  it('is undone by what this merge wrote, not by what an earlier one did', async () => {
    const repo = createRepo(base, 'merge commit');
    noteAsWritten(repo, git(repo.root, 'rev-parse', 'dev^{tree}'));
    const before = snapshot(repo);
    hangingFilter(repo, 'feature.txt', repo.root);
    useOldGit(repo);
    const ended = await cancelWhileHanging(repo, merge(repo));
    process.env.PATH = PATH;
    expect(ended).toEqual(new Error(MERGE_CANCELLED));
    expect(snapshot(repo)).toEqual(before);
  });
});

describeOnPosix('someone commits to the base during a squash', () => {
  afterEach(() => {
    process.env.PATH = PATH;
  });

  const COMMIT = [
    'echo mine > mine.txt',
    'git add mine.txt',
    'git -c core.hooksPath=/dev/null commit -qm Mine -- mine.txt',
  ];

  /** `git log` then says who signed a commit before it comes to the commit. */
  function shownSignatures({ root, state }: TestRepo): void {
    const gpg = script(state, 'gpg', [
      'case " $* " in *" --verify "*) echo "gpg: Good signature from Test" >&2; exit 0;; esac',
      'cat > /dev/null',
      'printf "\\n[GNUPG:] SIG_CREATED D\\n" >&2',
      "printf -- '-----BEGIN PGP SIGNATURE-----\\n\\nZmFrZQ==\\n-----END PGP SIGNATURE-----\\n'",
    ]);
    git(root, 'config', 'gpg.format', 'openpgp');
    git(root, 'config', 'gpg.program', gpg);
    git(root, 'config', 'user.signingkey', 'test');
    git(root, 'config', 'commit.gpgsign', 'true');
    git(root, 'config', 'log.showSignature', 'true');
  }

  it.each<[string, (repo: TestRepo) => void]>([
    ['as Git is here', () => {}],
    ['a Git that is too old to tell', useOldGit],
    ['a log that shows signatures', shownSignatures],
  ])('does not take their commit for the merge: %s', async (_which, setUp) => {
    const repo = createRepo(base, 'rebase');
    setUp(repo);
    // The commit of the squash fails then, as its parent is no longer the last commit.
    script(path.join(repo.root, '.git', 'hooks'), 'pre-commit', [
      `[ "$(pwd -P)" = "${repo.root}" ] || exit 0`,
      ...COMMIT,
    ]);
    await expect(merge(repo, true, true)).rejects.toThrow('Commit failed');
    expect(git(repo.root, 'log', '-1', '--no-show-signature', '--format=%s', 'main')).toBe('Mine');
    expect(git(repo.root, 'ls-tree', '--name-only', 'main', 'feature.txt')).toBe('');
  });

  it('finds the merge after their commit', async () => {
    const repo = createRepo(base, 'rebase');
    script(path.join(repo.root, '.git', 'hooks'), 'post-merge', [
      `[ "$(pwd -P)" = "${repo.root}" ] || exit 0`,
      ...COMMIT,
    ]);
    hangingHook(repo, 'post-commit', { in: repo.root });
    expect(await cancelInHook(repo, merge(repo, true))).toMatchObject({
      warning: 'The merge had landed when you cancelled.',
    });
    expect(git(repo.root, 'log', '-2', '--format=%s', 'main')).toBe('Squashed\nMine');
  });

  it('does not take the branch they switch to for the base', async () => {
    const repo = createRepo(base, 'rebase');
    git(repo.root, 'branch', 'copy', BRANCH);
    script(path.join(repo.root, '.git', 'hooks'), 'pre-commit', [
      `[ "$(pwd -P)" = "${repo.root}" ] || exit 0`,
      'git -c core.hooksPath=/dev/null checkout -qf copy',
    ]);
    await expect(merge(repo, true, true)).rejects.toThrow('Commit failed');
    expect(git(repo.root, 'ls-tree', '--name-only', 'main', 'feature.txt')).toBe('');
  });
});

describeOnPosix.concurrent('someone takes a squash out of the checkout before its commit', () => {
  /** Does so once git has seen that there is something to commit. It then makes an empty commit. */
  function takenOutBy({ root }: TestRepo, command: string): void {
    script(path.join(root, '.git', 'hooks'), 'pre-commit', [
      `[ "$(pwd -P)" = "${root}" ] || exit 0`,
      command,
    ]);
  }

  it.each([
    ['git reset -q --hard', ''],
    // It leaves the files.
    ['git reset -q', ''],
    ['git stash push -qm theirs', 'stash@{0}: On main: theirs'],
  ])('does not count the empty commit as the merge: %s', async (command, stashes) => {
    const repo = createRepo(base, 'rebase');
    const { branch, rest } = snapshot(repo);
    takenOutBy(repo, command);
    const { message } = (await merge(repo, true, true).catch((err: unknown) => err)) as Error;
    expect(message).toBe(
      'Commit failed: the commit that Git made in main is empty. While a hook ran, something ' +
        `took the changes out of ${repo.root} again, such as \`git stash\`.`,
    );
    expect(git(repo.root, 'log', '-2', '--format=%s', 'main')).toBe('Squashed\nbase moved on');
    expect(git(repo.root, 'diff', '--name-only', 'main~1', 'main')).toBe('');
    const now = snapshot(repo);
    expect({ branch: now.branch, rest: now.rest }).toEqual({ branch, rest: { ...rest, stashes } });
  });

  it('does not count it when it is cancelled after that either', async () => {
    const repo = createRepo(base, 'rebase');
    takenOutBy(repo, 'git stash push -q');
    hangingHook(repo, 'post-commit', { in: repo.root });
    expect(await cancelInHook(repo, merge(repo, true, true))).toEqual(new Error(MERGE_CANCELLED));
    expect(git(repo.root, 'log', '-1', '--format=%s', 'main')).toBe('Squashed');
    expect(git(repo.root, 'diff', '--name-only', 'main~1', 'main')).toBe('');
  });
});

describeOnPosix('other merges of the repository', () => {
  it('waits for a merge that hangs, until one of the two is cancelled', async () => {
    const repo = createRepo(base);
    const second = `${repo.root}/.worktrees/task/b`;
    git(repo.root, 'worktree', 'add', '-q', '-b', 'task/b', second, 'main');
    fs.writeFileSync(`${second}/b.txt`, 'b\n');
    git(second, 'add', '.');
    git(second, 'commit', '-qm', 'b');
    const before = snapshot(repo);
    hangingHook(repo, 'post-checkout', { in: repo.root });
    const mergeB = () =>
      mergeTask(repo.root, 'task/b', false, null, false, 'main', second, undefined, true);
    const running = merge(repo).catch((err: unknown) => err);
    const pid = await hookRuns(repo, running);

    // One that has not begun ends at once, and the one before it goes on.
    const waiting = mergeB();
    expect(cancelGitOperations(second)).toBe(true);
    await expect(waiting).rejects.toThrow(MERGE_CANCELLED);
    expect(isAlive(pid)).toBe(true);
    expect(cancelGitOperations(second)).toBe(true);

    const next = mergeB();
    removeHook(repo, 'post-checkout');
    expect(cancelGitOperations(repo.worktree)).toBe(true);
    expect(await running).toEqual(new Error(MERGE_CANCELLED));
    await next;
    expect(git(repo.root, 'show', 'main:b.txt')).toBe('b');
    expect(snapshot(repo).rest).toEqual(before.rest);
    expect(gitOperationsRunning()).toBe(false);
    expect(cancelGitOperations(second)).toBe(false);
  });
});

// Between groups that are not concurrent, as every test shares what it mocks.
describeOnPosix.concurrent('git that ends without cleaning up, as on Windows', () => {
  beforeAll(() => {
    const kill = process.kill.bind(process);
    vi.spyOn(process, 'kill').mockImplementation((pid, signal) =>
      kill(pid, signal === 'SIGTERM' ? 'SIGKILL' : signal),
    );
  });
  afterAll(() => {
    vi.restoreAllMocks();
  });

  const lockIn = (dir: string) =>
    path.join(git(dir, 'rev-parse', '--absolute-git-dir'), 'index.lock');

  it.each<[string, Shape, boolean, string, 'root' | 'worktree']>([
    ['switching to the base', 'fast-forward', false, 'plan.txt', 'root'],
    ['merging', 'fast-forward', false, 'feature.txt', 'root'],
    ['squashing', 'delete conflict', true, 'one.txt', 'root'],
    ['replaying the task', 'rebase', false, 'feature.txt', 'worktree'],
  ])('undoes what it had written by then: %s', async (_when, shape, squash, file, where) => {
    const repo = createRepo(base, shape);
    const before = snapshot(repo);
    hangingFilter(repo, file, repo[where]);
    const lock = lockIn(repo[where]);
    const running = cancelInHook(repo, merge(repo, squash));
    await hookRuns(repo, running);
    expect(fs.existsSync(lock)).toBe(true);
    expect(await running).toEqual(new Error(MERGE_CANCELLED));
    expect(snapshot(repo)).toEqual(before);
  });

  it('keeps a landed merge whose edits were being put back', async () => {
    const repo = createRepo(base);
    const before = snapshot(repo);
    hangingFilter(repo, 'plan.txt', repo.root, 2);
    expect(await cancelInHook(repo, merge(repo))).toMatchObject({
      warning: 'The merge had landed when you cancelled.',
    });
    expect(git(repo.root, 'show', 'main:feature.txt')).toBe('work');
    expect(snapshot(repo).rest).toEqual(before.rest);
  });

  it.each([
    ['one from before', '', 60_000],
    // As `git commit -a` has it, for as long as its hooks and the editor take.
    ['one with an index in it', 'DIRC', 0],
  ])('leaves the lock of another git alone: %s', async (_which, holds, age) => {
    const repo = createRepo(base, 'fast-forward');
    hangingHook(repo, 'post-checkout', { in: repo.root });
    const running = merge(repo).catch((err: unknown) => err);
    await hookRuns(repo, running);
    // Git holds none while a hook runs that comes after the switch, so this is someone else's.
    const lock = lockIn(repo.root);
    fs.writeFileSync(lock, holds);
    const made = new Date(Date.now() - age);
    fs.utimesSync(lock, made, made);
    expect(cancelGitOperations(repo.worktree)).toBe(true);
    await running;
    expect(fs.existsSync(lock)).toBe(true);
    fs.rmSync(lock);
    // Git could not be told to look at the edits hidden from it again. The next merge does that.
    expect(git(repo.root, 'ls-files', '-v', 'settings.txt')).toBe('s settings.txt');
    removeHook(repo, 'post-checkout');
    await merge(repo);
    expect(git(repo.root, 'ls-files', '-v', 'settings.txt')).toBe('h settings.txt');
  });
});

// Git writes a file in place, which for a large one takes a while.
describeOnPosix.concurrent('git that is stopped halfway through a file', () => {
  type Case = [string, Shape, boolean, string, 'root' | 'worktree', string];
  const cases: Case[] = [
    ['setting edits aside', 'fast-forward', false, 'notes.txt', 'root', 'no'],
    ['switching to the base', 'fast-forward', false, 'plan.txt', 'root', 'pl'],
    ['merging', 'fast-forward', false, 'feature.txt', 'root', 'wo'],
    ['squashing', 'delete conflict', true, 'one.txt', 'root', 'line 0\nli'],
    ['setting the task’s edits aside', 'rebase', false, 'plan.txt', 'worktree', 'pl'],
    ['moving the task', 'rebase', false, 'base.txt', 'worktree', 'moved'],
    ['replaying the task', 'rebase', false, 'feature.txt', 'worktree', ''],
  ];

  it.each(cases)('takes that away again: %s', async (_when, shape, squash, file, where, half) => {
    const repo = createRepo(base, shape);
    const before = snapshot(repo);
    hangingFilter(repo, file, repo[where]);
    const merging = cancelWhileHanging(repo, merge(repo, squash), () =>
      write(repo[where], file, half),
    );
    expect(await merging).toEqual(new Error(MERGE_CANCELLED));
    expect(unfinishedMergesIn(repo.root)).toEqual([]);
    expect(snapshot(repo)).toEqual(before);
  });

  // Git writes both files on its way to the base.
  it.each<['root' | 'worktree', string]>([
    ['root', 'plan.txt'],
    ['worktree', 'README.md'],
  ])('writes an ignored file again that the %s had like that', async (where, file) => {
    const repo = createRepo(base, 'rebase');
    const before = snapshot(repo);
    hangingFilter(repo, file, repo[where]);
    const merging = cancelWhileHanging(repo, merge(repo), () =>
      write(repo[where], 'alike-base.txt', 'ba'),
    );
    expect(await merging).toEqual(new Error(MERGE_CANCELLED));
    expect(snapshot(repo)).toEqual(before);
  });

  it.each([
    ['is something else', 'mine', 0],
    ['was there before', 'wo', 60_000],
  ])('leaves alone what %s', async (_what, text, age) => {
    const repo = createRepo(base);
    const before = snapshot(repo);
    hangingFilter(repo, 'feature.txt', repo.root);
    const file = path.join(repo.root, 'feature.txt');
    const merging = cancelWhileHanging(repo, merge(repo), () => {
      fs.writeFileSync(file, text);
      const written = new Date(Date.now() - age);
      fs.utimesSync(file, written, written);
    });
    expect(await merging).toEqual(new Error(MERGE_CANCELLED));
    expect(read(file)).toBe(text);
    fs.rmSync(file);
    expect(snapshot(repo)).toEqual(before);
  });

  // It writes on to where that file was. An empty one is the beginning of any other.
  it('leaves alone what a command has just begun to write while a hook runs', async () => {
    const repo = createRepo(base, 'rebase');
    hangingHook(repo, 'pre-rebase', { in: repo.worktree });
    const merging = cancelWhileHanging(repo, merge(repo), () => {
      write(repo.worktree, 'base.txt', '');
      write(repo.worktree, 'README.md', '');
    });
    expect(await merging).toEqual(new Error(MERGE_CANCELLED));
    expect(read(path.join(repo.worktree, 'base.txt'))).toBe('');
    expect(read(path.join(repo.worktree, 'README.md'))).toBe('');
  });

  it('leaves alone what git refuses to write over', async () => {
    const repo = createRepo(base, 'rebase');
    const hook = path.join(repo.root, '.git', 'hooks', 'pre-rebase');
    fs.writeFileSync(hook, '#!/bin/sh\n: > base.txt\n', { mode: 0o755 });
    await expect(merge(repo)).rejects.toThrow('would be overwritten');
    expect(read(path.join(repo.worktree, 'base.txt'))).toBe('');
  });
});

// As the system does when memory runs out.
describeOnPosix.concurrent('git that something else kills', () => {
  const parentOf = (pid: number) =>
    Number(execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8' }));

  it.each<[string, Shape, boolean, string, 'root' | 'worktree']>([
    ['switching to the base', 'fast-forward', false, 'plan.txt', 'root'],
    ['merging', 'fast-forward', false, 'feature.txt', 'root'],
    ['squashing', 'delete conflict', true, 'one.txt', 'root'],
    ['replaying the task', 'rebase', false, 'feature.txt', 'worktree'],
  ])('undoes what it had written by then: %s', async (_when, shape, squash, file, where) => {
    const repo = createRepo(base, shape);
    const before = snapshot(repo);
    hangingFilter(repo, file, repo[where]);
    const merging = merge(repo, squash).catch((err: unknown) => err);
    const filter = await hookRuns(repo, merging);
    process.kill(parentOf(filter), 'SIGKILL');
    expect(String(await merging)).toContain('Git ended unexpectedly (SIGKILL).');
    expect(isAlive(filter)).toBe(false);
    expect(snapshot(repo)).toEqual(before);
  });

  it('ends the hook that would go on without it', async () => {
    const repo = createRepo(base, 'rebase');
    const before = snapshot(repo);
    hangingHook(repo, 'pre-commit', { in: repo.root });
    const merging = merge(repo, true).catch((err: unknown) => String(err));
    const hook = await hookRuns(repo, merging);
    process.kill(parentOf(parentOf(hook)), 'SIGKILL');
    expect(await merging).toBe(
      'Error: Commit failed: Git ended unexpectedly (SIGKILL). The system does that when memory ' +
        'runs out. The last output was: waiting for the lint server',
    );
    expect(isAlive(hook)).toBe(false);
    expect(snapshot(repo)).toEqual(before);
  });

  it('counts a merge that is in by then', async () => {
    const repo = createRepo(base);
    const before = snapshot(repo);
    hangingHook(repo, 'post-merge', { in: repo.root });
    const merging = merge(repo);
    const hook = await hookRuns(repo, merging);
    process.kill(parentOf(parentOf(hook)), 'SIGKILL');
    expect((await merging).warning).toBe(
      'Git ended unexpectedly afterwards, maybe before a hook that runs then was done.',
    );
    expect(git(repo.root, 'show', 'main:feature.txt')).toBe('work');
    expect(snapshot(repo).rest).toEqual(before.rest);
  });
});

describeOnPosix('someone who is quicker than the next command', () => {
  afterEach(() => {
    meanwhile.before = undefined;
  });

  it('keeps what they save while the merge is undone', async () => {
    const repo = createRepo(base, 'merge commit');
    const before = snapshot(repo);
    hangingHook(repo, 'pre-merge-commit', { in: repo.root });
    const { message } = (await cancelWhileHanging(repo, merge(repo), () => {
      meanwhile.act = () => write(repo.root, 'README.md', 'saved just now\n');
      meanwhile.before = (args) => args.includes('reset');
    })) as Error;
    expect(meanwhile.before).toBeUndefined();
    expect(message).toContain(`Edits made meanwhile to README.md in ${repo.root} are saved`);
    expect(git(repo.root, 'show', 'stash@{0}:README.md')).toBe('saved just now');
    git(repo.root, 'stash', 'drop', '-q');
    expect(snapshot(repo)).toEqual(before);
  });

  it.each([
    ['merge commit', false],
    ['rebase', true],
  ] as const)('merges only the commits it began with (%s)', async (shape, squash) => {
    const repo = createRepo(base, shape);
    let head = '';
    meanwhile.act = () => {
      head = git(repo.worktree, 'rev-parse', 'HEAD');
      write(repo.worktree, 'late.txt', 'late\n');
      git(repo.worktree, 'add', 'late.txt');
      git(repo.worktree, 'commit', '-qm', 'late');
    };
    meanwhile.before = (args) =>
      args.includes('merge') && args.includes('--') && args.includes('--squash') === squash;
    expect((await merge(repo, squash)).merged_head).toBe(head);
    expect(git(repo.root, 'show', 'main:feature.txt')).toBe('work');
    expect(git(repo.root, 'ls-tree', '--name-only', 'main', 'late.txt')).toBe('');
    if (!squash)
      expect(git(repo.root, 'log', '-1', '--format=%s', 'main')).toBe(`Merge branch '${BRANCH}'`);
  });

  /** Merges no other commit than the one that is `approved`. */
  const mergeApproved = (
    { root, worktree }: TestRepo,
    approved: { head: string },
    squash = false,
  ) =>
    mergeTask(
      ...([root, BRANCH, squash, 'Squashed', false, 'main', worktree] as const),
      ...([undefined, true, {}, { approved }] as const),
    );
  const isNotApproved = 'The branch has new commits since it was approved; nothing was merged.';

  // It has compared the two by then, but a hook or a commit in the checkout may hold it up.
  it.each([
    ['fast-forward', false],
    ['rebase', false],
    ['merge commit', false],
    ['rebase', true],
  ] as const)('merges nothing but the approved commit (%s, squash %s)', async (shape, squash) => {
    const repo = createRepo(base, shape);
    const { main, branch, rest } = snapshot(repo);
    meanwhile.act = () => git(repo.worktree, 'commit', '-qm', 'late', '--allow-empty');
    meanwhile.before = (args) => args.includes('checkout');
    const merging = mergeApproved(repo, { head: branch }, squash);
    await expect(merging).rejects.toThrow(isNotApproved);
    expect(snapshot(repo)).toMatchObject({ main, rest: { dev: rest.dev, root: rest.root } });
    expect(snapshot(repo).rest.stashes).toBe('');

    git(repo.worktree, 'stash', '-q');
    git(repo.worktree, 'reset', '-q', '--hard', branch);
    git(repo.worktree, 'stash', 'pop', '-q');
    await mergeApproved(repo, { head: branch }, squash);
    expect(git(repo.root, 'show', 'main:feature.txt')).toBe('work');
  });

  it.each([
    ['post-checkout', ['late', 'work']],
    ['post-rewrite', ['late', 'work']],
    // The rebase drops the approved commit, so that there are not more than before.
    ['post-checkout', ['late']],
  ])(
    'merges nothing that is committed while it rebases the approved commit (%s, then %s)',
    async (hook, left) => {
      const repo = createRepo(base, 'rebase');
      if (!left.includes('work')) {
        const other = path.join(repo.state, 'main');
        git(repo.root, 'worktree', 'add', '-q', other, 'main');
        git(other, 'cherry-pick', BRANCH);
        git(repo.root, 'worktree', 'remove', other);
      }
      const { main, branch, rest } = snapshot(repo);
      hangingHook(repo, hook, { in: repo.worktree });
      const merging = mergeApproved(repo, { head: branch }).catch((err: unknown) => err);
      await hookRuns(repo, merging);
      // The approved commit is not from the same second, except in a test.
      const later = new Date(Date.now() + 60_000).toISOString();
      git(repo.worktree, 'commit', '-qm', 'late', '--allow-empty', `--date=${later}`);
      releaseHook(repo);
      expect(await merging).toEqual(new Error(isNotApproved));
      const after = snapshot(repo);
      expect(after.main).toBe(main);
      expect(after.rest).toEqual(rest);
      const log = git(repo.root, 'log', '--format=%s', `main..${BRANCH}`);
      expect(log.split('\n').sort()).toEqual(left);
    },
  );

  it('still merges the approved commit when the first try got no further than its rebase', async () => {
    const repo = createRepo(base, 'rebase');
    const approved = { head: snapshot(repo).branch };
    const lock = path.join(repo.root, '.git', 'index.lock');
    meanwhile.act = () => {
      write(repo.root, '.git/index.lock', '');
      setTimeout(() => fs.rmSync(lock), 300);
    };
    meanwhile.before = (args) => args.includes('--ff-only');
    await expect(mergeApproved(repo, approved)).rejects.toThrow('index.lock');
    expect(approved.head).toBe(snapshot(repo).branch);
    await mergeApproved(repo, approved);
    expect(git(repo.root, 'show', 'main:feature.txt')).toBe('work');
  });
});

describeOnPosix('the time limit', () => {
  afterEach(() => {
    limit.ms = undefined;
  });

  it('ends a merge that hangs, and says what it waited for', async () => {
    const repo = createRepo(base, 'rebase');
    const before = snapshot(repo);
    hangingHook(repo, 'pre-commit', { in: repo.root });
    limit.ms = 1_500;
    const merging = merge(repo, true);
    await expect(merging).rejects.toThrow(
      'Commit failed: Git did not finish within 1.5 s and was stopped. A hook of this ' +
        'repository, or commit signing, may be waiting for something. The last output was: ' +
        'waiting for the lint server',
    );
    expect(isAlive(await hookRuns(repo, merging))).toBe(false);
    expect(snapshot(repo)).toEqual(before);
  });

  it('ends a merge driver that hangs, also while it undoes the merge', async () => {
    const repo = createRepo(base, 'conflict');
    const before = snapshot(repo);
    hangingDriver(repo, 'README.md');
    limit.ms = 1_500;
    await expect(merge(repo, true)).rejects.toThrow('Git did not finish within 1.5 s');
    expect(snapshot(repo)).toEqual(before);
  });

  it('counts a merge as landed whose last hook hangs', async () => {
    const repo = createRepo(base);
    const before = snapshot(repo);
    hangingHook(repo, 'post-merge', { in: repo.root });
    limit.ms = 1_500;
    const landed = await merge(repo, false, true);
    expect(landed.warning).toBe(
      'A hook that runs afterwards did not finish in time and was stopped.',
    );
    // The edits in its worktree are what keeps the task, not the hook.
    expect(landed.kept).toEqual([expect.stringMatching(/^The worktree has .*plan\.txt/)]);
    expect(git(repo.root, 'show', 'main:feature.txt')).toBe('work');
    expect(snapshot(repo).rest).toEqual(before.rest);
  });
});

describeOnPosix('quitting the app', () => {
  it('has the next start say where edits were saved', async () => {
    const repo = createRepo(base, 'merge commit');
    hangingHook(repo, 'pre-merge-commit', { in: repo.root });
    const merging = merge(repo).catch((err: unknown) => err);
    await hookRuns(repo, merging);
    write(repo.root, 'README.md', 'edited meanwhile\n');
    await stopGitOperations();
    await merging;
    // As `reopenMerges` does.
    const left = openMergeJournal(path.join(base, 'merge-journal.json'));
    const [said] = await recoverMerges(left);
    expect(said).toContain(`Edits made meanwhile to README.md in ${repo.root} are saved`);
  });

  it('stops everything git does, and waits until it is undone', async () => {
    const repo = createRepo(base);
    const before = snapshot(repo);
    hangingHook(repo, 'post-checkout', { in: repo.root });
    const merging = merge(repo).catch((err: unknown) => err);
    const pid = await hookRuns(repo, merging);
    const waiting = commitAll(repo.worktree, 'More work').catch((err: unknown) => err);
    expect(gitOperationsRunning()).toBe(true);
    await stopGitOperations();
    expect(isAlive(pid)).toBe(false);
    expect(gitOperationsRunning()).toBe(false);
    expect(await merging).toEqual(new Error(MERGE_CANCELLED));
    expect(await waiting).toMatchObject({ message: 'Cancelled.' });
    expect(snapshot(repo)).toEqual(before);
  });

  it('undoes a switch of branches that git had begun', async () => {
    const repo = createRepo(base);
    const before = snapshot(repo);
    hangingFilter(repo, 'plan.txt', repo.root);
    const switching = checkoutBranch(repo.root, 'main').catch((err: unknown) => err);
    const pid = await hookRuns(repo, switching);
    await stopGitOperations();
    expect(isAlive(pid)).toBe(false);
    expect(await switching).toMatchObject({ message: 'Cancelled.' });
    expect(snapshot(repo)).toEqual(before);
  });

  it('does not wait longer than it is told to', async () => {
    const repo = createRepo(base);
    // Ignores the first signal, as a hook that cleans up may.
    hangingHook(repo, 'pre-commit', { in: repo.worktree, first: "trap '' TERM" });
    const committing = commitAll(repo.worktree, 'More work').catch((err: unknown) => err);
    await hookRuns(repo, committing);
    const started = Date.now();
    await stopGitOperations(200);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(gitOperationsRunning()).toBe(true);
    releaseHook(repo);
    await committing;
  });
});

describeOnPosix('Commit all', () => {
  afterEach(() => {
    limit.ms = undefined;
  });

  it('does not hold up the merge of another task', async () => {
    const repo = createRepo(base);
    const other = path.join(repo.root, '.worktrees', 'other');
    git(repo.root, 'worktree', 'add', '-q', '-b', 'task/other', other, 'main');
    write(other, 'other.txt', 'other\n');
    hangingHook(repo, 'pre-commit', { in: other });
    const committing = commitAll(other, 'Other work');
    await hookRuns(repo, committing);
    await merge(repo);
    expect(git(repo.root, 'show', 'main:feature.txt')).toBe('work');
    expect(git(other, 'log', '-1', '--format=%s')).not.toBe('Other work');
    releaseHook(repo);
    await committing;
    expect(git(other, 'log', '-1', '--format=%s')).toBe('Other work');
  });

  it('lets a merge be cancelled that waits for it', async () => {
    const repo = createRepo(base);
    hangingHook(repo, 'pre-commit', { in: repo.root });
    const committing = commitAll(repo.root, 'Work on dev');
    await hookRuns(repo, committing);
    const merging = merge(repo).catch((err: unknown) => err);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(cancelGitOperations(repo.worktree)).toBe(true);
    expect(await merging).toMatchObject({ message: MERGE_CANCELLED });
    releaseHook(repo);
    await committing;
    expect(git(repo.root, 'log', '-1', '--format=%s', 'dev')).toBe('Work on dev');
  });

  it('does not hold up others once a merge that waited for it is cancelled', async () => {
    const repo = createRepo(base);
    const other = path.join(repo.root, '.worktrees', 'other');
    git(repo.root, 'worktree', 'add', '-q', '-b', 'task/other', other, 'main');
    write(other, 'other.txt', 'other\n');
    git(other, 'add', '.');
    git(other, 'commit', '-qm', 'Other work');
    hangingHook(repo, 'pre-commit', { in: repo.worktree });
    const committing = commitAll(repo.worktree, 'More work');
    await hookRuns(repo, committing);
    const merging = merge(repo).catch((err: unknown) => err);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(cancelGitOperations(repo.worktree)).toBe(true);
    expect(await merging).toMatchObject({ message: MERGE_CANCELLED });
    await mergeTask(repo.root, 'task/other', false, null, false, 'main', other, undefined, true);
    expect(git(repo.root, 'show', 'main:other.txt')).toBe('other');
    expect(git(repo.worktree, 'log', '-1', '--format=%s')).not.toBe('More work');
    releaseHook(repo);
    await committing;
    expect(git(repo.worktree, 'log', '-1', '--format=%s')).toBe('More work');
  });

  it('gives up on a hook that hangs, unless the commit is in by then', async () => {
    const repo = createRepo(base);
    const { branch } = snapshot(repo);
    hangingHook(repo, 'pre-commit', { in: repo.worktree });
    limit.ms = 1_500;
    // Nothing but the time limit ends it: Cancel is for what the user sees running in Finish.
    const committing = commitAll(repo.worktree, 'More work');
    expect(cancelGitOperations(repo.worktree)).toBe(false);
    await expect(committing).rejects.toThrow('waiting for the lint server');
    expect(snapshot(repo).branch).toBe(branch);

    removeHook(repo, 'pre-commit');
    hangingHook(repo, 'post-commit', { in: repo.worktree });
    await commitAll(repo.worktree, 'More work');
    expect(git(repo.worktree, 'log', '-1', '--format=%s')).toBe('More work');
  });

  it('gives up on a filter that hangs', async () => {
    const repo = createRepo(base);
    const before = snapshot(repo);
    hangingFilter(repo, 'draft.txt', repo.worktree, 1, 'clean');
    limit.ms = 1_500;
    const committing = commitAll(repo.worktree, 'More work').catch((err: unknown) => err);
    const pid = await hookRuns(repo, committing);
    expect(await committing).toMatchObject({
      message: expect.stringContaining('Git did not finish within 1.5 s and was stopped.'),
    });
    expect(isAlive(pid)).toBe(false);
    expect(snapshot(repo).branch).toBe(before.branch);
  });
});
