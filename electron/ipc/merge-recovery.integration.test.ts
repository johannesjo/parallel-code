// Integration test against real git: the app is killed in the middle of a merge,
// at each step of it and while git waits for a hook. The next start has to put
// everything back, whatever the merge had done by then.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { execFileSync, spawn } from 'child_process';
import { once } from 'events';
import { buildSync } from 'esbuild';
import fs from 'fs';
import path from 'path';
import { operationSetting } from './git-exec.js';
import { rebaseTask } from './git.js';
import { skipFiles } from './hidden-edits.js';
import { recoverMerges } from './merge-checkout.js';
import { newMerge, noteMerge } from './merge-journal.js';
import { noteProgress } from './merge-undo.js';
import { withCheckoutLock } from './repo-lock.js';
import {
  BRANCH,
  createRepo,
  EDITED_BOARD,
  git,
  hangingDriver,
  hangingFilter,
  hangingHook,
  hookRuns,
  isAlive,
  read,
  releaseHook,
  removeHook,
  type Shape,
  snapshot,
  tempFolder,
  type TestRepo,
  withoutChanges,
  withoutHidden,
  write,
} from './merge-test-helpers.js';

// Each case runs git a hundred times or more, on machines that may be busy.
vi.setConfig({ testTimeout: 120_000 });

type Action = 'merge' | 'squash' | 'rebase' | 'merge-base' | 'recover';

/** What someone adds to the board while the merge runs. */
const CARD = '- [ ] Added during the merge\n';

/** What the app does here: one action per process, which can be killed. */
const APP = `
  import fs from 'fs';
  import { mergeBaseIntoTask, mergeTask, rebaseTask } from './git.js';
  import { readKanbanBoard, writeKanbanBoard } from './kanban.js';
  import { recoverMerges, reopenMerges } from './merge-checkout.js';
  import { markSandboxedCheckout, markSandboxedWorktree } from './sandboxed-worktrees.js';

  const [action, root, worktree, state] = process.argv.slice(2);
  if (fs.existsSync(state + '/docker')) {
    markSandboxedCheckout(root);
    markSandboxedWorktree(worktree);
  }
  const interrupted = reopenMerges(state + '/merge-journal.json');
  // Someone moves a card while the merge runs.
  globalThis.editBoard = () => {
    if (fs.existsSync(state + '/edited')) return;
    const board = readKanbanBoard(root);
    writeKanbanBoard(root, board + ${JSON.stringify(CARD)}, board);
    fs.writeFileSync(state + '/edited', '');
  };
  const merge = (squash) =>
    mergeTask(root, '${BRANCH}', squash, squash ? 'Squashed' : null, false, 'main', worktree, undefined, true);
  const actions = {
    merge: () => merge(false),
    squash: () => merge(true),
    rebase: () => rebaseTask(worktree, 'main'),
    'merge-base': () => mergeBaseIntoTask(worktree, 'main'),
    recover: () => recoverMerges(interrupted),
  };
  actions[action]().then(
    (result) => console.log(JSON.stringify(result ?? null)),
    (err) => {
      console.error(err);
      process.exitCode = 1;
    },
  );
`;

/**
 * Loaded first: kills the process before the step CRASH_AT, by its number or by
 * a part of its command; with 0, prints how many it took. A step changes a
 * repository, the board or the journal.
 */
const CRASH = `
  const fs = require('fs');
  const { ChildProcess } = require('child_process');
  const crashAt = JSON.parse(process.env.CRASH_AT);
  let steps = 0;
  const step = (command) => {
    steps += 1;
    if (typeof crashAt === 'string' ? command?.includes(crashAt) : steps === crashAt)
      process.kill(process.pid, 'SIGKILL');
  };
  const CHANGES =
    / (checkout|clean|commit|merge|read-tree -m|rebase|reset|restore|symbolic-ref HEAD|update-index --(no-)?skip-worktree|update-ref|stash (apply|drop|push))( |$)/;
  const start = ChildProcess.prototype.spawn;
  ChildProcess.prototype.spawn = function (options) {
    const command = options.args.join(' ');
    if (CHANGES.test(command)) step(command);
    if (/ checkout --\\S+ main --$/.test(command)) globalThis.editBoard();
    return start.call(this, options);
  };
  for (const [from, name] of [[fs, 'renameSync'], [fs, 'rmSync'], [fs.promises, 'rm']]) {
    const original = from[name];
    from[name] = (...args) => {
      step();
      return original(...args);
    };
  }
  if (crashAt === 0) process.on('exit', () => console.error('steps: ' + steps));
`;

let base: string;
let app: string[];
beforeAll(() => {
  base = tempFolder('merge-recovery-it-');
  const bundle = path.join(base, 'app.cjs');
  buildSync({
    stdin: { contents: APP, loader: 'js', resolveDir: __dirname },
    outfile: bundle,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    logLevel: 'silent',
  });
  write(base, 'crash.cjs', CRASH);
  app = ['-r', path.join(base, 'crash.cjs'), bundle];
});
afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

/** Runs the app until it is done, or `crashAt` or the caller kills it. */
function run(
  repo: TestRepo,
  action: Action,
  crashAt: number | string | null = null,
  env: NodeJS.ProcessEnv = {},
) {
  const child = spawn(process.execPath, [...app, action, repo.root, repo.worktree, repo.state], {
    env: { ...process.env, ...env, CRASH_AT: JSON.stringify(crashAt) },
  });
  let out = '';
  let err = '';
  child.stdout.on('data', (chunk) => (out += chunk));
  child.stderr.on('data', (chunk) => (err += chunk));
  /** `result` is undefined when it was killed or failed; `err` then says why. */
  const ended = new Promise<{ killed: boolean; result: unknown; err: string }>((resolve) =>
    child.on('close', (code, signal) =>
      resolve({
        killed: signal === 'SIGKILL',
        result: code === 0 ? JSON.parse(out) : undefined,
        err,
      }),
    ),
  );
  return { child, ended };
}

const journal = (repo: TestRepo) => path.join(repo.state, 'merge-journal.json');

/** Starts the app again, and returns what it reports. It may have to leave something for later. */
async function restart(repo: TestRepo, leaves = false): Promise<string[]> {
  const { result, err } = await run(repo, 'recover').ended;
  expect(err).toBe('');
  expect(fs.existsSync(journal(repo))).toBe(leaves);
  return result as string[];
}

