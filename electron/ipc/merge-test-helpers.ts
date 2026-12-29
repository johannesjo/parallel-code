// A repository in the state a merge has to give back, for the tests that stop
// one halfway: the main checkout is on another branch than the base and has
// uncommitted edits and board edits, and so does the task's worktree. Both have
// edits to a file that git was told not to look for as well.

import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { setTimeout as delay } from 'timers/promises';
import { inspect } from 'util';
import { cancelGitOperations } from './git-operations.js';

export const BRANCH = 'task/a';
export const BOARD = '# Board\n\n## Todo\n\n- [ ] Card A\n';
export const EDITED_BOARD = '# Board\n\n## Todo\n\n## Done\n\n- [ ] Card A\n';

export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trimEnd();
}

export const write = (dir: string, file: string, text: string) =>
  fs.writeFileSync(path.join(dir, file), text);

export const read = (file: string): string | undefined => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
};

/** A message with folders as git lists them, which on Windows is with other slashes. */
export const withGitPaths = (message: string) => message.replace(/\\/g, '/');

export interface TestRepo {
  root: string;
  worktree: string;
  /** For what the hooks write, and what the app keeps outside the project. */
  state: string;
}

/** Shapes the task's branch and its base, which decides how a merge lands it. */
export type Shape =
  | 'fast-forward'
  | 'rebase'
  | 'merge commit'
  | 'conflict'
  /** The task renamed a folder that the base added a file to. */
  | 'folder conflict'
  /** Each side changed a file that the other renamed. */
  | 'renames'
  /** Each side changed a file that the other deleted. */
  | 'delete conflict'
  /** The task started from an origin/main that main does not have yet. */
  | 'behind';

/**
 * Files that the base and the task have in git. The others have them too, with the same contents,
 * but ignored: git takes them over as it goes there, and deletes them as it goes back.
 */
const ALIKE = { base: 'alike-base.txt', task: 'alike-task.txt' };

/** Long enough for git to see that a file is the same one after a rename and a change. */
const lines = (changed = 0) =>
  Array.from({ length: 30 }, (_, i) => `line ${i}${i === changed ? ' changed' : ''}\n`).join('');

