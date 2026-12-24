// Takes back what git leaves in a checkout when it was stopped, or refused
// halfway: a merge or rebase it did not finish, files it had written by then,
// and the uncommitted changes it had set aside in the meantime.

import os from 'os';
import path from 'path';
import { warn as logWarn } from '../log.js';
import { exec, gitErrorText, MAX_BUFFER, NO_HOOKS, runGit, writingSince } from './git-exec.js';
import { BRIEFLY } from './git-merge-tree.js';
import { plainFs as fs } from './plain-fs.js';
import { sandboxedWorktreeOf } from './sandboxed-worktrees.js';

/** Paths per git call, well inside Windows' command-line limit. */
const PATHS_PER_CALL = 100;

/**
 * For what is undone when it conflicts. A resolution that git remembers never lets it go on, but
 * would hide what is in conflict, and git would take the next commit there for how to resolve it.
 */
export const PLAIN_CONFLICTS: readonly string[] = ['-c', 'rerere.enabled=false'];

/** Lists of files have no limit: a folder of any size can be one that nobody has ignored. */
const maxBuffer = Infinity;

/** Without the repository's hooks: one of them may be why there is something to undo. */
const quietGit = (cwd: string, args: readonly string[], env?: NodeJS.ProcessEnv) =>
  runGit([...NO_HOOKS, ...PLAIN_CONFLICTS, ...args], { cwd, env, maxBuffer });

/** The NUL-separated names a git command prints. */
export async function gitNames(
  cwd: string,
  args: string[],
  env?: NodeJS.ProcessEnv,
): Promise<string[]> {
  const { stdout } = await exec('git', args, { cwd, env, maxBuffer });
  return stdout.split('\0').filter(Boolean);
}

/** The names of the files that differ in `range`, which is what `git diff` compares. */
export function filesIn(cwd: string, range: readonly string[]): Promise<string[]> {
  return gitNames(cwd, ['diff', '--name-only', '-z', '--no-renames', ...range, '--']);
}

/** The names of the files that commits come to, even where a later one takes that back. */
export function filesOfCommits(cwd: string, range: readonly string[]): Promise<string[]> {
  const log = ['log', '--no-show-signature', '--format=', '--name-only', '--no-renames', '-z'];
  return gitNames(cwd, [...log, ...range, '--']);
}

export interface ChangedFile {
  /** Git's two letters: how the index differs from HEAD, and the file from the index. */
  state: string;
  file: string;
  /** In conflict, which may leave the file itself as it was. */
  unmerged: boolean;
  /** It is, and was there before that. */
  hasOurs: boolean;
  /** A merge or a switch changes its commit in the index, and leaves its files alone. */
  submodule: boolean;
}

/** Whether the index has a version of its own. */
export const isStaged = (state: string) => !'.?!'.includes(state[0]);

/** An entry of `git status --porcelain=v2 -z`, which has a `.` for no change. */
function parseChange(entry: string): ChangedFile {
  const fields = entry.split(' ');
  const [kind, state, submodule] = fields;
  if (kind === '?' || kind === '!')
    return {
      ...{ state: kind + kind, file: entry.slice(2) },
      ...{ unmerged: false, hasOurs: false, submodule: false },
    };
  const unmerged = kind === 'u';
  return {
    state,
    file: fields.slice(unmerged ? 10 : 8).join(' '),
    unmerged,
    // The mode of our side is zero where there is none.
    hasOurs: unmerged && Number(fields[4]) !== 0,
    submodule: submodule.startsWith('S'),
  };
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

/** The full name of a ref. For a branch that is another name for one, that is the other's. */
export async function fullRef(cwd: string, ref: string): Promise<string> {
  const { stdout } = await exec('git', ['rev-parse', '--symbolic-full-name', ref], { cwd });
  return stdout.trim();
}

/** The branch a checkout is on, as a full ref; `HEAD` when it is on none, as during a rebase. */
export const headRef = (cwd: string) => fullRef(cwd, 'HEAD');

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

/**
 * Whether a merge, rebase, cherry-pick or revert waits to be finished in a
 * checkout. A stash drops that state and applying it does not bring it back, so
 * the user's next commit would no longer be the merge they were making.
 */
export async function operationInProgress(cwd: string): Promise<boolean> {
  const states = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply'];
  return (await gitDirFiles(cwd, states)).length > 0;
}

/** Calls `run` with `files` in groups that fit a command line. */
export async function inGroups(
  files: readonly string[],
  run: (paths: readonly string[]) => Promise<void>,
): Promise<void> {
  for (let i = 0; i < files.length; i += PATHS_PER_CALL)
    await run(files.slice(i, i + PATHS_PER_CALL));
}

/** Runs a git command on `files`, however many. */
function gitOn(cwd: string, args: readonly string[], files: readonly string[]): Promise<void> {
  return inGroups(files, async (paths) => {
    await quietGit(cwd, ['--literal-pathspecs', ...args, '--', ...paths]);
  });
}

/**
 * Calls `work` with the environment for an index of its own, so that git's stays as it is, and with
 * the folder that is in, which goes afterwards.
 */
async function withOwnIndex<T>(
  work: (env: NodeJS.ProcessEnv, dir: string) => Promise<T>,
): Promise<T> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'merge-index-'));
  try {
    return await work({ ...process.env, GIT_INDEX_FILE: path.join(dir, 'index') }, dir);
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
}

