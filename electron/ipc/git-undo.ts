// Takes back what git leaves in a checkout when it was stopped, or refused
// halfway: a merge or rebase it did not finish, files it had written by then,
// and the uncommitted changes it had set aside in the meantime.

import fs from 'fs';
import os from 'os';
import path from 'path';
import { warn as logWarn } from '../log.js';
import { exec, gitErrorText, MAX_BUFFER, NO_HOOKS, runGit } from './git-exec.js';
import { sandboxedWorktreeOf } from './sandboxed-worktrees.js';

/** Paths per git call, well inside Windows' command-line limit. */
const PATHS_PER_CALL = 100;

/** Without the repository's hooks: one of them may be why there is something to undo. */
const quietGit = (cwd: string, args: readonly string[], env?: NodeJS.ProcessEnv) =>
  runGit([...NO_HOOKS, ...args], { cwd, env });

/** The NUL-separated names a git command prints. */
export async function gitNames(cwd: string, args: string[]): Promise<string[]> {
  const { stdout } = await exec('git', args, { cwd, maxBuffer: MAX_BUFFER });
  return stdout.split('\0').filter(Boolean);
}

/** The names of the files that differ in `range`, which is what `git diff` compares. */
export function filesIn(cwd: string, range: readonly string[]): Promise<string[]> {
  return gitNames(cwd, ['diff', '--name-only', '-z', '--no-renames', ...range, '--']);
}

export interface ChangedFile {
  /** Git's two letters: how the index differs from HEAD, and the file from the index. */
  state: string;
  file: string;
  /** In conflict, which may leave the file itself as it was. */
  unmerged: boolean;
  /** A merge or a switch changes its commit in the index, and leaves its files alone. */
  submodule: boolean;
}

/** Whether the index has a version of its own. */
export const isStaged = (state: string) => !'.?!'.includes(state[0]);

/** An entry of `git status --porcelain=v2 -z`, which has a `.` for no change. */
function parseChange(entry: string): ChangedFile {
  const [kind, state, submodule] = entry.split(' ', 3);
  if (kind === '?' || kind === '!')
    return { state: kind + kind, file: entry.slice(2), unmerged: false, submodule: false };
  const unmerged = kind === 'u';
  const file = entry
    .split(' ')
    .slice(unmerged ? 10 : 8)
    .join(' ');
  return { state, file, unmerged, submodule: submodule.startsWith('S') };
}

/** The files that are not as committed, untracked ones included, but not what is inside submodules. */
export async function changedFiles(
  cwd: string,
  { args = [], env }: { args?: readonly string[]; env?: NodeJS.ProcessEnv } = {},
): Promise<ChangedFile[]> {
  const { stdout } = await quietGit(
    cwd,
    [
      ...['--no-optional-locks', '--literal-pathspecs', 'status', '--porcelain=v2', '-z'],
      ...['--no-renames', '--ignore-submodules=dirty', '-uall', ...args],
    ],
    env,
  );
  // Headers come first where the user's settings ask for them, such as `status.showStash`.
  const entries = stdout.split('\0').filter((entry) => entry && !entry.startsWith('#'));
  return entries.map(parseChange);
}

/** The branch a checkout is on, as a full ref; `HEAD` when it is on none, as during a rebase. */
export async function headRef(cwd: string): Promise<string> {
  const { stdout } = await exec('git', ['rev-parse', '--symbolic-full-name', 'HEAD'], { cwd });
  return stdout.trim();
}

/** Those of the named files that exist in a checkout's git dir. */
export async function gitDirFiles(cwd: string, names: string[]): Promise<string[]> {
  const args = ['rev-parse', ...names.flatMap((name) => ['--git-path', name])];
  const { stdout } = await exec('git', args, { cwd });
  return stdout
    .split('\n')
    .filter(Boolean)
    .map((file) => path.resolve(cwd, file))
    .filter((file) => fs.existsSync(file));
}

/** What such a file holds; undefined when there is none. */
export async function gitDirFile(cwd: string, name: string): Promise<string | undefined> {
  const [file] = await gitDirFiles(cwd, [name]);
  return file && (await fs.promises.readFile(file, 'utf8')).trim();
}

/** Calls `run` with `files` in groups that fit a command line. */
async function inGroups(
  files: readonly string[],
  run: (paths: readonly string[]) => Promise<void>,
): Promise<void> {
  for (let i = 0; i < files.length; i += PATHS_PER_CALL)
    await run(files.slice(i, i + PATHS_PER_CALL));
}

/** Calls `work` with the environment for an index of its own, so that git's stays as it is. */
async function withOwnIndex<T>(work: (env: NodeJS.ProcessEnv) => Promise<T>): Promise<T> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'merge-index-'));
  try {
    return await work({ ...process.env, GIT_INDEX_FILE: path.join(dir, 'index') });
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
}

