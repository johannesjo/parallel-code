// Takes back what git leaves in a checkout when it was stopped, or refused
// halfway: a merge or rebase it did not finish, files it had written by then,
// and the uncommitted changes it had set aside in the meantime.

import fs from 'fs';
import os from 'os';
import path from 'path';
import { warn as logWarn } from '../log.js';
import { exec, gitErrorText, GitStoppedError, MAX_BUFFER, NO_HOOKS, runGit } from './git-exec.js';
import { sandboxedWorktreeOf } from './sandboxed-worktrees.js';

/** Paths per git call, well inside Windows' command-line limit. */
const PATHS_PER_CALL = 100;

/** Without the repository's hooks: one of them may be why there is something to undo. */
const quietGit = (cwd: string, args: readonly string[]) => runGit([...NO_HOOKS, ...args], { cwd });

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
}

/** The files that are not as committed, untracked ones included, but not what is inside submodules. */
export async function changedFiles(
  cwd: string,
  { args = [], env }: { args?: readonly string[]; env?: NodeJS.ProcessEnv } = {},
): Promise<ChangedFile[]> {
  const { stdout } = await exec(
    'git',
    [
      ...['--no-optional-locks', '--literal-pathspecs', 'status', '--porcelain', '-z'],
      ...['--no-renames', '--ignore-submodules=dirty', '-uall', ...args],
    ],
    { cwd, env, maxBuffer: MAX_BUFFER },
  );
  return stdout
    .split('\0')
    .filter(Boolean)
    .map((entry) => ({ state: entry.slice(0, 2), file: entry.slice(3) }));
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

/** The tree a commit of everything staged in `cwd` would have. */
export async function stagedTree(cwd: string): Promise<string> {
  const { stdout } = await exec('git', ['write-tree'], { cwd });
  return stdout.trim();
}

/** Calls `run` with `files` in groups that fit a command line. */
async function inGroups(
  files: readonly string[],
  run: (paths: readonly string[]) => Promise<void>,
): Promise<void> {
  for (let i = 0; i < files.length; i += PATHS_PER_CALL)
    await run(files.slice(i, i + PATHS_PER_CALL));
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
  let unlike = [...files];
  if (unlike.length === 0) return [];
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'merge-index-'));
  const env = { ...process.env, GIT_INDEX_FILE: path.join(dir, 'index') };
  try {
    for (const tree of trees) {
      if (!tree) continue;
      await exec('git', ['read-tree', tree], { cwd, env });
      const left: string[] = [];
      await inGroups(unlike, async (paths) => {
        // Not in that index, a file the tree does not have is untracked, or ignored.
        const args = ['--ignored', '--', ...paths];
        for (const { state, file } of await changedFiles(cwd, { args, env }))
          if (state[1] !== ' ' && state[1] !== 'D') left.push(file);
      });
      unlike = left;
    }
    return unlike;
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
}

/** Whether HEAD does not have the file. In a conflict, the first letter is what that side did. */
const isNew = ({ state }: ChangedFile) => /^(\?\?| A|A[ MD]|UA|DU|DD)/.test(state);

/** Puts those of `files` back to HEAD that have changed, in the checkout or its index. */
export async function restoreFiles(cwd: string, files: readonly string[]): Promise<void> {
  const wanted = new Set(files);
  const changed = (await changedFiles(cwd)).filter(({ file }) => wanted.has(file));
  const run = (entries: ChangedFile[], args: readonly string[]) =>
    inGroups(
      entries.map(({ file }) => file),
      async (paths) => {
        await quietGit(cwd, ['--literal-pathspecs', ...args, '--', ...paths]);
      },
    );
  const added = changed.filter(isNew);
  await run(added, ['reset', '-q']);
  await run(added, ['clean', '-fq']);
  await run(
    changed.filter((entry) => !isNew(entry)),
    ['checkout', '-q', 'HEAD'],
  );
}

/**
 * `restoreFiles` for a checkout where someone may have worked since git was
 * killed there: only files in one of the versions git may have written, which
 * are those in `trees`.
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

interface Stash {
  sha: string;
  ref: string;
  subject: string;
}

/** The stash list, which every worktree of a repository shares. */
async function stashes(cwd: string): Promise<Stash[]> {
  const { stdout } = await exec('git', ['stash', 'list', '--format=%H%x00%gd%x00%gs'], { cwd });
  return stdout.split('\n').flatMap((line) => {
    const [sha, ref, subject] = line.split('\0');
    return sha && ref && subject ? [{ sha, ref, subject }] : [];
  });
}

/** Applies a stash; `staged` stages again what was. */
async function applyStash(cwd: string, sha: string, staged: boolean): Promise<void> {
  const [base, index] = [`${sha}^1`, `${sha}^2`];
  const files = [...(await filesIn(cwd, [base, sha])), ...(await filesIn(cwd, [base, index]))];
  // Some or all of it may be there already, if the app or git was killed at this once. Git writes
  // over no file that has changes.
  await restoreLeftBehind(cwd, [sha, index, base], files);
  await quietGit(cwd, ['stash', 'apply', ...(staged ? ['--index'] : []), sha]);
}