export function createRepo(base: string, shape: Shape = 'fast-forward'): TestRepo {
  const dir = fs.mkdtempSync(path.join(base, 'repo-'));
  const root = path.join(dir, 'project');
  const state = path.join(dir, 'state');
  fs.mkdirSync(root);
  fs.mkdirSync(state);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 'test@test.local');
  git(root, 'config', 'user.name', 'Test');
  git(root, 'config', 'commit.gpgsign', 'false');
  git(root, 'config', 'core.autocrlf', 'false');
  // Adds a line to what the app reads.
  git(root, 'config', 'status.showStash', 'true');
  fs.appendFileSync(path.join(root, '.git', 'info', 'exclude'), '/.worktrees/\n/alike-*.txt\n');
  write(root, 'KANBAN.md', BOARD);
  write(root, 'README.md', 'hello\n');
  write(root, 'notes.txt', 'notes\n');
  write(root, 'plan.txt', 'plan\n');
  write(root, 'settings.txt', 'defaults\n');
  const pair = shape === 'renames' || shape === 'delete conflict';
  if (pair) for (const file of ['one.txt', 'two.txt']) write(root, file, lines());
  // Git can merge these, next to the one that conflicts.
  if (shape === 'conflict')
    for (const file of ['both.txt', 'moved.txt']) write(root, file, lines());
  if (shape === 'folder conflict') {
    fs.mkdirSync(path.join(root, 'docs'));
    for (const file of ['a.txt', 'b.txt']) write(root, `docs/${file}`, `${file}\n${lines()}`);
  }
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'initial');
  if (shape === 'behind') {
    write(root, 'upstream.txt', 'from upstream\n');
    git(root, 'add', '.');
    git(root, 'commit', '-qm', 'upstream');
    git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  }

  const worktree = path.join(root, '.worktrees', 'task', 'a');
  git(root, 'worktree', 'add', '-q', '-b', BRANCH, worktree);
  write(worktree, 'feature.txt', 'work\n');
  write(worktree, 'README.md', 'hello from the task\n');
  /** Changes one of the two files in `dir`, and moves or deletes the other. */
  const changePair = (dir: string, [changed, moved]: [string, string]) => {
    if (!pair) return;
    write(dir, changed, lines(5));
    if (shape === 'renames') git(dir, 'mv', moved, `new-${moved}`);
    else git(dir, 'rm', '-q', moved);
  };
  changePair(worktree, ['one.txt', 'two.txt']);
  if (shape === 'conflict') {
    write(worktree, 'both.txt', lines(5));
    git(worktree, 'mv', 'moved.txt', 'new-moved.txt');
  }
  if (shape === 'folder conflict') git(worktree, 'mv', 'docs', 'pages');
  for (const dir of [root, worktree]) write(dir, ALIKE.task, 'task\n');
  git(worktree, 'add', '-f', '.');
  git(worktree, 'commit', '-qm', 'work');
  const movedOn = shape !== 'fast-forward' && shape !== 'behind';
  if (shape === 'behind') {
    git(root, 'reset', '-q', '--hard', 'HEAD~1');
  } else if (movedOn) {
    write(root, 'base.txt', 'moved on\n');
    for (const dir of [root, worktree]) write(dir, ALIKE.base, 'base\n');
    git(root, 'add', '-f', ALIKE.base);
    if (shape === 'conflict') {
      write(root, 'README.md', 'hello from the base\n');
      for (const file of ['both.txt', 'moved.txt']) write(root, file, lines(25));
    }
    if (shape === 'folder conflict') write(root, 'docs/new.txt', 'new\n');
    changePair(root, ['two.txt', 'one.txt']);
    git(root, 'add', '.');
    git(root, 'commit', '-qm', 'base moved on');
  }
  if (shape === 'merge commit') {
    // A task that holds merge commits is not rebased.
    git(worktree, 'checkout', '-q', '-b', 'side', 'HEAD~1');
    write(worktree, 'side.txt', 'side\n');
    git(worktree, 'add', '.');
    git(worktree, 'commit', '-qm', 'side');
    git(worktree, 'checkout', '-q', BRANCH);
    git(worktree, 'merge', '-q', '--no-edit', 'side');
    git(worktree, 'branch', '-qD', 'side');
  }
  write(worktree, 'plan.txt', 'edited by the agent\n');
  write(worktree, 'draft.txt', 'untracked in the task\n');

  git(root, 'checkout', '-q', '-b', 'dev');
  if (movedOn) git(root, 'rm', '-q', '--cached', ALIKE.base);
  write(root, 'plan.txt', 'plan on dev\n');
  write(root, 'dev.txt', 'dev\n');
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'on dev');
  write(root, 'notes.txt', 'staged\n');
  git(root, 'add', 'notes.txt');
  write(root, 'notes.txt', 'staged, then edited\n');
  write(root, 'scratch.txt', 'untracked\n');
  write(root, 'KANBAN.md', EDITED_BOARD);
  for (const dir of [root, worktree]) {
    git(dir, 'update-index', '--assume-unchanged', 'settings.txt');
    write(dir, 'settings.txt', 'my own\n');
  }
  return { root, worktree, state };
}

/** Takes back the edits that git was told not to look for. */
export function withoutHidden({ root, worktree }: TestRepo): void {
  for (const dir of [root, worktree]) {
    git(dir, 'update-index', '--no-assume-unchanged', 'settings.txt');
    git(dir, 'checkout', '-q', 'settings.txt');
  }
}

/** Takes back all uncommitted changes, with which the app does not merge Docker tasks. */
export function withoutChanges(repo: TestRepo): void {
  const { root, worktree } = repo;
  withoutHidden(repo);
  git(root, 'checkout', '-q', 'HEAD', 'notes.txt');
  fs.rmSync(path.join(root, 'scratch.txt'));
  git(worktree, 'checkout', '-q', 'plan.txt');
}