/** What the restarted app reports of a merge or update it could put everything back from. */
const report = (repo: TestRepo, action: Action, done: boolean) =>
  action === 'merge' || action === 'squash'
    ? `“${BRANCH}” ${done ? 'had been' : 'was not'} merged into main. ` +
      `Your branch and uncommitted changes in ${repo.root} are back in place.`
    : `“${BRANCH}” ${done ? 'had been' : 'was not'} updated from main.`;

/**
 * Checks that what git was asked to do either is done or left no trace, and
 * that nothing else changed. Resolves to which of the two it was.
 */
function expectPutBack(
  repo: TestRepo,
  action: Action,
  before: ReturnType<typeof snapshot>,
): boolean {
  // Killed in the middle of an atomic write: its temp file stays, the target is whole.
  for (const name of fs.readdirSync(repo.root))
    if (name.startsWith('.parallel-code-atomic-')) fs.rmSync(path.join(repo.root, name));
  const after = snapshot(repo);
  const merges = action === 'merge' || action === 'squash';
  const updated = after.branch !== before.branch;
  // A rebase that is through stays, as after a merge that fails.
  if (updated) expect(git(repo.root, 'merge-base', before.main, BRANCH)).toBe(before.main);
  const landed = git(repo.root, 'ls-tree', '--name-only', 'main', 'feature.txt') !== '';
  // Behind its upstream, the base may have caught up with that already, which prepares a squash.
  if (!landed && after.main !== before.main)
    expect(after.main).toBe(git(repo.root, 'rev-parse', 'refs/remotes/origin/main'));
  if (!merges) expect(landed).toBe(false);
  const files = { ...before.rest.root.files };
  if (fs.existsSync(path.join(repo.state, 'edited'))) files['KANBAN.md'] += CARD;
  expect(after.rest).toEqual({ ...before.rest, root: { ...before.rest.root, files } });
  return merges ? landed : updated;
}

/** Calls `check` with each number from 1 to `count`, a few at a time. */
async function each(count: number, check: (n: number) => Promise<void>): Promise<void> {
  let next = 1;
  const worker = async () => {
    while (next <= count) await check(next++);
  };
  await Promise.all(Array.from({ length: 4 }, worker));
}

// Hooks here are shell scripts, and only POSIX has a signal to kill with.
const describeOnPosix = describe.skipIf(process.platform === 'win32');

describeOnPosix('killed at any step', () => {
  it.each<[Action, Shape, 'Docker' | 'edited where the base has changes' | undefined]>([
    ['merge', 'renames', undefined],
    ['squash', 'behind', undefined],
    ['rebase', 'conflict', undefined],
    ['merge-base', 'delete conflict', undefined],
    ['merge-base', 'conflict', 'edited where the base has changes'],
    ['squash', 'behind', 'Docker'],
    ['merge-base', 'merge commit', 'Docker'],
  ])('of a %s (%s, %s)', async (action, shape, special) => {
    const create = () => {
      const repo = createRepo(base, shape);
      if (special === 'edited where the base has changes') {
        // The task has renamed it, and the base changed it under its old name.
        const file = path.join(repo.worktree, 'new-moved.txt');
        const edited = (read(file) ?? '').replace('line 12', 'line 12, not committed');
        expect(edited).toContain('not committed');
        fs.writeFileSync(file, edited);
      }
      if (special === 'Docker') {
        write(repo.state, 'docker', '');
        withoutChanges(repo);
      }
      return repo;
    };
    const { err } = await run(create(), action, 0).ended;
    const steps = Number(/^steps: (\d+)$/m.exec(err)?.[1]);
    expect(steps).toBeGreaterThan(3);
    const done: number[] = [];
    await each(steps, async (step) => {
      const repo = create();
      const before = snapshot(repo);
      const again = 1 + (step % 5);
      try {
        expect((await run(repo, action, step).ended).killed).toBe(true);
        // The next start may be killed as well, before it has put everything back.
        const { killed, result } = await run(repo, 'recover', again).ended;
        const outcomes = killed ? await restart(repo) : (result as string[]);
        const isDone = expectPutBack(repo, action, before);
        if (isDone) done.push(step);
        const told = report(repo, action, isDone);
        // Killed again, the first may have dealt with some of it already.
        for (const outcome of outcomes) expect(outcome).toContain(told.split('. ')[0]);
        if (outcomes.length > 0 && !killed) expect(outcomes).toEqual([told]);
      } catch (cause) {
        throw new Error(
          `step ${step} of ${steps}, then ${again} of the recovery: ${String(cause)}`,
        );
      }
    });
    // No crash after the merge has landed takes it back.
    done.sort((a, b) => a - b);
    if (shape.includes('conflict')) expect(done).toEqual([]);
    else expect(done.length).toBeGreaterThan(0);
    expect(done).toEqual(Array.from(done, (_, i) => steps - done.length + 1 + i));
  });
});

/** Gives main a submodule, which is newer on dev and has edits of its own there. */
function addSubmodule({ root }: TestRepo): void {
  const lib = path.join(root, 'lib');
  git(root, 'stash', 'push', '-q');
  git(root, 'checkout', '-q', 'main');
  git(root, 'init', '-q', lib);
  git(lib, 'config', 'user.email', 'test@test.local');
  git(lib, 'config', 'user.name', 'Test');
  write(lib, 'lib.txt', 'one\n');
  git(lib, 'add', '.');
  git(lib, 'commit', '-qm', 'one');
  git(root, 'add', 'lib');
  git(root, 'commit', '-qm', 'add lib');
  git(root, 'checkout', '-q', 'dev');
  git(root, 'merge', '-q', '--no-edit', 'main');
  write(lib, 'lib.txt', 'two\n');
  git(lib, 'commit', '-qam', 'two');
  git(root, 'commit', '-qam', 'newer lib');
  git(root, 'stash', 'pop', '-q', '--index');
  write(lib, 'lib.txt', 'edited by hand\n');
}

/** Kills the app while git waits for a hook. */
async function crashInHook(repo: TestRepo, action: Action): Promise<number> {
  const { child, ended } = run(repo, action);
  const pid = await hookRuns(repo, ended);
  child.kill('SIGKILL');
  expect((await ended).killed).toBe(true);
  // Git outlives the app, and so does the hook it waits for.
  expect(isAlive(pid)).toBe(true);
  return pid;
}