/**
 * Those of `files` that the checkout has in a version which is in none of
 * `trees`: someone's work. A missing file is nobody's, as git takes a file away
 * before it writes the new version. Works with an index of its own, as git may
 * not have recorded what it wrote.
 */
export async function filesUnlike(
  cwd: string,
  trees: readonly (string | undefined)[],
  files: readonly string[],
): Promise<string[]> {
  if (files.length === 0) return [];
  return withOwnIndex(async (env) => {
    let unlike = [...files];
    for (const tree of trees) {
      if (!tree || unlike.length === 0) continue;
      await quietGit(cwd, ['read-tree', tree], env);
      const left: string[] = [];
      await inGroups(unlike, async (paths) => {
        // Not in that index, a file the tree does not have is untracked, or ignored.
        const args = ['--ignored', '--', ...paths];
        for (const { state, file } of await changedFiles(cwd, { args, env }))
          if (state[1] !== '.' && state[1] !== 'D') left.push(file);
      });
      unlike = left;
    }
    return unlike;
  });
}

/** Whether a name is not UTF-8. Git does not find a file by what is left of such a name here. */
const isGarbled = (file: string) => file.includes('\uFFFD');

/** Puts those of `files` back to HEAD that have changed, in the checkout or its index. */
export async function restoreFiles(cwd: string, files: readonly string[]): Promise<void> {
  if (files.length === 0) return;
  const wanted = new Set(files);
  const all = await changedFiles(cwd);
  const changed = all.filter(({ file }) => wanted.has(file));
  const submodules = new Set(changed.filter((c) => c.submodule).map(({ file }) => file));
  await inGroups([...new Set(changed.map(({ file }) => file))], async (paths) => {
    const git = (args: readonly string[], of: readonly string[]) =>
      of.length > 0 && quietGit(cwd, ['--literal-pathspecs', ...args, '--', ...of]);
    const committed = new Set(
      await gitNames(cwd, ['ls-tree', '-r', '--name-only', '-z', 'HEAD', '--', ...paths]),
    );
    const isFile = (file: string) => !submodules.has(file);
    await git(
      ['reset', '-q'],
      paths.filter((file) => !isFile(file) || !committed.has(file)),
    );
    await git(
      ['clean', '-fq'],
      paths.filter((file) => isFile(file) && !committed.has(file)),
    );
    await git(
      ['checkout', '-q', 'HEAD'],
      paths.filter((file) => isFile(file) && committed.has(file)),
    );
  });
  // This needs no names, but would also drop what someone else has staged.
  const others = all.filter(({ file }) => !wanted.has(file));
  if (changed.some(({ file }) => isGarbled(file)) && others.every(({ state }) => !isStaged(state)))
    await quietGit(cwd, ['reset', '-q', '--merge', 'HEAD']);
}

/**
 * `restoreFiles` for a checkout where someone may have worked since: only files
 * in one of the versions git may have written, which are those in `trees`.
 */
export async function restoreLeftBehind(
  cwd: string,
  trees: readonly (string | undefined)[],
  files: readonly string[],
): Promise<void> {
  const theirs = new Set(await filesUnlike(cwd, trees, files));
  await restoreFiles(
    cwd,
    files.filter((file) => !theirs.has(file)),
  );
}

// --- Stashes ---

/** A stash by its commit, or until that is known by the message it was made with. */
interface StashName {
  /** Finds the changes even when someone has taken the stash off the list. */
  sha?: string;
  message?: string;
}

/** The entry for a stash in the list, which every worktree of a repository shares. */
async function listedStash(
  cwd: string,
  { sha, message }: StashName,
): Promise<{ sha: string; ref: string; subject: string } | undefined> {
  const { stdout } = await exec('git', ['stash', 'list', '--format=%H%x00%gd%x00%gs'], { cwd });
  for (const line of stdout.split('\n')) {
    const [listed = '', ref = '', subject = ''] = line.split('\0');
    if (sha ? listed === sha : message && subject.endsWith(message))
      return { sha: listed, ref, subject };
  }
  return undefined;
}

/** The commit of the stash made with that message, while it is on the list. */
export async function stashNamed(cwd: string, message: string): Promise<string | undefined> {
  return (await listedStash(cwd, { message }))?.sha;
}

/**
 * The commit of the changes git has set aside for an operation (`--autostash`)
 * and then had to leave on the list. It names them all alike, and those of
 * another worktree are there too, so `head` is what the operation began on.
 */
export async function leftAutostash(cwd: string, head: string): Promise<string | undefined> {
  const { stdout } = await exec('git', ['stash', 'list', '--format=%H%x00%P%x00%gs'], { cwd });
  for (const line of stdout.split('\n')) {
    const [sha, parents = '', subject] = line.split('\0');
    if (subject === 'autostash' && parents.startsWith(head)) return sha;
  }
  return undefined;
}