/**
 * Those of `files` that the checkout has in a version which is in none of
 * `trees`: someone's work. So is what is in the way of one: the files in a folder
 * of its name, or a file in place of a folder that it was in. A missing file is
 * nobody's, as git takes a file away before it writes the new version. Works with
 * an index of its own, as git may not have recorded what it wrote.
 */
export async function filesUnlike(
  cwd: string,
  trees: readonly (string | undefined)[],
  files: readonly string[],
): Promise<string[]> {
  if (files.length === 0) return [];
  const inTheWay = files.flatMap((file) => inPlaceOfFolder(cwd, file) ?? []);
  return withOwnIndex(async (env) => {
    let unlike = [...new Set([...files, ...inTheWay])];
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

/** Our versions and the others of the files in conflict that the index has, as two trees. */
export async function treesInConflict(cwd: string): Promise<string[]> {
  const entries = await gitNames(cwd, ['ls-files', '--unmerged', '-z']);
  if (entries.length === 0) return [];
  const sideOf = (side: string) => {
    const files = new Map<string, Version>();
    for (const entry of entries) {
      const [mode, id, stage] = entry.split('\t', 1)[0].split(' ');
      if (stage === side) files.set(entry.slice(entry.indexOf('\t') + 1), { mode, id });
    }
    return treeOf(cwd, files);
  };
  return Promise.all(['2', '3'].map(sideOf));
}

/** Whether both are files with the same bytes, or links to the same. */
async function areSame(file: string, other: string): Promise<boolean> {
  const links = [file, other].map((name) => fs.promises.readlink(name).catch(() => undefined));
  const [link, otherLink] = await Promise.all(links);
  if (link !== undefined || otherLink !== undefined) return link === otherLink;
  try {
    const [one, two] = await Promise.all([file, other].map((name) => fs.promises.readFile(name)));
    return one.equals(two);
  } catch {
    return false;
  }
}

/**
 * Has git write `files` as they are in `tree` to a folder of their own, for `work`, which also gets
 * the environment for an index of that tree.
 */
function withCopies<T>(
  cwd: string,
  tree: string,
  files: readonly string[],
  work: (copies: string, env: NodeJS.ProcessEnv) => Promise<T>,
): Promise<T> {
  return withOwnIndex(async (env, dir) => {
    const copies = path.join(dir, 'files');
    await fs.promises.mkdir(copies);
    await quietGit(cwd, ['read-tree', tree], env);
    await inGroups(files, async (paths) => {
      const args = ['checkout-index', '-q', `--prefix=${copies.split(path.sep).join('/')}/`];
      await quietGit(cwd, [...args, '--', ...paths], env).catch((err: unknown) =>
        logWarn('git', 'could not write files again', { cwd, err: gitErrorText(err) }),
      );
    });
    return work(copies, env);
  });
}

/**
 * Those of `files` that are byte for byte as git writes them from `tree`. `filesUnlike` compares
 * what git would store, which for a file with conflict markers is something else if a filter such
 * as Git LFS stores files in another form.
 */
export async function filesWrittenFrom(
  cwd: string,
  tree: string,
  files: readonly string[],
): Promise<string[]> {
  if (files.length === 0) return [];
  return withCopies(cwd, tree, files, async (copies) => {
    const written: string[] = [];
    for (const file of files)
      if (await areSame(path.join(cwd, file), path.join(copies, file))) written.push(file);
    return written;
  });
}

/** A file as a commit or tree has it. */
export interface Version {
  mode: string;
  id: string;
}

/** Notes `files` in the index of `env`, without a look at what the checkout has. */
async function noteVersions(
  cwd: string,
  env: NodeJS.ProcessEnv,
  files: Iterable<[string, Version]>,
): Promise<void> {
  const input = [...files].map(([file, { mode, id }]) => `${mode} ${id}\t${file}\0`).join('');
  // With `core.ignoreStat`, git would take all that it notes there for unchanged.
  const note = ['-c', 'core.ignoreStat=false', 'update-index', '-z', '--index-info'];
  await runGit(note, { cwd, env, input });
}

/** A tree that has `files`, and no others. */
export function treeOf(cwd: string, files: ReadonlyMap<string, Version>): Promise<string> {
  return withOwnIndex(async (env) => {
    await noteVersions(cwd, env, files);
    return (await exec('git', ['write-tree'], { cwd, env })).stdout.trim();
  });
}

/** Those of `files` that no filter changes on their way into git, as Git LFS does. */
async function filesUnfiltered(cwd: string, files: readonly string[]): Promise<string[]> {
  const input = files.map((file) => `${file}\0`).join('');
  const args = ['check-attr', '-z', '--stdin', 'filter'];
  const { stdout } = await runGit(args, { cwd, input, maxBuffer });
  // Three entries each: the name, the attribute and its value.
  const values = stdout.split('\0').filter((_, i) => i % 3 === 2);
  return files.filter((_, i) => ['unspecified', 'unset'].includes(values[i]));
}

/**
 * Those of `files` that the checkout has in the version given, but for line endings and whether
 * one is executable. Git could not tell what a filter has taken out of a file, such as a password.
 */
export async function filesLike(
  cwd: string,
  files: ReadonlyMap<string, Version>,
): Promise<string[]> {
  if (files.size === 0) return [];
  const unfiltered = new Set(await filesUnfiltered(cwd, [...files.keys()]));
  return withOwnIndex(async (env) => {
    await noteVersions(
      cwd,
      env,
      [...files].filter(([file]) => unfiltered.has(file)),
    );
    const args = ['-c', 'core.fileMode=false', 'ls-files', '-z', '--modified'];
    const unlike = new Set((await quietGit(cwd, args, env)).stdout.split('\0'));
    return [...unfiltered].filter((file) => !unlike.has(file));
  });
}

/**
 * Whether git calls one of `files` changed even where nobody has touched what it wrote, as it does
 * with some line endings and filters. It does not switch over such a file, whatever is done to it.
 */
export async function isOneNeverClean(cwd: string, files: readonly string[]): Promise<boolean> {
  if (files.length === 0) return false;
  return withCopies(cwd, 'HEAD', files, async (copies, env) => {
    const at = { ...env, GIT_WORK_TREE: copies };
    let found = false;
    await inGroups(files, async (paths) => {
      const changed = await changedFiles(cwd, { args: ['--', ...paths], env: at });
      found ||= changed.some(({ state }) => state[1] === 'M');
    });
    return found;
  });
}

/** What git before 2.35 adds to the name of a file from a stash if another one is in its place. */
const BESIDE = '~Stashed changes';
/** What it adds to that of ours where the stash has a folder instead. */
const OURS_BESIDE = '~Updated upstream';

/** What git does with the files of a checkout when it applies a stash to the commit there. */
interface Applied {
  /** All that it writes. It leaves the others alone, even where they conflict with the stash. */
  written: ReadonlySet<string>;
  /** Those that are byte for byte as it writes them, with any conflict markers. */
  same: ReadonlySet<string>;
  /** Those that it calls a conflict, which may have another name than in the stash. */
  conflicts: ReadonlySet<string>;
}

export function filesApplied(cwd: string, sha: string): Promise<Applied> {
  return withOwnIndex(async (env, dir) => {
    const copies = path.join(dir, 'files');
    await fs.promises.mkdir(copies);
    await quietGit(cwd, ['read-tree', 'HEAD'], env);
    // Git takes files that are missing for unchanged. In a conflict, it writes them and fails.
    const at = { ...env, GIT_WORK_TREE: copies };
    await quietGit(cwd, ['stash', 'apply', '-q', sha], at).catch(() => undefined);
    const entries = await fs.promises.readdir(copies, { recursive: true, withFileTypes: true });
    const written = new Set<string>();
    const same = new Set<string>();
    for (const entry of entries.filter((e) => !e.isDirectory())) {
      const copy = path.join(entry.parentPath, entry.name);
      const file = path.relative(copies, copy).split(path.sep).join('/');
      written.add(file);
      for (const name of [file, `${file}${BESIDE}`])
        if (await areSame(path.join(cwd, name), copy)) same.add(name);
    }
    const unmerged = await gitNames(cwd, ['ls-files', '--unmerged', '-z'], env);
    const conflicts = new Set(unmerged.map((entry) => entry.slice(entry.indexOf('\t') + 1)));
    return { written, same, conflicts };
  });
}

/** Those of `files` that a commit or tree has. */
export async function filesOfTree(
  cwd: string,
  tree: string,
  files: readonly string[],
): Promise<Set<string>> {
  const found = new Set<string>();
  await inGroups(files, async (paths) => {
    const list = ['--literal-pathspecs', 'ls-tree', '-r', '--name-only', '-z', tree];
    for (const file of await gitNames(cwd, [...list, '--', ...paths])) found.add(file);
  });
  return found;
}

/** How git ended while it may have been writing files, which it does in place. */
export interface CutOff {
  /** What it was writing by then is not older than this. */
  since: number;
  /** Called with what it had only begun to write, before that goes, where it may be someone's. */
  save?: (files: string[]) => Promise<void>;
}

/** That of a git that failed or was stopped: `err` is what `runGit` rejected with. */
export function cutOff(err: unknown): CutOff | undefined {
  const since = writingSince(err);
  return since === undefined ? undefined : { since };
}

/** Whether git writes for `file` from `tree` what the checkout has there by now, or that and more. */
async function isBegun(cwd: string, tree: string, file: string): Promise<boolean> {
  const handle = await fs.promises.open(path.join(cwd, file), 'r');
  try {
    const { size } = await handle.stat();
    if (size === 0) return true;
    let at = 0;
    let differs = false;
    const seen = new AbortController();
    const onOutput = (chunk: Buffer) => {
      if (seen.signal.aborted) return;
      const begun = Buffer.alloc(Math.min(chunk.length, size - at));
      const read = fs.readSync(handle.fd, begun, 0, begun.length, at);
      differs = read < begun.length || !chunk.subarray(0, read).equals(begun);
      at += read;
      if (differs || at === size) seen.abort();
    };
    const args = [...NO_HOOKS, 'cat-file', '--filters', `${tree}:${file}`];
    await runGit(args, { cwd, onOutput, signal: seen.signal, ...BRIEFLY }).catch(() => undefined);
    return !differs && at === size;
  } finally {
    await handle.close();
  }
}

/** Those of `files` that git had only begun to write from one of `trees` when it ended. */
export async function filesBegun(
  cwd: string,
  trees: readonly (string | undefined)[],
  files: readonly string[],
  ended: CutOff | undefined,
): Promise<string[]> {
  if (!ended) return [];
  const { since, save } = ended;
  const isRecent = (file: string) => {
    try {
      const stat = fs.lstatSync(path.join(cwd, file));
      return stat.isFile() && stat.mtimeMs >= since;
    } catch {
      // It is gone, or in a folder that may not be entered.
      return false;
    }
  };
  const begun = new Set<string>();
  try {
    const recent = files.filter(isRecent);
    for (const tree of trees) {
      const left = recent.filter((file) => !begun.has(file));
      if (!tree || left.length === 0) continue;
      const has = await filesOfTree(cwd, tree, left);
      for (const file of left)
        if (has.has(file) && (await isBegun(cwd, tree, file))) begun.add(file);
    }
    if (begun.size > 0) await save?.([...begun]);
    return [...begun];
  } catch (err) {
    logWarn('git', 'could not tell what git had begun to write', { cwd, err: gitErrorText(err) });
    return [];
  }
}

/** What changes when someone writes a file: git goes by the same. Undefined if there is none. */
export function stampOf(cwd: string, file: string): string | undefined {
  try {
    const stat = fs.lstatSync(path.join(cwd, file), { bigint: true });
    if (stat.isDirectory()) return undefined;
    return [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(' ');
  } catch {
    return undefined;
  }
}

/** Whether a name is not UTF-8. Git does not find a file by what is left of such a name here. */
export const isGarbled = (file: string) => file.includes('\uFFFD');

/** Whether there is a folder with files in it, which git deletes to write a file of that name. */
function isUsedFolder(folder: string): boolean {
  if (!isFolder(folder)) return false;
  try {
    return fs
      .readdirSync(folder, { recursive: true, withFileTypes: true })
      .some((entry) => !entry.isDirectory());
  } catch {
    // Nobody can tell what is in one that may not be read.
    return true;
  }
}

/**
 * Removes the folders that nothing is left in without `files`, as git does where it deletes a file
 * itself. `git clean` leaves them, and `git status` does not show them.
 */
async function removeEmptied(cwd: string, files: readonly string[]): Promise<void> {
  const folders = [...new Set(files.flatMap(parentsOf))].sort((a, b) => b.length - a.length);
  for (const folder of folders)
    // Not behind a link that someone has put in place of one. A folder with something in it stays.
    if (parentsOf(folder).every((name) => isFolder(path.join(cwd, name))))
      await fs.promises.rmdir(path.join(cwd, folder)).catch(() => undefined);
}

/**
 * Puts those of `files` back to HEAD that have changed, in the checkout or its index. What someone
 * has put in the way of one, such as the files in a folder of that name, stays unless it is one of
 * them, too.
 */
export async function restoreFiles(
  cwd: string,
  files: readonly string[],
  /** Called with those that git is about to write or delete. */
  beforeWrite?: (files: string[]) => Promise<void>,
): Promise<void> {
  if (files.length === 0) return;
  const wanted = new Set(files);
  const all = await changedFiles(cwd);
  const changed = all.filter(({ file }) => wanted.has(file));
  const names = [...new Set(changed.map(({ file }) => file))];
  const committed = await filesOfTree(cwd, 'HEAD', names);
  const submodules = new Set(changed.filter((c) => c.submodule).map(({ file }) => file));
  const existing = names.filter((file) => !submodules.has(file) && committed.has(file));
  const added = names.filter((file) => !submodules.has(file) && !committed.has(file));
  // Git forgets that it is to skip a file when it writes that, and an older one when it resets it.
  const skipped = new Set(existing.length > 0 ? await filesFlagged(cwd, 'sS') : []);
  // Of what a sparse checkout leaves out, git has only changed the index.
  const gone = existing.filter((file) => isFolder(path.join(cwd, file)) !== false);
  await gitOn(cwd, ['reset', '-q'], [...submodules, ...added, ...gone]);
  if (gone.length > 0) for (const file of await filesFlagged(cwd, 'sS')) skipped.add(file);
  const leftOut = new Set(gone.filter((file) => skipped.has(file)));
  // By the name of a folder, git would delete all that is in it, which is not git's.
  const at = (file: string) => path.join(cwd, file);
  const written = added.filter((file) => isFolder(at(file)) === false);
  await beforeWrite?.(written);
  await gitOn(cwd, ['clean', '-fqx'], written);
  const emptied = added.filter((file) => isFolder(at(file)) && !isUsedFolder(at(file)));
  await gitOn(cwd, ['clean', '-fqx'], emptied);
  const folders = [...submodules].filter((file) => !committed.has(file)).map((file) => `${file}/`);
  await removeEmptied(cwd, [...added, ...folders]);
  const free = existing.filter((file) => !leftOut.has(file) && !inPlaceOf(cwd, file));
  await beforeWrite?.(free);
  await gitOn(cwd, ['checkout', '-q', 'HEAD'], free);
  await flagFiles(
    cwd,
    '--skip-worktree',
    [...leftOut, ...free].filter((file) => skipped.has(file)),
  );
  // This needs no names, but would also drop what someone else has staged.
  const others = all.filter(({ file }) => !wanted.has(file));
  if (changed.some(({ file }) => isGarbled(file)) && others.every(({ state }) => !isStaged(state)))
    await quietGit(cwd, ['reset', '-q', '--merge', 'HEAD']);
}

/** Puts `files` back to HEAD in the index, whatever the checkout has there. */
export const unstage = (cwd: string, files: readonly string[]): Promise<void> =>
  gitOn(cwd, ['reset', '-q'], files);

/** Writes those of `files` that are gone as they are in `tree`, without staging them. */
export async function writeMissing(
  cwd: string,
  tree: string,
  files: readonly string[],
): Promise<void> {
  const isGone = (file: string) => isFolder(path.join(cwd, file)) === undefined;
  const missing = files.filter((file) => isGone(file) && !inPlaceOfFolder(cwd, file));
  if (missing.length === 0) return;
  const input = missing.map((file) => `${file}\0`).join('');
  // Another git may have the checkout's index locked, such as the `git status` of an editor.
  await withOwnIndex(async (env) => {
    await quietGit(cwd, ['read-tree', tree], env);
    await runGit([...NO_HOOKS, 'checkout-index', '-z', '--stdin'], { cwd, env, input });
  });
}

/**
 * `restoreFiles` for a checkout where someone may have worked since: only files
 * in one of the versions git may have written, which are those in `trees`, and
 * those that it had only begun to write as it `ended`.
 */
export async function restoreLeftBehind(
  cwd: string,
  trees: readonly (string | undefined)[],
  files: readonly string[],
  ended: CutOff | undefined,
): Promise<void> {
  // Git has ended, so one that changes from here on is someone's.
  const changed = new Set((await changedFiles(cwd)).map(({ file }) => file));
  const left = files.filter((file) => changed.has(file));
  const theirs = new Set(await filesUnlike(cwd, trees, left));
  for (const file of await filesBegun(cwd, trees, [...theirs], ended)) theirs.delete(file);
  await restoreFiles(
    cwd,
    left.filter((file) => !theirs.has(file)),
  );
}

// --- Stashes ---

/** Whether there is a folder of that name. Undefined when there is nothing, as far as can be seen. */
export function isFolder(file: string): boolean | undefined {
  try {
    return fs.lstatSync(file, { throwIfNoEntry: false })?.isDirectory();
  } catch {
    // In a folder that may not be entered.
    return undefined;
  }
}

/** Whether a folder has a repository in it or is one, as far as it can be read. */
async function mayHoldRepository(folder: string): Promise<boolean> {
  try {
    const entries = await fs.promises.readdir(folder, { recursive: true, withFileTypes: true });
    return entries.some((entry) => entry.name === '.git');
  } catch {
    return true;
  }
}

/**
 * What git would delete as it sets changes aside: where HEAD has a file, a folder with something in
 * it that is not in the index, or where HEAD has a folder, a file like that. Git leaves it out of
 * the stash, ignored or not, and writes again what is committed. Of a repository, it stashes no
 * more than the name of a commit, or nothing before the first one.
 */
export async function lostByStash(cwd: string): Promise<string[]> {
  // Git does not write submodules.
  const args = ['--no-renames', '--ignore-submodules=all', '--diff-filter=DT', 'HEAD', '--'];
  const changes = await gitNames(cwd, ['diff', '--name-status', '-z', ...args]);
  const known = new Map<string, boolean | undefined>();
  const isFolderNow = (name: string) => {
    if (!known.has(name)) known.set(name, isFolder(path.join(cwd, name)));
    return known.get(name);
  };
  const lost = new Set<string>();
  const inPlace = new Set<string>();
  for (let i = 1; i < changes.length; i += 2) {
    const [state, file] = [changes[i - 1], changes[i]];
    const parent = parentsOf(file).find((name) => !isFolderNow(name));
    if (parent !== undefined) {
      if (isFolderNow(parent) === false) inPlace.add(parent);
    } else if (state === 'T') {
      if (isUsedFolder(path.join(cwd, file))) lost.add(file);
    } else if (isFolderNow(file)) {
      inPlace.add(file);
    }
  }
  await inGroups([...inPlace], async (names) => {
    const args = ['--literal-pathspecs', 'ls-files', '--others', '-z', '--', ...names];
    const untracked = await gitNames(cwd, args);
    for (const name of names)
      if (
        untracked.some((file) => file === name || file.startsWith(`${name}/`)) ||
        (isFolderNow(name) && (await mayHoldRepository(path.join(cwd, name))))
      )
        lost.add(name);
  });
  return [...lost];
}

/**
 * What keeps git from stashing anything: new files that the index has only the `names` of, after
 * `git add --intent-to-add`. And what it cannot put back, or deletes if it is ignored: what is
 * `inPlace` of a new file that is staged, a folder of that name or a file where it had a folder.
 */
export async function notStashable(cwd: string): Promise<{ names: string[]; inPlace: string[] }> {
  const changed = await changedFiles(cwd, { args: ['--untracked-files=no'] });
  const names = changed
    .filter(({ state, unmerged }) => state[1] === 'A' && !unmerged)
    .map(({ file }) => file);
  const inPlace = changed
    .filter(({ state }) => state === 'AD')
    .flatMap(({ file }) => inPlaceOf(cwd, file) ?? []);
  return { names, inPlace: [...new Set(inPlace)] };
}

/** The files in the index that `git ls-files -v` marks with one of these letters. */
export async function filesFlagged(cwd: string, letters: string): Promise<string[]> {
  const entries = await gitNames(cwd, ['ls-files', '-v', '--stage', '-z']);
  // Git leaves what is checked out in a submodule alone.
  const flagged = entries.filter((e) => letters.includes(e[0]) && !e.startsWith('160000 ', 2));
  return flagged.map((entry) => entry.slice(entry.indexOf('\t') + 1));
}

/** How long to wait for a git that has the index locked, such as the `git status` of an editor. */
const INDEX_LOCKED_MS = 2_000;
const INDEX_POLL_MS = 50;

/** Sets such a flag for files in the index, or takes it off, with an option of `git update-index`. */
export async function flagFiles(
  cwd: string,
  option: string,
  files: readonly string[],
  env?: NodeJS.ProcessEnv,
): Promise<void> {
  if (files.length === 0) return;
  const input = files.map((file) => `${file}\0`).join('');
  const started = Date.now();
  for (;;) {
    try {
      await runGit([...NO_HOOKS, 'update-index', option, '-z', '--stdin'], { cwd, env, input });
      return;
    } catch (err) {
      const reason = gitErrorText(err);
      if (!reason.includes('index.lock') || Date.now() - started > INDEX_LOCKED_MS)
        throw new Error(reason);
      await new Promise((resolve) => setTimeout(resolve, INDEX_POLL_MS));
    }
  }
}

/** What is a file now, or a link, where there was a folder that `file` was in. */
function inPlaceOfFolder(cwd: string, file: string): string | undefined {
  return parentsOf(file).find((name) => isFolder(path.join(cwd, name)) === false);
}

/** That, or the name of a file that is gone if there is a folder with files in it now. */
export const inPlaceOf = (cwd: string, file: string) =>
  isUsedFolder(path.join(cwd, file)) ? file : inPlaceOfFolder(cwd, file);

/**
 * Files with edits that git was told not to look for: with `git update-index --assume-unchanged`,
 * or with `core.ignoreStat`, which has it flag every file that it writes. With other `letters` (see
 * `filesFlagged`), it may also have been told to skip them. That one is gone does not count, unless
 * something else is there now. See hidden-edits.ts for what becomes of them.
 */
export async function hiddenEdits(cwd: string, letters = 'h'): Promise<string[]> {
  const hidden = new Set((await filesFlagged(cwd, letters)).filter((file) => !isGarbled(file)));
  if (hidden.size === 0) return [];
  const [index] = await gitDirFiles(cwd, ['index']);
  // Git looks into a file that is as new as the index, so the copy of that must not be any newer.
  const time = Math.floor((await fs.promises.stat(index)).mtimeMs / 1000);
  return withOwnIndex(async (env, dir) => {
    const copy = path.join(dir, 'index');
    await fs.promises.copyFile(index, copy);
    await fs.promises.utimes(copy, time, time);
    await flagFiles(cwd, '--no-assume-unchanged', [...hidden], env);
    await flagFiles(cwd, '--no-skip-worktree', [...hidden], env);
    const changed = await changedFiles(cwd, { args: ['--untracked-files=no'], env });
    return changed
      .filter(({ file }) => hidden.has(file))
      .filter(({ state: [, onDisk], file }) =>
        onDisk === 'D' ? inPlaceOf(cwd, file) !== undefined : onDisk !== '.',
      )
      .map(({ file }) => file);
  });
}

/** The folders a file is in, from the outside in. */
export function parentsOf(file: string): string[] {
  const parts = file.split('/').slice(0, -1);
  return parts.map((_, depth) => parts.slice(0, depth + 1).join('/'));
}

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
 * another worktree are there too, so `head` and `ref` are what the operation
 * began on, and `since` is when.
 */
export async function leftAutostash(
  cwd: string,
  head: string,
  ref: string,
  since = 0,
): Promise<string | undefined> {
  const branch = ref === 'HEAD' ? '(no branch)' : ref.replace(/^refs\/heads\//, '');
  // Git before 2.36 names only what comes after the last slash.
  const said = [branch, path.posix.basename(branch)].map((name) => `On ${name}: autostash`);
  const args = ['stash', 'list', '--format=%H%x00%P%x00%gs%x00%s%x00%ct'];
  const { stdout } = await exec('git', args, { cwd });
  for (const line of stdout.split('\n')) {
    const [sha, parents = '', subject, message, seconds] = line.split('\0');
    const isRecent = Number(seconds) >= Math.floor(since / 1000);
    if (subject === 'autostash' && parents.startsWith(head) && said.includes(message) && isRecent)
      return sha;
  }
  return undefined;
}

/**
 * The commit of the changes git has set aside for a rebase that began on `head`, as it names it in
 * what it has printed, in whatever language.
 */
export async function namedAutostash(
  cwd: string,
  head: string,
  printed: string,
): Promise<string | undefined> {
  for (const [name] of printed.matchAll(/\b[0-9a-f]{4,64}\b/g)) {
    const args = ['rev-list', '--parents', '-n', '1', name, '--'];
    const { stdout } = await exec('git', args, { cwd }).catch(() => ({ stdout: '' }));
    const [sha, parent, staged] = stdout.trim().split(' ');
    // A stash also has a commit of what was staged.
    if (parent === head && staged) return sha;
  }
  return undefined;
}

/** The files that a stash changes, staged or not. */
export async function filesOfStash(cwd: string, sha: string): Promise<string[]> {
  const base = `${sha}^1`;
  return [...(await filesIn(cwd, [base, sha])), ...(await filesIn(cwd, [base, `${sha}^2`]))];
}

/** As `git stash store`, which may not run in a worktree a Docker agent can write. */
async function listStash(cwd: string, sha: string, message: string): Promise<void> {
  await quietGit(cwd, ['update-ref', '--create-reflog', '-m', message, 'refs/stash', sha]);
}

/** Has what git set aside for an operation on the list, as if git had left it there. */
export async function listAutostash(cwd: string, sha: string): Promise<void> {
  if (!(await listedStash(cwd, { sha }))) await listStash(cwd, sha, 'autostash');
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
 * Ends conflicts with a stash that git has `applied` for what was there before, and takes out what
 * else it has written, which are files in `own`. What was there is not always what is committed:
 * git also applies a stash to a file with staged changes, which are kept but no longer staged then.
 */
async function keepOurs(
  cwd: string,
  { written, same }: Applied,
  conflicts: readonly ChangedFile[],
  own: readonly string[],
): Promise<void> {
  const ours = conflicts.filter((c) => c.hasOurs && !c.submodule).map(({ file }) => file);
  // The others may have edits, which git has not written over either.
  const mixed = ours.filter((file) => written.has(file));
  await gitOn(cwd, ['checkout', '-q', '--ours'], mixed);
  // Edited since, or with git's version beside it, a file is not git's.
  const isEdited = (file: string) => !same.has(file) && isFolder(path.join(cwd, file)) === false;
  const names = [...conflicts.map(({ file }) => file), ...own];
  const kept = new Set([
    ...ours,
    ...names.filter((file) => isEdited(file) || same.has(`${file}${BESIDE}`)),
  ]);
  await gitOn(cwd, ['reset', '-q'], [...kept]);
  const copies = [...same].filter((file) => file.endsWith(OURS_BESIDE));
  await restoreFiles(cwd, [
    ...names.filter((file) => !kept.has(file)),
    ...[...same].filter((file) => file.endsWith(BESIDE)),
    ...copies,
    // By its own name, git has put a folder there, and may have taken it out of the index.
    ...copies.map((file) => file.slice(0, -OURS_BESIDE.length)),
  ]);
}

/**
 * Writes those of `files` that git has left out as it applied a stash, which it does not say: with
 * `--index`, those outside a sparse checkout.
 */
async function writeLeftOut(cwd: string, sha: string, files: readonly string[]): Promise<void> {
  const missing = files.filter((file) => isFolder(path.join(cwd, file)) === undefined);
  if (missing.length === 0) return;
  // What the stash deletes is not in it, and what is staged is in the index, unless that is that
  // the file is not in the index any more.
  const args = ['--cached', '--no-renames', '--ignore-submodules=all', '--diff-filter=DMT', sha];
  const others = new Set(await gitNames(cwd, ['diff', '--name-only', '-z', ...args, '--']));
  // One that the commit there does not have any more, git has changed under its new name.
  const before = await filesOfTree(cwd, `${sha}^1`, missing);
  const now = await filesOfTree(cwd, 'HEAD', missing);
  const leftOut = missing.filter(
    (file) => others.has(file) && (now.has(file) || !before.has(file)),
  );
  await gitOn(cwd, ['checkout', '-q', '--ignore-skip-worktree-bits', sha], leftOut);
  // This staged them as well.
  await gitOn(cwd, ['reset', '-q', `${sha}^2`], leftOut);
}

/**
 * Applies a stash; `staged` stages again what was. None of its changes stay where they conflict
 * with what is there now, or cannot be written.
 */
async function applyStash(
  cwd: string,
  sha: string,
  { staged = false, ended }: { staged?: boolean; ended?: CutOff },
): Promise<void> {
  const files = await filesOfStash(cwd, sha);
  const versions = [sha, `${sha}^2`, `${sha}^1`];
  // Some or all of it may be there already, if the app or git was killed at this once, or still, if
  // that was as git set it aside. Git writes over no file that has changes.
  await restoreLeftBehind(cwd, versions, files, ended);
  const before = await changedFiles(cwd);
  // Git would unstage them first, and then fail.
  const stages =
    staged &&
    (await gitNames(cwd, ['diff', '--name-only', '-z', `${sha}^1`, `${sha}^2`])).length > 0;
  if (stages && before.some(({ state }) => isStaged(state)))
    throw new Error('other changes are staged there');
  // Git would write over a link without a word, unless it knows a file by that name.
  const known = new Set(files);
  const inPlace = files.map((file) => inPlaceOfFolder(cwd, file));
  const link = inPlace.find((name) => name !== undefined && !known.has(name));
  if (link) throw new Error(`${link} is not a folder there any more`);
  try {
    await quietGit(cwd, ['stash', 'apply', ...(stages ? ['--index'] : []), sha]);
  } catch (err) {
    const conflicts = (await changedFiles(cwd)).filter((c) => c.unmerged);
    const theirs = new Set(before.map(({ file }) => file));
    const own = files.filter((file) => !theirs.has(file));
    // Git does not begin where there are any.
    if (conflicts.length > 0 && !before.some((c) => c.unmerged))
      await keepOurs(cwd, await filesApplied(cwd, sha), conflicts, own);
    else await restoreLeftBehind(cwd, versions, own, cutOff(err));
    throw err;
  }
  await writeLeftOut(cwd, sha, files);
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
    onApplied,
    ...how
  }: {
    /** Stages again what was. */
    staged?: boolean;
    /** How git did, as it set them aside or put them back. */
    ended?: CutOff;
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
    await applyStash(cwd, commit, how);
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

/**
 * `unstash` for changes that git has just failed to put back itself. Where they conflict, it leaves
 * files with conflict markers, which the next commit would take along.
 */
export async function unstashLeft(cwd: string, sha: string): Promise<string | undefined> {
  try {
    const files = await filesOfStash(cwd, sha);
    const conflicts = (await changedFiles(cwd)).filter((c) => c.unmerged);
    const applied = conflicts.length > 0 ? await filesApplied(cwd, sha) : undefined;
    const isGits = (file: string) => files.includes(file) || applied?.conflicts.has(file);
    // Otherwise they are someone's, and git has not begun.
    if (applied && conflicts.some(({ file }) => isGits(file)))
      await keepOurs(cwd, applied, conflicts, files);
  } catch (err) {
    logWarn('git', 'could not end the conflicts with a stash', { cwd, err: gitErrorText(err) });
  }
  return unstash(cwd, { sha });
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

/** Makes a branch of a commit that no branch would have otherwise. */
export async function keepCommit(cwd: string, commit: string, branch: string): Promise<void> {
  await quietGit(cwd, ['branch', '--no-track', branch, commit]);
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
 * and never does for a squash. Then puts back what git had set aside; see
 * `unstash` for how it `ended`. `ref` is the branch. Resolves to what to tell
 * the user, if anything.
 */
export async function endOperation(
  cwd: string,
  kind: 'merge' | 'rebase',
  ref: string,
  ended: CutOff | undefined,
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
  return autostash ? unstash(cwd, { sha: autostash }, { ended }) : undefined;
}