describeOnPosix.concurrent('killed while git waits for a hook', () => {
  it.each<[Action, Shape, string, 'root' | 'worktree', boolean]>([
    ['merge', 'rebase', 'post-checkout', 'root', false],
    ['merge', 'rebase', 'pre-rebase', 'worktree', false],
    ['merge', 'rebase', 'post-checkout', 'worktree', false],
    ['merge', 'merge commit', 'pre-merge-commit', 'root', false],
    ['merge', 'merge commit', 'post-merge', 'root', true],
    ['squash', 'rebase', 'post-merge', 'root', false],
    ['squash', 'rebase', 'pre-commit', 'root', false],
    ['squash', 'rebase', 'post-commit', 'root', true],
    ['rebase', 'rebase', 'pre-rebase', 'worktree', false],
    ['merge-base', 'rebase', 'commit-msg', 'worktree', false],
    ['merge-base', 'rebase', 'post-merge', 'worktree', true],
  ])('stops it and puts everything back (%s, %s, %s)', async (action, shape, hook, where, done) => {
    const repo = createRepo(base, shape);
    const before = snapshot(repo);
    hangingHook(repo, hook, { in: repo[where] });
    const pid = await crashInHook(repo, action);
    expect(await restart(repo)).toEqual([report(repo, action, done)]);
    expect(isAlive(pid)).toBe(false);
    expect(expectPutBack(repo, action, before)).toBe(done);
  });

  it.each([
    ['setting edits aside', 1, false],
    ['putting them back', 2, true],
  ])('stops it as well while it writes files: %s', async (_when, nth, done) => {
    const repo = createRepo(base, 'merge commit');
    const before = snapshot(repo);
    hangingFilter(repo, 'notes.txt', repo.root, nth);
    const pid = await crashInHook(repo, 'merge');
    expect(await restart(repo)).toEqual([report(repo, 'merge', done)]);
    expect(isAlive(pid)).toBe(false);
    expect(expectPutBack(repo, 'merge', before)).toBe(done);
  });

  it('puts a worktree on no branch back', async () => {
    const repo = createRepo(base, 'rebase');
    git(repo.worktree, 'checkout', '-q', '--detach');
    const before = snapshot(repo);
    hangingHook(repo, 'post-checkout', { in: repo.worktree });
    await crashInHook(repo, 'rebase');
    expect(await restart(repo)).toEqual([
      `“commit ${before.rest.worktree.head.slice(0, 7)}” was not updated from main.`,
    ]);
    expect(snapshot(repo)).toEqual(before);
  });

  it.each(['post-checkout', 'pre-merge-commit'])('leaves submodules alone (%s)', async (hook) => {
    const repo = createRepo(base, 'merge commit');
    addSubmodule(repo);
    const before = snapshot(repo);
    expect(before.rest.root.status).toContain(' M lib');
    hangingHook(repo, hook, { in: repo.root });
    await crashInHook(repo, 'merge');
    expect(await restart(repo)).toEqual([report(repo, 'merge', false)]);
    expect(expectPutBack(repo, 'merge', before)).toBe(false);
    expect(read(path.join(repo.root, 'lib', 'lib.txt'))).toBe('edited by hand\n');
  });

  it('knows of a squash whose files a hook had formatted', async () => {
    const repo = createRepo(base, 'rebase');
    const before = snapshot(repo);
    const lines = ['#!/bin/sh', 'echo formatted > feature.txt', 'git add feature.txt'];
    const hook = path.join(repo.root, '.git', 'hooks', 'pre-commit');
    fs.writeFileSync(hook, lines.join('\n'), { mode: 0o755 });
    hangingHook(repo, 'post-commit', { in: repo.root });
    await crashInHook(repo, 'squash');
    expect(await restart(repo)).toEqual([report(repo, 'squash', true)]);
    expect(git(repo.root, 'show', 'main:feature.txt')).toBe('formatted');
    expect(expectPutBack(repo, 'squash', before)).toBe(true);
  });

  it('knows of a merge git finished without the app', async () => {
    const repo = createRepo(base, 'merge commit');
    const before = snapshot(repo);
    hangingHook(repo, 'pre-merge-commit', { in: repo.root });
    await crashInHook(repo, 'merge');
    releaseHook(repo);
    await vi.waitFor(
      () => expect(git(repo.root, 'rev-parse', 'main')).not.toBe(before.main),
      5_000,
    );
    expect(await restart(repo)).toEqual([report(repo, 'merge', true)]);
    expect(expectPutBack(repo, 'merge', before)).toBe(true);
  });

  it('saves what a hook had changed by then', async () => {
    const repo = createRepo(base, 'merge commit');
    const before = snapshot(repo);
    hangingHook(repo, 'pre-merge-commit', {
      in: repo.root,
      first: 'echo formatted > feature.txt',
    });
    await crashInHook(repo, 'merge');
    const [outcome] = await restart(repo);
    const name = /saved in the stash “(.+)”/.exec(outcome)?.[1];
    expect(name).toMatch(/^Parallel Code: unfinished merge of task\/a /);
    expect(git(repo.root, 'show', 'stash@{0}:feature.txt')).toBe('formatted');
    expect(git(repo.root, 'stash', 'list')).toContain(name);
    git(repo.root, 'stash', 'drop', '-q');
    expect(expectPutBack(repo, 'merge', before)).toBe(false);
  });
});

/** The process group of `pid`. */
const groupOf = (pid: number) =>
  Number(execFileSync('ps', ['-o', 'pgid=', '-p', String(pid)], { encoding: 'utf8' }));

/** Kills git where it hangs, and the app with it: as in a power cut, and always on Windows. */
async function crashWithGit(repo: TestRepo, action: Action): Promise<void> {
  const { child, ended } = run(repo, action);
  const group = groupOf(await hookRuns(repo, ended));
  expect(group).not.toBe(groupOf(process.pid));
  child.kill('SIGKILL');
  process.kill(-group, 'SIGKILL');
  expect((await ended).killed).toBe(true);
}