export function changesInStash(cwd: string, name: string): string {
  return `Your uncommitted changes in ${cwd} could not be put back; they are saved in the stash “${name}”.`;
}

/**
 * Puts the uncommitted changes in a stash back into the checkout and drops it.
 * Resolves to what to tell the user when they have to stay there, and to
 * nothing when there is no such stash.
 */
export async function unstash(
  cwd: string,
  /** Its commit, or the message it was made with. */
  stash: { sha: string } | { message: string },
  /** Stages again what was. */
  { staged = false } = {},
): Promise<string | undefined> {
  const find = async () =>
    (await stashes(cwd)).find(({ sha, subject }) =>
      'sha' in stash ? sha === stash.sha : subject.endsWith(stash.message),
    );
  let found: Stash | undefined;
  try {
    found = await find();
    if (!found) return undefined;
    await applyStash(cwd, found.sha, staged);
  } catch (err) {
    logWarn('git', 'could not put stashed changes back', { cwd, err: gitErrorText(err) });
    return changesInStash(cwd, 'sha' in stash ? (found?.subject ?? stash.sha) : stash.message);
  }
  try {
    // Another stash may have been pushed meanwhile, which moves this one down the list.
    const { ref } = (await find()) ?? found;
    await quietGit(cwd, ['stash', 'drop', '-q', ref]);
  } catch (err) {
    logWarn('git', 'could not drop a stash that was put back', { cwd, err: gitErrorText(err) });
  }
  return undefined;
}

// --- Merges and rebases ---

/** Where git keeps a rebase that is not done; `bringInBase` sees to it that it is this one. */
export const REBASE_DIR = 'rebase-merge';

/** The commit that holds the changes git has set aside for an operation (`--autostash`). */
export async function autostashOf(
  cwd: string,
  kind: 'merge' | 'rebase',
): Promise<string | undefined> {
  // Git sets nothing aside there, and `git stash` may not run.
  if (sandboxedWorktreeOf(cwd)) return undefined;
  return gitDirFile(cwd, kind === 'merge' ? 'MERGE_AUTOSTASH' : `${REBASE_DIR}/autostash`);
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

/**
 * Takes a merge (squashed or not) or rebase that is not in yet (see
 * `hasLanded`) back out of a checkout, and puts back what git had set aside for
 * it. `--abort` would do both, but fails until git has written down what it is
 * doing: it has not when a pre-rebase hook refuses or a pre-merge-commit hook
 * is stopped, and never does for a squash. With `stashAs`, what the checkout
 * holds of a merge goes to a stash of that name. Resolves to what to tell the
 * user, if anything.
 */
export async function undoOperation(
  cwd: string,
  kind: 'merge' | 'rebase',
  stashAs?: string,
): Promise<string | undefined> {
  const git = (args: string[]) => quietGit(cwd, args);
  const autostash = await autostashOf(cwd, kind);
  if (kind === 'rebase') {
    if (await isRebasing(cwd)) await git(['rebase', '--abort']);
    else if ((await gitDirFiles(cwd, [REBASE_DIR])).length > 0) await git(['rebase', '--quit']);
  } else if (stashAs) {
    await git(['add', '-u']); // A stash takes no file that is in conflict.
    await git(['stash', 'push', '-m', stashAs]);
  } else {
    await git(['reset', '--merge', 'HEAD']).catch(async () => {
      // A file of the merge has changed since, as when a hook was formatting it.
      await git(['read-tree', '--reset', '-u', await stagedTree(cwd), 'HEAD']);
      await git(['reset', '--merge', 'HEAD']);
    });
  }
  // Git has made it a stash by now, unless `rebase --abort` could put it back itself.
  return autostash ? unstash(cwd, { sha: autostash }) : undefined;
}

/**
 * Has git forget a merge or rebase without touching a file, and puts back what
 * it had set aside: for one that is in, though git was stopped at the end of
 * it, and for one among whose files someone has worked. `ref` is its branch.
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
  } else if ((await gitDirFiles(cwd, [REBASE_DIR])).length > 0) {
    // Git moves the branch first, and then returns to it.
    if ((await headRef(cwd)) === 'HEAD') await quietGit(cwd, ['symbolic-ref', 'HEAD', ref]);
    await quietGit(cwd, ['rebase', '--quit']);
  }
  return autostash ? unstash(cwd, { sha: autostash }) : undefined;
}

/**
 * `undoOperation` for one that failed with `err`; `written` are the files git
 * may have written for it. Never rejects: the failure is what the user has to
 * hear.
 */
export async function takeBack(
  cwd: string,
  kind: 'merge' | 'rebase',
  err: unknown,
  written: () => Promise<string[]>,
): Promise<string | undefined> {
  try {
    // First, as a rebase is not aborted over a file that git wrote but does not know yet.
    if (err instanceof GitStoppedError) await restoreFiles(cwd, await written());
    return await undoOperation(cwd, kind);
  } catch (undoErr) {
    logWarn('git', `could not undo a ${kind}`, { cwd, err: gitErrorText(undoErr) });
    return `The ${kind} is still unfinished in ${cwd}: undoing it failed (${gitErrorText(undoErr)}).`;
  }
}