/** As `git stash store`, which may not run in a worktree a Docker agent can write. */
async function listStash(cwd: string, sha: string, message: string): Promise<void> {
  await quietGit(cwd, ['update-ref', '--create-reflog', '-m', message, 'refs/stash', sha]);
}

/**
 * Saves `files` as they are now in a stash, without touching them, and resolves
 * to its commit. Not with `git stash push`: that also takes what is git's, and
 * refuses in a conflict.
 */
export async function stashFiles(
  cwd: string,
  files: readonly string[],
  message: string,
): Promise<string> {
  const sha = await withOwnIndex(async (env) => {
    const git = async (args: readonly string[]) => (await quietGit(cwd, args, env)).stdout.trim();
    // Git makes a stash without knowing who the user is as well.
    const commit = (parents: string[], tree: string) =>
      git([
        ...['-c', 'user.name=Parallel Code', '-c', 'user.email=stash@parallel-code.invalid'],
        ...['commit-tree', '-m', message, ...parents.flatMap((parent) => ['-p', parent]), tree],
      ]);
    await git(['read-tree', 'HEAD']);
    // A stash has a commit of what was staged, here nothing, as its second parent.
    const staged = await commit(['HEAD'], 'HEAD^{tree}');
    await inGroups(files, async (paths) => {
      await git(['update-index', '--add', '--remove', '--replace', '--', ...paths]);
    });
    return commit(['HEAD', staged], await git(['write-tree']));
  });
  await listStash(cwd, sha, message);
  return sha;
}

/**
 * Applies a stash; `staged` stages again what was. Where its changes conflict with what is
 * committed there now, none of them stay.
 */
async function applyStash(cwd: string, sha: string, staged: boolean): Promise<void> {
  const [base, index] = [`${sha}^1`, `${sha}^2`];
  const files = [...(await filesIn(cwd, [base, sha])), ...(await filesIn(cwd, [base, index]))];
  // Some or all of it may be there already, if the app or git was killed at this once. Git writes
  // over no file that has changes.
  await restoreLeftBehind(cwd, [sha, index, base], files);
  const before = await changedFiles(cwd);
  // Git would unstage them first, and then fail.
  if (staged && before.some(({ state }) => isStaged(state)))
    throw new Error('other changes are staged there');
  try {
    await quietGit(cwd, ['stash', 'apply', ...(staged ? ['--index'] : []), sha]);
  } catch (err) {
    const theirs = new Set(before.map(({ file }) => file));
    const conflicts = (await changedFiles(cwd)).filter((c) => c.unmerged && !theirs.has(c.file));
    if (conflicts.length > 0) {
      // Git may have given some of them names of their own.
      const written = [...files, ...conflicts.map(({ file }) => file)];
      await restoreFiles(
        cwd,
        written.filter((file) => !theirs.has(file)),
      );
    }
    throw err;
  }
}

/**
 * Sees to it that the uncommitted changes stay on the stash list, and says so.
 * Resolves to nothing when there were none to stash.
 */
export async function leaveStashed(
  cwd: string,
  { sha, message }: StashName,
): Promise<string | undefined> {
  let name = message;
  try {
    const listed = await listedStash(cwd, { sha, message });
    if (!listed && !sha) return undefined;
    if (!listed && sha) await listStash(cwd, sha, message ?? sha);
    name ??= listed?.subject;
  } catch (err) {
    logWarn('git', 'could not check the stash list', { cwd, err: gitErrorText(err) });
  }
  return `Your uncommitted changes in ${cwd} could not be put back; they are saved in the stash “${name ?? sha}”.`;
}

/**
 * Puts the uncommitted changes in a stash back into the checkout and drops it.
 * Resolves to what to tell the user when they have to stay there, and to
 * nothing when there is no such stash.
 */
export async function unstash(
  cwd: string,
  stash: StashName,
  {
    staged = false,
    onApplied,
  }: {
    /** Stages again what was. */
    staged?: boolean;
    /** Called once the changes are back, and before the stash goes. */
    onApplied?: () => void;
  } = {},
): Promise<string | undefined> {
  const { sha, message } = stash;
  try {
    const listed = await listedStash(cwd, stash);
    // Known by its commit alone it is git's, which drops it when it has put the changes back.
    const commit = listed?.sha ?? (message ? sha : undefined);
    if (!commit) return undefined;
    await applyStash(cwd, commit, staged);
  } catch (err) {
    logWarn('git', 'could not put stashed changes back', { cwd, err: gitErrorText(err) });
    return leaveStashed(cwd, stash);
  }
  try {
    onApplied?.();
    // Another stash may have been pushed meanwhile, which moves this one down the list.
    const listed = await listedStash(cwd, stash);
    if (listed) await quietGit(cwd, ['stash', 'drop', '-q', listed.ref]);
  } catch (err) {
    logWarn('git', 'could not drop a stash that was put back', { cwd, err: gitErrorText(err) });
  }
  return undefined;
}