describeOnPosix.concurrent('killed together with git, among the files it was writing', () => {
  it.each<[string, Action, Shape, string, 'root' | 'worktree', number, boolean]>([
    ['setting edits aside', 'merge', 'rebase', 'notes.txt', 'root', 1, false],
    ['switching to the base', 'merge', 'rebase', 'plan.txt', 'root', 1, false],
    ['merging', 'merge', 'merge commit', 'feature.txt', 'root', 1, false],
    ['bringing the base up to date', 'squash', 'behind', 'upstream.txt', 'root', 1, false],
    ['squashing', 'squash', 'delete conflict', 'one.txt', 'root', 1, false],
    ['undoing a conflict', 'squash', 'delete conflict', 'two.txt', 'root', 1, false],
    ['switching back', 'merge', 'merge commit', 'plan.txt', 'root', 2, true],
    ['putting edits back', 'merge', 'merge commit', 'notes.txt', 'root', 2, true],
    ['setting edits aside', 'rebase', 'rebase', 'plan.txt', 'worktree', 1, false],
    ['switching to the base', 'rebase', 'rebase', 'base.txt', 'worktree', 1, false],
    ['replaying a commit', 'rebase', 'renames', 'feature.txt', 'worktree', 1, false],
    ['undoing a conflict', 'rebase', 'conflict', 'README.md', 'worktree', 3, false],
    ['putting edits back', 'rebase', 'rebase', 'plan.txt', 'worktree', 2, true],
    ['merging', 'merge-base', 'renames', 'base.txt', 'worktree', 1, false],
    ['undoing a conflict', 'merge-base', 'conflict', 'README.md', 'worktree', 2, false],
    ['putting edits back', 'merge-base', 'rebase', 'plan.txt', 'worktree', 2, true],
  ])('%s (%s, %s)', async (_when, action, shape, file, where, nth, done) => {
    const repo = createRepo(base, shape);
    const before = snapshot(repo);
    hangingFilter(repo, file, repo[where], nth);
    await crashWithGit(repo, action);
    const gitDir = git(repo[where], 'rev-parse', '--absolute-git-dir');
    expect(fs.existsSync(path.join(gitDir, 'index.lock'))).toBe(true);
    expect(await restart(repo)).toEqual([report(repo, action, done)]);
    expect(expectPutBack(repo, action, before)).toBe(done);
  });

  it.each<[string, Action, Shape, string, 'root' | 'worktree', number, string, boolean]>([
    ['setting edits aside', 'merge', 'rebase', 'notes.txt', 'root', 1, 'no', false],
    ['switching to the base', 'merge', 'rebase', 'plan.txt', 'root', 1, 'pl', false],
    ['merging', 'merge', 'merge commit', 'feature.txt', 'root', 1, 'wo', false],
    ['switching back', 'merge', 'merge commit', 'plan.txt', 'root', 2, '', true],
    ['putting edits back', 'merge', 'merge commit', 'notes.txt', 'root', 2, 'sta', true],
    ['setting edits aside', 'rebase', 'rebase', 'plan.txt', 'worktree', 1, 'pl', false],
    ['switching to the base', 'rebase', 'rebase', 'base.txt', 'worktree', 1, 'moved', false],
    ['replaying a commit', 'rebase', 'renames', 'feature.txt', 'worktree', 1, '', false],
    ['putting edits back', 'rebase', 'rebase', 'plan.txt', 'worktree', 2, 'edi', true],
    ['merging', 'merge-base', 'renames', 'base.txt', 'worktree', 1, 'mo', false],
    ['putting edits back', 'merge-base', 'rebase', 'plan.txt', 'worktree', 2, 'edi', true],
  ])(
    'halfway through one of them: %s (%s, %s)',
    async (_when, action, shape, file, where, nth, half, done) => {
      const repo = createRepo(base, shape);
      const before = snapshot(repo);
      hangingFilter(repo, file, repo[where], nth);
      await crashWithGit(repo, action);
      write(repo[where], file, half);
      const [outcome, ...others] = await restart(repo);
      expect(others).toEqual([]);
      const what = action === 'merge' ? 'merged into' : 'updated from';
      expect(outcome).toContain(
        `${done ? 'had been' : 'was not'} ${what} main. Git may not have finished writing ` +
          `${file} in ${repo[where]}. What was there is saved in the stash “Parallel Code: ` +
          `unfinished ${action === 'rebase' ? 'rebase' : 'merge'} of ${BRANCH}`,
      );
      // The same stash is not named twice, as something else.
      expect(outcome).not.toContain('Edits made meanwhile');
      expect(git(repo.root, 'show', `stash@{0}:${file}`)).toBe(half);
      git(repo.root, 'stash', 'drop', '-q');
      expect(expectPutBack(repo, action, before)).toBe(done);
    },
  );

  // Git writes both files on its way to the base.
  const toTheBase: ['root' | 'worktree', Action, string][] = [
    ['root', 'merge', 'plan.txt'],
    ['worktree', 'rebase', 'README.md'],
  ];

  it.each(toTheBase)('leaves an ignored file to who has edited it in the %s', async (...args) => {
    const [where, action, file] = args;
    const repo = createRepo(base, 'rebase');
    const before = snapshot(repo);
    hangingFilter(repo, file, repo[where]);
    await crashWithGit(repo, action);
    write(repo[where], 'alike-base.txt', 'edited since\n');
    await restart(repo);
    expect(read(path.join(repo[where], 'alike-base.txt'))).toBe('edited since\n');
    write(repo[where], 'alike-base.txt', 'base\n');
    expect(expectPutBack(repo, action, before)).toBe(false);
  });

  it.each(toTheBase)('halfway through an ignored file that the %s had', async (...args) => {
    const [where, action, file] = args;
    const repo = createRepo(base, 'rebase');
    const before = snapshot(repo);
    hangingFilter(repo, file, repo[where]);
    await crashWithGit(repo, action);
    write(repo[where], 'alike-base.txt', 'ba');
    const [outcome] = await restart(repo);
    const half = `Git may not have finished writing alike-base.txt in ${repo[where]}.`;
    expect(outcome).toContain(half);
    expect(git(repo.root, 'show', 'stash@{0}:alike-base.txt')).toBe('ba');
    git(repo.root, 'stash', 'drop', '-q');
    expect(expectPutBack(repo, action, before)).toBe(false);
  });

  it('after an ignored file that the task had like that, which the merge had changed', async () => {
    const repo = createRepo(base, 'renames');
    // The base has moved one.txt there, and the task has edited it.
    const theirs = git(repo.root, 'show', 'main:new-one.txt');
    fs.appendFileSync(path.join(repo.root, '.git', 'info', 'exclude'), '/new-one.txt\n');
    write(repo.worktree, 'new-one.txt', `${theirs}\n`);
    const before = snapshot(repo);
    hangingFilter(repo, 'new-two.txt', repo.worktree);
    await crashWithGit(repo, 'merge-base');
    expect(read(path.join(repo.worktree, 'new-one.txt'))).toContain('line 5 changed\n');
    expect(theirs).not.toContain('line 5 changed');
    await restart(repo);
    expect(expectPutBack(repo, 'merge-base', before)).toBe(false);
    expect(read(path.join(repo.worktree, 'new-one.txt'))).toBe(`${theirs}\n`);
  });

  it('after an ignored file that the task has taken out of git again, with others in it', async () => {
    const repo = createRepo(base, 'rebase');
    const file = path.join(repo.worktree, 'alike-base.txt');
    fs.writeFileSync(file, 'task\n');
    git(repo.worktree, 'add', '-f', '--', 'alike-base.txt');
    git(repo.worktree, 'commit', '-qm', 'in', '--', 'alike-base.txt');
    fs.rmSync(file);
    git(repo.worktree, 'commit', '-qm', 'out', '--', 'alike-base.txt');
    fs.writeFileSync(file, 'task\n');
    const before = snapshot(repo);
    hangingFilter(repo, 'base.txt', repo.worktree);
    await crashWithGit(repo, 'rebase');
    expect(read(file)).toBe('base\n');
    await restart(repo);
    expect(expectPutBack(repo, 'rebase', before)).toBe(false);
    expect(read(file)).toBe('task\n');
  });

  // The next start puts the old versions back, and may not get to the end of that either.
  it.each<[string, Action, Shape, string, string, string]>([
    ['merging', 'merge-base', 'renames', 'new-two.txt', 'one.txt', 'line 0\nline 1'],
    ['replaying a commit', 'rebase', 'renames', 'new-two.txt', 'new-one.txt', 'line 0 changed\nli'],
  ])(
    'and then halfway through one of them as that was undone: %s (%s, %s)',
    async (_when, action, shape, file, undone, half) => {
      const repo = createRepo(base, shape);
      const before = snapshot(repo);
      hangingFilter(repo, file, repo.worktree);
      await crashWithGit(repo, action);
      for (const name of ['pid', 'runs']) fs.rmSync(path.join(repo.state, name));
      hangingFilter(repo, undone, repo.worktree);
      await crashWithGit(repo, 'recover');
      write(repo.worktree, undone, half);
      expect(await restart(repo)).toEqual([
        expect.stringMatching(
          new RegExp(
            `^“${BRANCH}” was not updated from main. Git may not have finished writing ${undone} in .* ` +
              'What was there is saved in the stash “Parallel Code: unfinished ',
          ),
        ),
      ]);
      expect(git(repo.root, 'show', `stash@{0}:${undone}`)).toBe(half);
      git(repo.root, 'stash', 'drop', '-q');
      expect(expectPutBack(repo, action, before)).toBe(false);
    },
  );

  it('while it waited for a merge driver', async () => {
    const repo = createRepo(base, 'conflict');
    // Because of those it would run the driver before it begins.
    withoutHidden(repo);
    const before = snapshot(repo);
    hangingDriver(repo, 'README.md');
    await crashWithGit(repo, 'merge-base');
    expect(git(repo.worktree, 'status', '--porcelain')).toContain('?? .merge_file_');
    releaseHook(repo);
    expect(await restart(repo)).toEqual([report(repo, 'merge-base', false)]);
    expect(expectPutBack(repo, 'merge-base', before)).toBe(false);
  });

  it('with an ignored file that it had taken over from the task, as the base has the same', async () => {
    const repo = createRepo(base, 'conflict');
    withoutHidden(repo);
    fs.appendFileSync(path.join(repo.root, '.git', 'info', 'exclude'), '/base.txt\n');
    write(repo.worktree, 'base.txt', 'moved on\n');
    const before = snapshot(repo);
    // It is on the base by then, and replays the task's commit.
    hangingDriver(repo, 'README.md');
    await crashWithGit(repo, 'rebase');
    expect(git(repo.worktree, 'ls-files', 'base.txt')).toBe('base.txt');
    releaseHook(repo);
    expect(await restart(repo)).toEqual([report(repo, 'rebase', false)]);
    expect(expectPutBack(repo, 'rebase', before)).toBe(false);
    expect(git(repo.worktree, 'ls-files', 'base.txt')).toBe('');
    expect(read(path.join(repo.worktree, 'base.txt'))).toBe('moved on\n');
  });

  it('as it began a rebase', async () => {
    const repo = createRepo(base, 'rebase');
    const before = snapshot(repo);
    expect((await run(repo, 'rebase', 'rebase --merge').ended).killed).toBe(true);
    fs.mkdirSync(path.join(git(repo.worktree, 'rev-parse', '--absolute-git-dir'), 'rebase-merge'));
    expect(await restart(repo)).toEqual([report(repo, 'rebase', false)]);
    expect(expectPutBack(repo, 'rebase', before)).toBe(false);
  });

  // Aborting the rebase then would drop the edits, which no stash holds any more.
  it.each<[Shape, boolean]>([
    ['rebase', true],
    // Nothing to do, but git before 2.44 goes through all of it where `rebase.autoSquash` is set.
    ['fast-forward', false],
  ])('as it ended a rebase, with the edits back already (%s)', async (shape, done) => {
    const repo = createRepo(base, shape);
    const before = snapshot(repo);
    hangingFilter(repo, 'plan.txt', repo.worktree, 2);
    expect((await run(repo, 'rebase', 'rebase --merge').ended).killed).toBe(true);
    // As every git does with the option of that name.
    const args = ['rebase', '--merge', '--autostash', '--autosquash', 'main'];
    const rebase = spawn('git', args, { cwd: repo.worktree, detached: true, stdio: 'ignore' });
    const ended = once(rebase, 'close');
    process.kill(-groupOf(await hookRuns(repo, ended)), 'SIGKILL');
    await ended;
    const gitDir = git(repo.worktree, 'rev-parse', '--absolute-git-dir');
    const autostash = path.join(gitDir, 'rebase-merge', 'autostash');
    expect(fs.existsSync(path.join(gitDir, 'rebase-merge', 'head-name'))).toBe(true);
    fs.rmSync(path.join(gitDir, 'index.lock'));
    git(repo.worktree, 'stash', 'apply', '-q', fs.readFileSync(autostash, 'utf8').trim());
    fs.rmSync(autostash);
    expect(await restart(repo)).toEqual([report(repo, 'rebase', done)]);
    expect(expectPutBack(repo, 'rebase', before)).toBe(done);
  });

  // Git forgets the rebase last: aborted again after this, it would drop the edits.
  it('as it took a rebase back, with the edits back already', async () => {
    const repo = createRepo(base, 'conflict');
    const before = snapshot(repo);
    expect((await run(repo, 'rebase', 'rebase --abort').ended).killed).toBe(true);
    const gitDir = git(repo.worktree, 'rev-parse', '--absolute-git-dir');
    const [notes, copy] = ['rebase-merge', 'copy'].map((name) => path.join(gitDir, name));
    fs.cpSync(notes, copy, { recursive: true });
    git(repo.worktree, 'rebase', '--abort');
    fs.rmSync(path.join(copy, 'autostash'));
    fs.renameSync(copy, notes);
    expect(await restart(repo)).toEqual([report(repo, 'rebase', false)]);
    expect(expectPutBack(repo, 'rebase', before)).toBe(false);
  });
});

