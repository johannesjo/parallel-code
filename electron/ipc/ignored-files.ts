// The files in a checkout that git ignores and would overwrite without a word: it takes them for
// something that can be made again. For a user, one can be notes or a password that nobody else has
// a copy of, and `git status` does not show them, so the app looks for them before git writes there.
// `git merge --no-overwrite-ignore` does not help, as it is only heeded for a fast-forward.

import path from 'path';
import { ignoredFilesNote } from '../shared/file-list.js';
import { isAppWritten, mainCheckoutOf } from './claude-folder.js';
import { type GitStep, runGit } from './git-exec.js';
import { BRIEFLY, mergeTrees } from './git-merge-tree.js';
import {
  filesIn,
  filesLike,
  gitNames,
  inGroups,
  isFolder,
  parentsOf,
  treeOf,
  type Version,
} from './git-undo.js';
import { isSparse } from './hidden-edits.js';
import { plainFs as fs } from './plain-fs.js';
import { isAncestor } from './sandboxed-git-ops.js';
import { sandboxedWorktreeOf } from './sandboxed-worktrees.js';

/** What git is about to do in a checkout. */
export interface Move extends GitStep {
  operation: 'merge' | 'rebase' | 'reset';
  /** What it does that to. The checkout may have to switch to it first. */
  from: string;
  /** What it brings into that, or goes to. */
  to: string;
}

/**
 * A file that git is about to write but does not track in the checkout yet, as it writes it first.
 * Without an `id`, the app could not write that again.
 */
interface Incoming extends Partial<Version> {
  /** Git comes to it later on, when it may ignore more files than now. */
  isLate?: boolean;
  /** As a rebase has it when it deletes it again. */
  takenOut?: Version;
}

const SUBMODULE = '160000';
/** Whatever `diff.ignoreSubmodules` says. */
const WITH_SUBMODULES = ['--ignore-submodules=none'];

/** The files that a commit or tree has and the index does not. */
async function newIn(cwd: string, tree: string): Promise<Map<string, Version>> {
  const args = ['diff', '--cached', '-R', '--raw', '--no-abbrev', '-z', '--no-renames'];
  const found = await gitNames(cwd, [...args, ...WITH_SUBMODULES, '--diff-filter=A', tree, '--']);
  const files = new Map<string, Version>();
  // Two entries each: `:<old mode> <new mode> <old id> <new id> A`, and the name.
  for (let i = 1; i < found.length; i += 2) {
    const [, mode, , id] = found[i - 1].split(' ');
    files.set(found[i], { mode, id });
  }
  return files;
}

/**
 * The same for the merge of `to`, which has these new files itself, into `from`. Git makes it in
 * memory if it can: only that tells where files go that one side has added to a folder that the
 * other one has renamed.
 */
async function newInMerge(
  cwd: string,
  { from, to, signal }: Move,
  theirs: ReadonlyMap<string, Version>,
): Promise<Map<string, Incoming>> {
  const files = new Map<string, Incoming>();
  const merged = await mergeTrees(cwd, from, to, { ...BRIEFLY, namesOnly: true, signal });
  if (merged.kind !== 'unknown') {
    for (const [file, { mode }] of await newIn(cwd, merged.tree))
      files.set(file, theirs.get(file) ?? { mode });
    return files;
  }
  // All that this side has changed, even if the other one has another name for it by now. Git
  // itself says so if they have no commit in common.
  const args = [...WITH_SUBMODULES, '--diff-filter=d', `${from}...${to}`];
  const changed = await filesIn(cwd, args).catch(() => []);
  for (const file of changed) {
    const version = theirs.get(file);
    if (version) files.set(file, version);
  }
  return files;
}

/**
 * What one commit of `from` writes and another one deletes, such as settings taken out of git
 * again, as it was by then. That is not all that a rebase onto `to` writes on its way: a commit
 * that renames a folder which the merge as a whole does not takes new files of `to` along. Only
 * replaying each commit could tell.
 */
async function comeAndGo(
  cwd: string,
  { from, to }: Pick<Move, 'from' | 'to'>,
): Promise<Map<string, Version>> {
  const log = ['log', '--topo-order', '--no-show-signature', '--format=', '--no-merges'];
  const raw = ['--raw', '--no-abbrev', '-z', '--no-renames'];
  const changes = await gitNames(cwd, [...log, ...raw, `${to}..${from}`, '--']);
  const written = new Set<string>();
  const deleted = new Map<string, Version>();
  // Two entries each: `:<old mode> <new mode> <old id> <new id> <letter>`, and the name.
  for (let i = 1; i < changes.length; i += 2) {
    const [mode, , id, , letter] = changes[i - 1].slice(1).split(' ');
    if (letter !== 'D') written.add(changes[i]);
    // The newest commit comes first.
    else if (!deleted.has(changes[i])) deleted.set(changes[i], { mode, id });
  }
  return new Map([...deleted].filter(([file]) => written.has(file)));
}