// --- Merges and rebases ---

/** Where git keeps a rebase that is not done; `bringInBase` sees to it that it is this one. */
export const REBASE_DIR = 'rebase-merge';

/** What a ref at the top of the git dir names, such as `AUTO_MERGE`; undefined when there is none. */
export async function pseudoRef(cwd: string, name: string): Promise<string | undefined> {
  const { stdout } = await exec('git', ['rev-parse', '--verify', '--quiet', name], { cwd }).catch(
    () => ({ stdout: '' }),
  );
  return stdout.trim() || undefined;
}

/** The commit that holds the changes git has set aside for an operation (`--autostash`). */
export async function autostashOf(
  cwd: string,
  kind: 'merge' | 'rebase',
): Promise<string | undefined> {
  // Git sets nothing aside there, and `git stash` may not run.
  if (sandboxedWorktreeOf(cwd)) return undefined;
  return kind === 'merge'
    ? pseudoRef(cwd, 'MERGE_AUTOSTASH')
    : gitDirFile(cwd, `${REBASE_DIR}/autostash`);
}

/**
 * Whether git is replaying commits, with the branch not checked out. Before and
 * after that there is nothing to abort, which would drop changes that are still
 * there, or that git has put back.
 */
export async function isRebasing(cwd: string): Promise<boolean> {
  if ((await headRef(cwd)) !== 'HEAD') return false;
  return (await gitDirFiles(cwd, [`${REBASE_DIR}/head-name`])).length > 0;
}

/** What git calls its own steps of a rebase in the reflog; it continues one only for someone. */
const REBASE_STEP = /^rebase(?: -i)?(?: \((?!continue\))\w+\))?: /;

/**
 * Whether someone has committed since the rebase that `isRebasing` began, or
 * has gone on with it: no branch has those commits yet.
 */
export async function hasOwnCommits(cwd: string): Promise<boolean> {
  const args = ['log', '--walk-reflogs', '--no-show-signature', '--format=%gs', 'HEAD', '--'];
  const { stdout } = await exec('git', args, { cwd, maxBuffer: MAX_BUFFER });
  const steps = stdout.split('\n');
  const start = steps.findIndex((step) => /^rebase(?: -i)? \(start\): /.test(step));
  // Without a reflog there is no telling.
  return start > 0 && steps.slice(0, start).some((step) => !REBASE_STEP.test(step));
}

/** Makes a branch of what the checkout is on. */
export async function keepHead(cwd: string, branch: string): Promise<void> {
  await quietGit(cwd, ['branch', '--no-track', branch, 'HEAD']);
}

/**
 * Has git return to the branch from a rebase that `isRebasing`, which drops
 * every change to a tracked file, and puts back what it had set aside.
 * Resolves to what to tell the user, if anything.
 */
export async function abortRebase(cwd: string): Promise<string | undefined> {
  const autostash = await autostashOf(cwd, 'rebase');
  await quietGit(cwd, ['rebase', '--abort']);
  // Git has made it a stash by now, unless it could put it back itself.
  return autostash ? unstash(cwd, { sha: autostash }) : undefined;
}

/**
 * Has git forget a merge (squashed or not) or rebase without touching a file:
 * it is in, though git was stopped at the end of it, or its files are taken out
 * again. `--abort` fails until git has written down what it is doing, which it
 * has not when a pre-rebase hook refuses or a pre-merge-commit hook is stopped,
 * and never does for a squash. Then puts back what git had set aside. `ref` is
 * the branch. Resolves to what to tell the user, if anything.
 */
export async function endOperation(
  cwd: string,
  kind: 'merge' | 'rebase',
  ref: string,
): Promise<string | undefined> {
  if (sandboxedWorktreeOf(cwd)) return undefined;
  const autostash = await autostashOf(cwd, kind);
  if (kind === 'merge') {
    await quietGit(cwd, ['merge', '--quit']);
    // Left behind, the message prepared for a squash would open the next commit there.
    if ((await gitDirFiles(cwd, ['SQUASH_MSG'])).length > 0)
      await quietGit(cwd, ['reset', '--soft', 'HEAD']);
  } else {
    // Git moves the branch first, and then returns to it.
    if (ref !== 'HEAD' && (await isRebasing(cwd)))
      await quietGit(cwd, ['symbolic-ref', 'HEAD', ref]);
    if ((await gitDirFiles(cwd, [REBASE_DIR])).length > 0)
      await quietGit(cwd, ['rebase', '--quit']);
  }
  return autostash ? unstash(cwd, { sha: autostash }) : undefined;
}