describeOnPosix.concurrent('someone went on working before the next start', () => {
  /** A crash while the main checkout is on main, without the hook that led to it. */
  async function crashed(): Promise<{ repo: TestRepo; before: ReturnType<typeof snapshot> }> {
    const repo = createRepo(base, 'fast-forward');
    const before = snapshot(repo);
    hangingHook(repo, 'post-checkout', { in: repo.root });
    const pid = await crashInHook(repo, 'merge');
    removeHook(repo, 'post-checkout');
    releaseHook(repo);
    await vi.waitFor(() => expect(isAlive(pid)).toBe(false), 5_000);
    expect(git(repo.root, 'symbolic-ref', '--short', 'HEAD')).toBe('main');
    return { repo, before };
  }
  const stashed = (repo: TestRepo) => git(repo.root, 'stash', 'list', '--format=%gs');

  it('leaves edits on the base branch, and says where the others are', async () => {
    const { repo } = await crashed();
    write(repo.root, 'plan.txt', 'edited on main\n');
    const [outcome] = await restart(repo);
    expect(outcome).toContain(
      `${repo.root} is still on main, as it has uncommitted changes there now. Before the merge it was on dev.`,
    );
    expect(outcome).toContain('they are saved in the stash “Parallel Code: set aside to merge');
    expect(git(repo.root, 'symbolic-ref', '--short', 'HEAD')).toBe('main');
    expect(git(repo.root, 'show', ':plan.txt')).toBe('plan');
    expect(fs.readFileSync(path.join(repo.root, 'plan.txt'), 'utf8')).toBe('edited on main\n');
    expect(stashed(repo)).toContain('Parallel Code: set aside to merge task/a');
    expect(git(repo.root, 'show', 'stash@{0}:notes.txt')).toBe('staged, then edited');
  });

  it('stays on a branch they switched to', async () => {
    const { repo } = await crashed();
    git(repo.root, 'checkout', '-q', '-b', 'other');
    const [outcome] = await restart(repo);
    expect(git(repo.root, 'symbolic-ref', '--short', 'HEAD')).toBe('other');
    expect(outcome).not.toContain('is still on');
    expect(stashed(repo)).toContain('Parallel Code: set aside to merge task/a');
  });

  it('puts the edits back where they had switched back themselves', async () => {
    const { repo, before } = await crashed();
    git(repo.root, 'checkout', '-q', 'dev');
    // On purpose, though it is what git would have left there halfway.
    write(repo.root, 'plan.txt', 'plan\n');
    fs.rmSync(path.join(repo.root, 'dev.txt'));
    expect(await restart(repo)).toEqual([report(repo, 'merge', false)]);
    expect(git(repo.root, 'status', '--porcelain')).toContain(' D dev.txt');
    expect(read(path.join(repo.root, 'plan.txt'))).toBe('plan\n');
    git(repo.root, 'checkout', '-q', 'HEAD', '--', 'dev.txt', 'plan.txt');
    expect(expectPutBack(repo, 'merge', before)).toBe(false);
  });

  it.each<[Action, Shape, string]>([
    ['merge', 'merge commit', 'pre-merge-commit'],
    ['squash', 'rebase', 'pre-commit'],
  ])('does not take their commit for the %s', async (action, shape, hook) => {
    const repo = createRepo(base, shape);
    hangingHook(repo, hook, { in: repo.root });
    await crashWithGit(repo, action);
    removeHook(repo, hook);
    git(repo.root, 'reset', '-q', '--hard');
    write(repo.root, 'base.txt', 'theirs\n');
    git(repo.root, 'commit', '-qam', 'theirs');
    expect(await restart(repo)).toEqual([report(repo, action, false)]);
    expect(git(repo.root, 'log', '-1', '--format=%s', 'main')).toBe('theirs');
  });

  it('keeps both boards when its file was edited as well', async () => {
    const { repo } = await crashed();
    write(repo.root, 'KANBAN.md', '# Board\n\n- [ ] Someone else’s\n');
    git(repo.root, 'commit', '-qam', 'their board');
    write(repo.root, 'KANBAN.md', '# Board\n\n- [ ] Someone else’s, edited\n');
    const [outcome] = await restart(repo);
    const other = /that version is in (KANBAN .+\.md)/.exec(outcome)?.[1] ?? '';
    const board = (file: string) => fs.readFileSync(path.join(repo.root, file), 'utf8');
    expect(board('KANBAN.md')).toBe(`${EDITED_BOARD}${CARD}`);
    expect(board(other)).toBe('# Board\n\n- [ ] Someone else’s, edited\n');
  });

  const unfinished = (undoes: string) =>
    `The rebase of “${BRANCH}” onto main is unfinished in <worktree>. ` +
    `There, \`git rebase --continue\` goes on with it, and \`git rebase --abort\` undoes ${undoes}. ` +
    'Git may still skip settings.txt in <worktree>, where you have edits that it was told not to ' +
    'look for: a rebase is unfinished there, and aborting it would otherwise erase them. Parallel ' +
    'Code tries to end that again at the next merge there or at its next start; ' +
    '`git update-index --no-skip-worktree <file>` ends it, too.';

  /** Once they are done with it, git has the flags of before again, and the edits are there. */
  async function expectHiddenBack(repo: TestRepo): Promise<void> {
    expect(await restart(repo)).toEqual([]);
    expect(snapshot(repo).rest.worktree.hidden).toEqual({ 'h settings.txt': 'my own\n' });
  }

  it('leaves a rebase alone in which they have committed', async () => {
    const repo = createRepo(base, 'rebase');
    hangingHook(repo, 'post-checkout', { in: repo.worktree });
    await crashWithGit(repo, 'rebase');
    removeHook(repo, 'post-checkout');
    write(repo.worktree, 'new.txt', 'new\n');
    git(repo.worktree, 'add', 'new.txt');
    git(repo.worktree, 'commit', '-qm', 'theirs');
    const [outcome] = await restart(repo, true);
    expect(outcome.split(repo.worktree).join('<worktree>')).toBe(
      `“${BRANCH}” was not updated from main. ${unfinished('it, along with the commits made since')}`,
    );
    expect(git(repo.worktree, 'log', '-1', '--format=%s')).toBe('theirs');
    git(repo.worktree, 'rebase', '--continue');
    expect(git(repo.root, 'show', `${BRANCH}:new.txt`)).toBe('new');
    expect(git(repo.root, 'show', `${BRANCH}:feature.txt`)).toBe('work');
    expect(read(path.join(repo.worktree, 'plan.txt'))).toBe('edited by the agent\n');
    await expectHiddenBack(repo);
  });

  it('does not put edits to the base on the branch they switched to', async () => {
    const repo = createRepo(base, 'merge commit');
    git(repo.root, 'reset', '-q', '--hard');
    git(repo.root, 'checkout', '-q', 'main');
    write(repo.root, 'notes.txt', 'edited on main\n');
    hangingHook(repo, 'pre-merge-commit', { in: repo.root });
    await crashWithGit(repo, 'merge');
    removeHook(repo, 'pre-merge-commit');
    git(repo.root, 'reset', '-q', '--hard');
    git(repo.root, 'checkout', '-q', 'dev');
    expect((await restart(repo))[0]).toContain(
      'could not be put back; they are saved in the stash',
    );
    expect(git(repo.root, 'status', '--porcelain')).toBe('?? scratch.txt');
    expect(git(repo.root, 'show', 'stash@{0}:notes.txt')).toBe('edited on main');
  });

  it.each<[Action, string, string]>([
    ['rebase', 'reset -q', unfinished('it')],
    [
      'merge-base',
      'reset -q',
      `Edits made meanwhile to README.md in <worktree> are saved in the stash “Parallel Code: unfinished merge of ${BRANCH} (<time>)”.`,
    ],
  ])('keeps the conflict of a %s they are resolving', async (action, undo, told) => {
    const repo = createRepo(base, 'conflict');
    expect((await run(repo, action, undo).ended).killed).toBe(true);
    const conflicted = path.join(repo.worktree, 'README.md');
    expect(fs.readFileSync(conflicted, 'utf8')).toContain('<<<<<<<');
    fs.writeFileSync(conflicted, 'resolved\n');
    const [outcome] = await restart(repo, action === 'rebase');
    expect(
      outcome
        .split(repo.worktree)
        .join('<worktree>')
        .replace(/\(\d{4}-.+?Z\)/, '(<time>)'),
    ).toBe(`“${BRANCH}” was not updated from main. ${told}`);
    const kept =
      action === 'rebase'
        ? fs.readFileSync(conflicted, 'utf8')
        : `${git(repo.root, 'show', 'stash@{0}:README.md')}\n`;
    expect(kept).toBe('resolved\n');
    // The agent's own edits are back, or git still has them for when the rebase ends.
    if (action === 'merge-base')
      expect(fs.readFileSync(path.join(repo.worktree, 'plan.txt'), 'utf8')).toBe(
        'edited by the agent\n',
      );
    else git(repo.worktree, 'rebase', '--abort');
    expect(git(repo.worktree, 'status', '--porcelain')).toBe(' M plan.txt\n?? draft.txt');
    await expectHiddenBack(repo);
  });

  it('waits for a Git that works', async () => {
    const { repo, before } = await crashed();
    expect((await run(repo, 'recover', null, { PATH: base }).ended).result).toEqual([
      `What the merge of “${BRANCH}” left in ${repo.root} is not put back yet, ` +
        'as Git does not work there: spawn git ENOENT',
    ]);
    expect(await restart(repo)).toEqual([report(repo, 'merge', false)]);
    expect(expectPutBack(repo, 'merge', before)).toBe(false);
  });

  it.each<[Action, 'root' | 'worktree']>([
    ['merge', 'root'],
    ['rebase', 'worktree'],
  ])('waits for a project whose folder is missing (%s)', async (action, where) => {
    const repo = createRepo(base, 'rebase');
    const before = snapshot(repo);
    hangingHook(repo, 'post-checkout', { in: repo[where] });
    await crashWithGit(repo, action);
    removeHook(repo, 'post-checkout');
    fs.renameSync(repo.root, `${repo.root}-away`);
    expect((await run(repo, 'recover').ended).result).toEqual([]);
    expect(fs.existsSync(journal(repo))).toBe(true);
    fs.renameSync(`${repo.root}-away`, repo.root);
    expect(await restart(repo)).toEqual([report(repo, action, false)]);
    expect(expectPutBack(repo, action, before)).toBe(false);
  });

  it('waits for a worktree on a drive that is not connected', async () => {
    const repo = createRepo(base, 'rebase');
    const drive = path.join(repo.state, 'drive');
    fs.mkdirSync(drive);
    git(repo.root, 'worktree', 'move', repo.worktree, path.join(drive, 'a'));
    const moved = { ...repo, worktree: path.join(drive, 'a') };
    const before = snapshot(moved);
    hangingHook(moved, 'post-checkout', { in: moved.worktree });
    await crashWithGit(moved, 'rebase');
    removeHook(moved, 'post-checkout');
    fs.renameSync(drive, `${drive}-away`);
    expect((await run(moved, 'recover').ended).result).toEqual([]);
    expect(fs.existsSync(journal(moved))).toBe(true);
    fs.renameSync(`${drive}-away`, drive);
    expect(await restart(moved)).toEqual([report(moved, 'rebase', false)]);
    expect(expectPutBack(moved, 'rebase', before)).toBe(false);
  });

  it('forgets an update whose worktree they have removed', async () => {
    const repo = createRepo(base, 'rebase');
    hangingHook(repo, 'post-checkout', { in: repo.worktree });
    await crashWithGit(repo, 'rebase');
    git(repo.root, 'worktree', 'remove', '--force', repo.worktree);
    expect(await restart(repo)).toEqual([]);
  });
});