/** The files that git writes for a move and does not track in the checkout yet. */
async function findIncoming(cwd: string, move: Move): Promise<Map<string, Incoming>> {
  const { operation, from, to } = move;
  if (operation === 'rebase' && (await isAncestor(cwd, to, from))) return new Map();
  const theirs = await newIn(cwd, to);
  if (operation === 'reset') return theirs;
  const merged = await newInMerge(cwd, move, theirs);
  // Of a name that comes twice, the last one counts: that is where git goes first.
  if (operation === 'merge')
    return new Map<string, Incoming>([
      ...merged,
      ...(from === 'HEAD' ? [] : await newIn(cwd, from)),
    ]);
  const files = new Map<string, Incoming>();
  for (const file of merged.keys()) files.set(file, { isLate: true });
  for (const [file, version] of theirs) files.set(file, version);
  for (const [file, takenOut] of await comeAndGo(cwd, move))
    files.set(file, { ...(files.get(file) ?? { isLate: true }), takenOut });
  return files;
}

/**
 * What the checkout has in place of these files: `files` of their names, or where git needs a
 * folder, and whether it only comes to that later on, and `folders` that it needs a file in place of.
 */
function findInPlace(
  cwd: string,
  incoming: ReadonlyMap<string, Incoming>,
): { files: Map<string, boolean>; folders: string[] } {
  const known = new Map<string, boolean | undefined>();
  const isFolderThere = (name: string) => {
    if (!known.has(name)) known.set(name, isFolder(path.join(cwd, name)));
    return known.get(name);
  };
  const files = new Map<string, boolean>();
  const folders: string[] = [];
  for (const [file, { mode, isLate = false }] of incoming) {
    const end = [...parentsOf(file), file].find((name) => !isFolderThere(name));
    // Of a submodule, git makes no more than the folder.
    if (end === undefined && mode !== SUBMODULE) folders.push(file);
    if (end !== undefined && isFolderThere(end) === false)
      files.set(end, isLate && files.get(end) !== false);
  }
  return { files, folders };
}

/** Those of `files` that git ignores by the rules that the checkout has now. */
async function ignoredAmong(
  cwd: string,
  files: readonly string[],
  { signal }: GitStep,
): Promise<string[]> {
  if (files.length === 0) return [];
  // The names as they are would be patterns.
  const input = files.map((file) => `./${file}\0`).join('');
  const ask = (...options: string[]) => {
    const args = ['check-ignore', ...options, '--stdin', '-z'];
    return runGit(args, { cwd, input, signal, maxBuffer: Infinity }).catch((err: unknown) => {
      if ((err as { code?: unknown }).code === 1) return { stdout: '' };
      throw err;
    });
  };
  const askWithoutIndex = () => ask('--no-index');
  // With the index, git fails over a file in a submodule, and is slow with many. But a sparse
  // checkout can have rules that are only there.
  const answer = (await isSparse(cwd)) ? ask().catch(askWithoutIndex) : askWithoutIndex();
  const ignored = (await answer).stdout.split('\0').filter(Boolean);
  return ignored.map((file) => file.slice(2));
}

/** What git ignores in `folders`: files, and other folders where it ignores all that is in them. */
async function ignoredIn(cwd: string, folders: readonly string[]): Promise<string[]> {
  const list = ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory'];
  const ignored: string[] = [];
  await inGroups(folders, async (names) => {
    const args = ['--literal-pathspecs', ...list, '--no-empty-directory', '--', ...names];
    ignored.push(...(await gitNames(cwd, args)));
  });
  return ignored;
}

/**
 * Those of `files` that git has neither in the index nor in the last commit. It puts a file back
 * that someone has only taken out of the index, and what is there now, when it sets changes aside.
 */
async function untracked(cwd: string, files: readonly string[]): Promise<string[]> {
  if (files.length === 0) return [];
  const all = ['ls-files', '-z'];
  // It fails where there is no commit yet.
  const names = await gitNames(cwd, [...all, '--with-tree=HEAD']).catch(() => gitNames(cwd, all));
  const tracked = new Set(names);
  return files.filter((file) => !tracked.has(file));
}