/**
 * Leaves `tree` as what git noted to have written last, with the base checked out: to switch to it
 * would remove that.
 */
export function noteAsWritten(repo: TestRepo, tree: string): void {
  withoutChanges(repo);
  git(repo.root, 'checkout', '-q', 'main');
  write(repo.root, path.join('.git', 'AUTO_MERGE'), `${tree}\n`);
}

/** What git leaves in a git dir while it is in the middle of something. */
const UNFINISHED = [
  'MERGE_HEAD',
  'MERGE_MSG',
  'MERGE_MODE',
  'MERGE_AUTOSTASH',
  'SQUASH_MSG',
  'CHERRY_PICK_HEAD',
  'rebase-merge',
  'rebase-apply',
  'index.lock',
];

interface Checkout {
  /** The branch, or the commit when it is on none. */
  head: string;
  status: string;
  staged: string;
  /** What the files that are not as committed hold. */
  files: Record<string, string | undefined>;
  /** The same for those that git was told to leave alone, by its letter for how. */
  hidden: Record<string, string | undefined>;
  alike: (string | undefined)[];
  unfinished: string[];
}

function checkout(dir: string): Checkout {
  const gitDir = git(dir, 'rev-parse', '--absolute-git-dir');
  const status = git(dir, 'status', '--porcelain', '-uall');
  const edited = status.split('\n').map((line) => line.slice(3));
  const branch = git(dir, 'rev-parse', '--symbolic-full-name', 'HEAD');
  const listed = git(dir, 'ls-files', '-v').split('\n');
  const hidden = listed.filter((line) => !line.startsWith('H '));
  return {
    head: branch === 'HEAD' ? git(dir, 'rev-parse', 'HEAD') : branch,
    status,
    staged: git(dir, 'diff', '--cached'),
    files: Object.fromEntries(edited.map((file) => [file, read(path.join(dir, file))])),
    hidden: Object.fromEntries(hidden.map((line) => [line, read(path.join(dir, line.slice(2)))])),
    alike: Object.values(ALIKE).map((file) => read(path.join(dir, file))),
    unfinished: UNFINISHED.filter((name) => fs.existsSync(path.join(gitDir, name))),
  };
}

/** Everything a merge that does not land has to leave as it was. */
export function snapshot({ root, worktree }: TestRepo): {
  main: string;
  branch: string;
  rest: { dev: string; stashes: string; root: Checkout; worktree: Checkout };
} {
  return {
    main: git(root, 'rev-parse', 'main'),
    branch: git(root, 'rev-parse', BRANCH),
    rest: {
      dev: git(root, 'rev-parse', 'dev'),
      stashes: git(root, 'stash', 'list'),
      root: checkout(root),
      worktree: checkout(worktree),
    },
  };
}

interface HookOptions {
  /** Runs in this checkout only; a hook is shared by all of them. */
  in?: string;
  /** Shell lines to run before it hangs. */
  first?: string;
  /** Hangs after it ran this often without. */
  after?: number;
}

/** Installs a hook that waits, in a process of its own, until `releaseHook`. */
export function hangingHook(repo: TestRepo, name: string, options: HookOptions = {}): void {
  const { state, root } = repo;
  write(state, 'hang', '');
  const lines = [
    '#!/bin/sh',
    ...(options.in ? [`[ "$(pwd -P)" = "${options.in}" ] || exit 0`] : []),
    `echo run >> "${state}/runs"`,
    `[ "$(wc -l < "${state}/runs")" -gt ${options.after ?? 0} ] || exit 0`,
    ...(options.first ? [options.first] : []),
    'echo "waiting for the lint server" >&2',
    `sh -c 'echo $$ > "${state}/pid"; while [ -e "${state}/hang" ]; do sleep 0.05; done'`,
    '',
  ];
  fs.writeFileSync(path.join(root, '.git', 'hooks', name), lines.join('\n'), { mode: 0o755 });
}