it('stops a git that has outlived the app', async () => {
  const repo = createRepo(base);
  const merge = newMerge({
    kind: 'merge',
    root: repo.root,
    repo: path.join(repo.root, '.git'),
    branch: BRANCH,
    base: 'main',
  });
  noteMerge(merge, {});
  // Waits for its input.
  const child = spawn('git', ['-c', operationSetting(merge.id), 'cat-file', '--batch'], {
    cwd: repo.root,
    stdio: ['pipe', 'ignore', 'ignore'],
    detached: process.platform !== 'win32',
  });
  const ended = new Promise((resolve) => child.on('close', resolve));
  expect(await recoverMerges([merge])).toEqual([`“${BRANCH}” was not merged into main.`]);
  await ended;
});

it.each([
  ['had not come to', false],
  ['had written again', true],
])('leaves a file deleted that git %s', async (_what, isWritten) => {
  const repo = createRepo(base, 'renames');
  const { root, worktree } = repo;
  // The base has changed it under its old name, so nothing says that both sides have.
  const file = path.join(worktree, 'new-two.txt');
  fs.rmSync(file);
  const before = snapshot(repo);
  const fields = { root: worktree, repo: path.join(root, '.git'), branch: BRANCH, base: 'main' };
  const merge = newMerge({ kind: 'update', ...fields });
  await noteProgress(merge, 'merge', worktree, 'main');
  if (isWritten) fs.writeFileSync(file, git(root, 'show', 'main:two.txt') + '\n');

  expect(await recoverMerges([merge])).toEqual([`“${BRANCH}” was not updated from main.`]);

  expect(snapshot(repo)).toEqual(before);
});