/** Whether the app may have put links into a checkout, as it does into the worktrees it makes. */
function mayHaveOwnLinks(cwd: string): boolean {
  try {
    return mainCheckoutOf(cwd) !== undefined;
  } catch {
    // Someone has moved git's folder and left a link to it.
    return false;
  }
}

/** Whether something would be lost with a file, or with one that is in a folder. */
async function holdsWork(at: string, countsLinks: boolean): Promise<boolean> {
  const stat = await fs.promises.lstat(at).catch(() => undefined);
  if (!stat) return false;
  if (stat.isSymbolicLink()) return countsLinks;
  // An agent's sandbox leaves empty files and devices behind.
  if (!stat.isDirectory()) return stat.isFile() && stat.size > 0;
  const entries = await fs.promises.readdir(at).catch(() => undefined);
  // Nobody can tell what is in one that may not be read.
  if (!entries) return true;
  for (const entry of entries) if (await holdsWork(path.join(at, entry), countsLinks)) return true;
  return false;
}

/** Those of `files` that the checkout has as git is about to write them, or as it deletes them. */
async function alikeAmong(
  cwd: string,
  incoming: ReadonlyMap<string, Incoming>,
  files: Iterable<string>,
): Promise<string[]> {
  const written = new Map<string, Version>();
  const deleted = new Map<string, Version>();
  for (const file of files) {
    const { mode, id, takenOut } = incoming.get(file) ?? {};
    if (mode && id) written.set(file, { mode, id });
    if (takenOut) deleted.set(file, takenOut);
  }
  return [...(await filesLike(cwd, written)), ...(await filesLike(cwd, deleted))];
}

/**
 * The files that would be lost, by name, or by that of a folder where git ignores all that is in
 * it. A file that is as git writes it does not count, nor does what the app has put there: Claude's
 * settings with nothing in them, and links in a worktree, which only lead to files.
 */
export async function ignoredInTheWay(cwd: string, asked: Move): Promise<string[]> {
  // A Docker task is replayed in memory, and its checkout then goes to the result, as in a merge.
  const isInMemory = asked.operation === 'rebase' && sandboxedWorktreeOf(cwd) !== null;
  const incoming = await findIncoming(cwd, isInMemory ? { ...asked, operation: 'merge' } : asked);
  const { files, folders } = findInPlace(cwd, incoming);
  // Git itself refuses to write over one that it does not ignore by then.
  const found = [...files].filter(([, isLate]) => isLate).map(([file]) => file);
  const others = [...files.keys()].filter((file) => !files.get(file));
  found.push(
    ...(await ignoredAmong(cwd, others, asked)),
    ...(await ignoredIn(cwd, await untracked(cwd, folders))),
  );
  if (found.length === 0) return [];
  const alike = new Set(await alikeAmong(cwd, incoming, found));
  const unlike = found.filter((file) => !alike.has(file));
  // Git for Windows writes through a junction, which looks like any other link here.
  const countsLinks = process.platform === 'win32' || !mayHaveOwnLinks(cwd);
  const lost: string[] = [];
  for (const file of await untracked(cwd, unlike)) {
    if (!(await holdsWork(path.join(cwd, file), countsLinks))) continue;
    if (!(await isAppWritten(cwd, file))) lost.push(file);
  }
  return lost;
}

/** Refuses what would lose ignored files. `what` names it to the user, or to an agent. */
export async function requireNoneIgnored(
  cwd: string,
  what: 'merge' | 'update' | 'reset' | 'branch switch',
  move: Move,
): Promise<void> {
  const files = await ignoredInTheWay(cwd, move);
  if (files.length > 0) throw new Error(ignoredFilesNote(what, cwd, files));
}

/**
 * The files that git writes to go to `tree` but that the checkout has like that already. It leaves
 * them as they are, unless that is undone, which deletes them.
 */
export async function alikeAlready(cwd: string, tree: string): Promise<string[]> {
  const incoming = await newIn(cwd, tree);
  return alikeAmong(cwd, incoming, findInPlace(cwd, incoming).files.keys());
}

/**
 * The same for the files that a rebase onto `to` deletes itself, as the commits of the checkout
 * take them out of git again. The app makes a tree of them, as no commit has to have them all.
 */
export async function alikeTakenOut(
  cwd: string,
  to: string,
): Promise<{ tree: string; files: string[] } | undefined> {
  const takenOut = await comeAndGo(cwd, { from: 'HEAD', to });
  const { files: inPlace } = findInPlace(cwd, takenOut);
  const versions = new Map([...takenOut].filter(([file]) => inPlace.has(file)));
  const files = await filesLike(cwd, versions);
  return files.length > 0 ? { tree: await treeOf(cwd, versions), files } : undefined;
}