/**
 * Has git hang the `nth` time it writes `file` to the checkout `where`: with the
 * files before it done, that one away, and its lock held. `clean` is for when it
 * reads the file to add it. Goes on after `releaseHook`.
 */
export function hangingFilter(
  repo: TestRepo,
  file: string,
  where: string,
  nth = 1,
  kind: 'smudge' | 'clean' = 'smudge',
): void {
  const { root, state } = repo;
  write(state, 'hang', '');
  const script = path.join(state, 'filter');
  const lines = [
    '#!/bin/sh',
    `if [ "$(pwd -P)" = "${where}" ]; then`,
    `  echo run >> "${state}/runs"`,
    `  if [ "$(wc -l < "${state}/runs")" -eq ${nth} ]; then`,
    `    echo $$ > "${state}/pid"`,
    `    while [ -e "${state}/hang" ]; do sleep 0.05; done`,
    '  fi',
    'fi',
    'exec cat',
    '',
  ];
  fs.writeFileSync(script, lines.join('\n'), { mode: 0o755 });
  git(root, 'config', `filter.hanging.${kind}`, script);
  fs.appendFileSync(path.join(root, '.git', 'info', 'attributes'), `${file} filter=hanging\n`);
}

/** Has git hang when it merges `file`, which both sides have changed, until `releaseHook`. */
export function hangingDriver({ root, state }: TestRepo, file: string): void {
  write(state, 'hang', '');
  const script = path.join(state, 'driver');
  const lines = [
    '#!/bin/sh',
    `echo $$ > "${state}/pid"`,
    `while [ -e "${state}/hang" ]; do sleep 0.05; done`,
    '',
  ];
  fs.writeFileSync(script, lines.join('\n'), { mode: 0o755 });
  git(root, 'config', 'merge.hanging.driver', script);
  fs.appendFileSync(path.join(root, '.git', 'info', 'attributes'), `${file} merge=hanging\n`);
}

/** Lets a hook that waits go on. */
export function releaseHook({ state }: TestRepo): void {
  fs.rmSync(path.join(state, 'hang'));
}

export function removeHook({ root }: TestRepo, name: string): void {
  fs.rmSync(path.join(root, '.git', 'hooks', name));
}

/**
 * The process a hanging hook waits for, once it runs. `running` is what has git start it: once
 * that has ended, the hook does not come anymore. Sets no time limit of its own, as over a hundred
 * git processes can come before the hook, which takes long on a busy machine.
 */
export async function hookRuns({ state }: TestRepo, running: Promise<unknown>): Promise<number> {
  const file = path.join(state, 'pid');
  const outcome = running.then(
    (result) => inspect(result),
    (err: unknown) => inspect(err),
  );
  for (;;) {
    const ended = await Promise.race([outcome, delay(10)]);
    // Read after that, as the hook may have run just before the end.
    const pid = read(file)?.trim();
    if (pid) return Number(pid);
    if (ended !== undefined) throw new Error(`the hook did not run before this ended: ${ended}`);
  }
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Cancels what runs for the task once it hangs in a hook or filter, and after
 * `meanwhile`. Resolves to how it ended.
 */
export async function cancelWhileHanging<T>(
  repo: TestRepo,
  running: Promise<T>,
  meanwhile?: () => void,
): Promise<T | Error> {
  const outcome = running.catch((err: unknown) => err as Error);
  const pid = await hookRuns(repo, outcome);
  meanwhile?.();
  if (!cancelGitOperations(repo.worktree)) throw new Error('there was nothing to cancel');
  const ended = await outcome;
  if (isAlive(pid)) throw new Error('what hung is still there');
  return ended;
}

/** Breaks a worktree's `.git` file. Git hides it on Windows, which refuses to overwrite it then. */
export function breakGitFile(file: string): void {
  fs.rmSync(file);
  fs.writeFileSync(file, 'broken\n');
}

/** A folder for the repositories of one test file, by the path that git reports it with. */
export function tempFolder(name: string): string {
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), name)));
}