it.each([
  ['', 'the changes were in the way of something', false],
  ['`git reset --merge` and then ', 'the changes conflict with the base', true],
])(
  'says that %s`git checkout` returns to the branch when an older git has left it, and %s',
  async (first, _why, conflict) => {
    const { root, worktree } = createRepo(base, 'rebase');
    if (conflict) write(worktree, 'feature.txt', 'work and more\n');
    const fields = { root: worktree, repo: path.join(root, '.git'), branch: BRANCH, base: 'main' };
    const merge = newMerge({ kind: 'update', ...fields });
    await noteProgress(merge, 'rebase', worktree, 'main');
    // As Git before 2.36 does when a post-checkout hook fails.
    vi.stubEnv('GIT_REFLOG_ACTION', 'rebase');
    const stash = git(worktree, 'stash', 'create', 'autostash');
    git(worktree, 'reset', '-q', '--hard');
    git(worktree, 'checkout', '-q', '--detach', 'main');
    if (conflict) expect(() => git(worktree, 'stash', 'apply', stash)).toThrow();
    git(worktree, 'stash', 'store', '-m', 'autostash', stash);
    vi.unstubAllEnvs();

    expect(await recoverMerges([merge])).toEqual([
      `“${BRANCH}” was not updated from main. ` +
        `Git left ${worktree} on the last commit of main, on no branch. ` +
        `There, ${first}\`git checkout ${BRANCH}\` returns to where it was. ` +
        `Your uncommitted changes in ${worktree} could not be put back; ` +
        'they are saved in the stash “autostash”.',
    ]);
  },
);

it('does not take an older stash of git for what the operation had set aside', async () => {
  const { root, worktree } = createRepo(base, 'rebase');
  vi.stubEnv('GIT_COMMITTER_DATE', '2026-01-02T03:04:05Z');
  const stash = git(worktree, 'stash', 'create', 'autostash');
  vi.unstubAllEnvs();
  git(worktree, 'stash', 'store', '-m', 'autostash', stash);
  const fields = { root: worktree, repo: path.join(root, '.git'), branch: BRANCH, base: 'main' };
  const merge = newMerge({ kind: 'update', ...fields });
  await noteProgress(merge, 'rebase', worktree, 'main');

  expect(await recoverMerges([merge])).toEqual([`“${BRANCH}” was not updated from main.`]);
});

// The filter is a shell script.
it.skipIf(process.platform === 'win32')(
  'keeps edits out of the worktree in which it undoes a rebase',
  async () => {
    const repo = createRepo(base, 'conflict');
    const merge = newMerge({
      kind: 'merge',
      root: repo.root,
      repo: path.join(repo.root, '.git'),
      branch: BRANCH,
      base: 'main',
    });
    await noteProgress(merge, 'rebase', repo.worktree, 'main', { prepares: true });
    expect(() => git(repo.worktree, 'rebase', '--autostash', 'main')).toThrow();
    hangingFilter(repo, 'README.md', repo.worktree);

    const recovering = recoverMerges([merge]);
    const pid = await hookRuns(repo, recovering);
    const edit = vi.fn();
    const editing = withCheckoutLock(repo.worktree, edit);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(edit).not.toHaveBeenCalled();
    process.kill(pid);
    expect(await recovering).toEqual([`“${BRANCH}” was not merged into main.`]);
    await editing;
    expect(edit).toHaveBeenCalledOnce();
  },
);

it.skipIf(process.platform === 'win32')(
  'keeps edits out of the main checkout while an update puts an earlier merge back there',
  async () => {
    const repo = createRepo(base, 'rebase');
    const before = snapshot(repo);
    const merge = newMerge({
      kind: 'merge',
      root: repo.root,
      repo: path.join(repo.root, '.git'),
      branch: BRANCH,
      base: 'main',
    });
    await noteProgress(merge, 'rebase', repo.worktree, 'main', { prepares: true });
    await skipFiles(merge, repo.root, ['settings.txt']);
    git(repo.root, 'stash', 'push', '-q', '-m', 'set aside');
    noteMerge(merge, { returnTo: ['dev'], stash: 'set aside' });
    hangingFilter(repo, 'notes.txt', repo.root);

    const updating = rebaseTask(repo.worktree, 'main');
    const pid = await hookRuns(repo, updating);
    const edit = vi.fn();
    const editing = withCheckoutLock(repo.root, edit);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(edit).not.toHaveBeenCalled();
    process.kill(pid);
    expect(await updating).toBe(
      `“${BRANCH}” was not merged into main. ` +
        `Your branch and uncommitted changes in ${repo.root} are back in place.`,
    );
    await editing;
    expect(edit).toHaveBeenCalledOnce();
    expect(snapshot(repo).rest).toEqual(before.rest);
  },
);
