import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { atomicWriteFileSync } from '../mcp/atomic.js';
import { errMessage, warn as logWarn } from '../log.js';

/**
 * Folders a Docker agent has had write access to, and the options host git
 * runs with in them.
 *
 * Git runs programs its config and hooks name, and in such a folder the agent
 * wrote some of the files git finds them in: the git dir of a repository or
 * submodule inside it, or the hook scripts a project's `core.hooksPath` points
 * into it (husky's `.husky/_`). The app runs git in a task's folder unasked
 * (the changes view polls `git status`), so a container could otherwise have a
 * program run on the host just by writing files.
 *
 * Two kinds of folder are marked: a worktree task's worktree, and the checkout
 * a direct task works in. The container mounts keep the git dir out of the
 * agent's reach (docker-git-mounts.ts), and in a checkout also the task
 * worktrees under `.worktrees`. A read-only mount of a single file may not
 * hold on a case-insensitive host, where the container can reach the file by
 * another spelling. So git runs with the git dirs and work tree the folder had
 * when it was marked, given in its environment, and never reads the `.git`
 * file or `commondir` that lead there; a folder whose `.git` no longer leads
 * there is refused.
 *
 * A folder is marked when a Docker agent starts in it, and at startup for every
 * saved Docker task, so one an older version ran stays covered. A journal keeps
 * the marks across restarts. Removing a worktree drops its mark; a checkout's
 * lasts as long as its direct task.
 */

/** Where the app makes task worktrees in a project (`worktreePathFor`). */
export const WORKTREES_FOLDER = '.worktrees';

/** What a direct task's container mounts read-only in the checkout it otherwise writes. */
const CHECKOUT_READ_ONLY = new Set(['.git', WORKTREES_FOLDER]);

/** The git dirs and work tree host git uses for a folder, by real path. */
interface GitDirs {
  /** The top of the checkout, where its `.git` is. */
  workTree: string;
  gitDir: string;
  commonDir: string;
  /** Digest of a linked worktree's `config.worktree`, which the git dir mount may expose. */
  configWorktree: string | null;
}

interface Mark {
  /** The folder's real path, matched as well as the path it was marked by. */
  real: string;
  /** A direct task's checkout rather than a worktree. */
  checkout: boolean;
  /** What git read when the folder was marked; null if that failed the checks. */
  git: GitDirs | null;
}

/** Marked folders, by resolved path. */
const marked = new Map<string, Mark>();
let journalPath: string | null = null;
/** The folder `neutralFolder` made, once it has. */
let neutral: string | null = null;

const JOURNAL_VERSION = 1;

/**
 * Set for every git command run in a marked folder:
 * - no fsmonitor, hooks or submodule recursion, the three ways git runs
 *   something configured in a git dir the agent made or a script it wrote;
 * - `diff.ignoreSubmodules=dirty` keeps `commit -a` from asking a submodule
 *   whether its files changed, which runs git, and so its config, inside it;
 * - submodule summaries and logs would run git there too, as would the
 *   autostash a user's config may turn on for rebase and merge.
 * A null device as the hooks path finds no hook and makes git warn about none.
 */
export const SANDBOXED_GIT_CONFIG: readonly string[] = [
  'core.fsmonitor=false',
  `core.hooksPath=${os.devNull}`,
  'diff.ignoreSubmodules=dirty',
  'diff.submodule=short',
  'status.submoduleSummary=false',
  'submodule.recurse=false',
  'fetch.recurseSubmodules=false',
  'push.recurseSubmodules=no',
  'rebase.autoStash=false',
  'merge.autoStash=false',
];

/**
 * Commands that take `--ignore-submodules=dirty`. Given on the command line it
 * wins over a `.gitmodules` the agent can edit, whose `ignore = none` would
 * have them ask each submodule whether its files changed. A submodule whose
 * commit changed still shows.
 */
const IGNORES_DIRTY_SUBMODULES = new Set(['status', 'diff', 'diff-files', 'diff-index']);

/** After switching branches these list local changes unless quiet, asking each submodule. */
const QUIETED = new Set(['checkout', 'switch']);

/** Read-only stash subcommands; the rest look inside submodules. */
const SAFE_STASH = new Set(['list', 'show']);

/**
 * The value `option` gives the long option `name`, such as `--merge`: '' when
 * it gives none, null when it is another option. git also takes a long option
 * shortened to any prefix that no other option of the command shares, as in
 * `--mer`, so every prefix counts here.
 */
function longOption(option: string, name: string): string | null {
  const equals = option.indexOf('=');
  const given = equals === -1 ? option : option.slice(0, equals);
  if (given.length < 3 || !given.startsWith('--') || !name.startsWith(given)) return null;
  return equals === -1 ? '' : option.slice(equals + 1);
}

/**
 * Whether `option` gives the short option `letter`, alone or bundled as in
 * `-qm`. An option that takes a value takes the rest of a bundle, as `-b` does
 * in `-bmain`, so this can match a letter of a value, and refuse too much.
 */
function shortOption(option: string, letter: string): boolean {
  return /^-[^-]/.test(option) && option.slice(1).includes(letter);
}

/**
 * Why a command must not run in a marked folder, or null. These run git
 * inside a submodule however it is configured: `add`, `stash`, `merge` (which
 * stashes first), an autostash, `rm` and `mv` of a submodule, submodule
 * recursion. A merge in the work tree (cherry-pick, revert, `am`, which merges
 * with `--3way` or when a config sets `am.threeWay`, `checkout --merge` or
 * `--conflict`, merge-recursive) opens the repository at a submodule's path
 * when both sides changed the submodule. Or they act on state in the
 * worktree's git dir, which a sub-task's agent can write: a rebase reads its
 * todo list back from there to run it, and a resumed sequencer its state.
 * `sandboxed-git-ops.ts` has the replacements the app uses there.
 */
function refusal(subcommand: string, options: readonly string[]): string | null {
  const values = (name: string) =>
    options.map((o) => longOption(o, name)).filter((value) => value !== null);
  if (values('--recurse-submodules').some((value) => value !== 'no')) {
    return 'submodule recursion runs git inside them';
  }
  if (values('--submodule').some((value) => value !== 'short')) {
    return 'a submodule log or diff reads their repositories';
  }
  // Not shortened: `--auto` is a whole option of other commands.
  if (options.includes('--autostash')) return 'an autostash runs git inside submodules';
  const merges =
    'merges, and merging a change to a submodule opens the repository at its path, which the agent can make';
  switch (subcommand) {
    case 'add':
    case 'rm':
    case 'mv':
    case 'pull':
    case 'submodule':
      return `\`git ${subcommand}\` runs git inside submodules`;
    case 'stash':
      return SAFE_STASH.has(options[0] ?? '') ? null : '`git stash` runs git inside submodules';
    case 'merge':
      return '`git merge` stashes first, which runs git inside submodules';
    case 'rebase':
      return '`git rebase` runs the todo list it reads back from the git dir, which the agent can write';
    case 'cherry-pick':
    case 'revert':
    case 'merge-recursive':
    case 'merge-recursive-ours':
    case 'merge-recursive-theirs':
    case 'merge-subtree':
      return `\`git ${subcommand}\` ${merges}`;
    case 'am':
      return "`git am` merges with `--3way` or `am.threeWay`, which opens the repository at a submodule's path, and keeps its state in the git dir, which the agent can write";
    case 'checkout':
    case 'switch':
      return options.some(
        (o) =>
          shortOption(o, 'm') ||
          longOption(o, '--merge') !== null ||
          longOption(o, '--conflict') !== null,
      )
        ? `\`git ${subcommand} --merge\` ${merges}`
        : null;
    default:
      return null;
  }
}

export class SandboxedGitError extends Error {
  constructor(folder: string, reason: string) {
    super(
      `Refusing to run git in ${folder}: ${reason}. A Docker agent could write ` +
        'this folder, so git could run a program it planted.',
    );
    this.name = 'SandboxedGitError';
  }
}

export function sameOrInside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/**
 * The path as the file system names it: without links, in the letter case it has there, and
 * without Windows short names (`RUNNER~1`). What is not there is kept as given, below the
 * real path of the folder it would be in: git still lists a deleted worktree that way.
 */
export function realOrResolved(p: string): string {
  const resolved = path.resolve(p);
  try {
    return fs.realpathSync.native(resolved);
  } catch {
    const parent = path.dirname(resolved);
    return parent === resolved
      ? resolved
      : path.join(realOrResolved(parent), path.basename(resolved));
  }
}

/** Whether `p`, inside `base`, lies where the container could only read. */
function inReadOnlyPart(p: string, base: string, mark: Mark): boolean {
  return mark.checkout && CHECKOUT_READ_ONLY.has(path.relative(base, p).split(path.sep)[0]);
}

interface Place {
  folder: string;
  mark: Mark;
  /** The form of the folder's path that holds the directory. */
  base: string;
  /** The directory, relative to `base`. */
  rel: string;
}

/** The marked folder whose writable part holds `p`, as `p` is spelled. */
function holder(p: string): Place | null {
  for (const [folder, mark] of marked) {
    for (const base of [folder, mark.real]) {
      if (sameOrInside(p, base) && !inReadOnlyPart(p, base, mark))
        return { folder, mark, base, rel: path.relative(base, p) };
    }
  }
  return null;
}

/** The marked folder holding `dir`, however its path is spelled. */
function locate(dir: string): Place | null {
  const resolved = path.resolve(dir);
  const real = realOrResolved(dir);
  return holder(resolved) ?? (real === resolved ? null : holder(real));
}

/** The marked worktree or checkout `dir` lies in, if any. */
export function sandboxedWorktreeOf(dir: string): string | null {
  if (marked.size === 0) return null;
  return locate(dir)?.folder ?? null;
}

/** `text` up to its first NUL, where git, reading it as a C string, stops. */
function cString(text: string): string {
  const nul = text.indexOf('\0');
  return nul === -1 ? text : text.slice(0, nul);
}

/** `text` without the line ends after its last line, all git drops from these files. */
function withoutLineEnds(text: string): string {
  return text.replace(/[\r\n]+$/, '');
}

/**
 * The git dir a `.git` file names, read as git reads it: the file must start
 * with `gitdir: `, and the path is the rest of it but for line ends after it,
 * relative to the file's folder. Null when git would find no path there.
 */
export function gitFileTarget(file: string): string | null {
  const content = fs.readFileSync(file, 'utf8');
  if (!cString(content).startsWith('gitdir: ')) return null;
  const named = withoutLineEnds(content);
  if (named.length < 'gitdir: x'.length) return null;
  return path.resolve(path.dirname(file), cString(named.slice('gitdir: '.length)));
}

/**
 * The common dir a git dir's `commondir` names, read as git reads it, or
 * null when it has none.
 */
export function commonDirNamed(gitDir: string): string | null {
  const file = path.join(gitDir, 'commondir');
  if (!fs.existsSync(file)) return null;
  return path.resolve(gitDir, cString(withoutLineEnds(fs.readFileSync(file, 'utf8'))));
}

/**
 * The section headers a line starts with. A key may follow its section's
 * header on the same line, and so may other headers: git reads a lone CR as a
 * space, and a quoted subsection name may hold a `]`.
 */
const SECTION_HEADERS = /^(?:\s*\[(?:"(?:[^"\\]|\\.)*"|[^\]"])*\])+/;

/**
 * Whether git in a linked worktree of the repository at `commonDir` reads the
 * worktree's `config.worktree`: when its config turns on
 * `extensions.worktreeConfig`. Anything but a plain "off" counts as on, in
 * any section; git reads it from this file alone, without its includes.
 */
export function readsConfigWorktree(commonDir: string): boolean {
  let config: string;
  try {
    config = fs.readFileSync(path.join(commonDir, 'config'), 'utf8');
  } catch {
    return true;
  }
  return config
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\r/g, ' ').replace(SECTION_HEADERS, ''))
    .some(
      (line) =>
        /^\s*worktreeconfig\b/i.test(line) &&
        !/^\s*worktreeconfig\s*=\s*(false|no|off|0)\s*([;#].*)?$/i.test(line),
    );
}

function configWorktreeDigest(gitDir: string, commonDir: string): string | null {
  // Only a linked worktree's git dir is ever mounted for a container to write.
  if (gitDir === commonDir) return null;
  try {
    const content = fs.readFileSync(path.join(gitDir, 'config.worktree'));
    // The container mounts make it empty when missing; empty is the same as none.
    if (content.length === 0) return null;
    return crypto.createHash('sha256').update(content).digest('hex');
  } catch {
    return null;
  }
}

/** The git dirs and work tree git would use in `folder`, found as git finds them. */
function gitDirsOf(folder: string): GitDirs {
  let top = folder;
  while (!fs.existsSync(path.join(top, '.git'))) {
    const up = path.dirname(top);
    if (up === top) throw new SandboxedGitError(folder, 'it is not in a git checkout');
    top = up;
  }
  const entry = path.join(top, '.git');
  const stat = fs.lstatSync(entry);
  let gitDir: string;
  if (stat.isDirectory()) {
    gitDir = realOrResolved(entry);
  } else if (stat.isFile()) {
    const target = gitFileTarget(entry);
    if (!target) throw new SandboxedGitError(folder, `${entry} names no git dir`);
    gitDir = realOrResolved(target);
  } else {
    throw new SandboxedGitError(folder, `${entry} is neither a file nor a directory`);
  }
  // Without a commondir the git dir is its own common dir, as in a main
  // checkout or one made with --separate-git-dir.
  const named = commonDirNamed(gitDir);
  const commonDir = named === null ? gitDir : realOrResolved(named);
  return {
    workTree: realOrResolved(top),
    gitDir,
    commonDir,
    configWorktree: configWorktreeDigest(gitDir, commonDir),
  };
}

/**
 * The real path of the common git dir of the checkout holding `folder`, found
 * as git finds it without starting git. Throws when `folder` is in no checkout.
 */
export function commonGitDirOf(folder: string): string {
  return gitDirsOf(folder).commonDir;
}

/** Throw unless neither git dir lies where a container could write it. */
function assertGitDirsOutside(folder: string, dirs: GitDirs): void {
  for (const dir of [dirs.gitDir, dirs.commonDir]) {
    if (holder(dir)) {
      throw new SandboxedGitError(folder, `its git dir ${dir} is in a folder a Docker agent wrote`);
    }
  }
}

/** What git reads for a folder being marked, or null if that fails the checks. */
function trustedGitDirs(folder: string): GitDirs | null {
  try {
    const dirs = gitDirsOf(folder);
    assertGitDirsOutside(folder, dirs);
    return dirs;
  } catch (err) {
    logWarn('git', 'host git will not run in a sandboxed folder whose git dir fails the checks', {
      folder,
      err: errMessage(err),
    });
    return null;
  }
}

function addMark(folder: string, checkout: boolean, git?: GitDirs | null): boolean {
  const resolved = path.resolve(folder);
  const real = realOrResolved(resolved);
  const existing = marked.get(resolved);
  if (existing) {
    // The first record stands: since then the agent may have changed what git reads.
    if (existing.real === real) return false;
    existing.real = real;
    return true;
  }
  const mark: Mark = { real, checkout, git: null };
  // Marked first, so a git dir inside the folder itself fails the checks.
  marked.set(resolved, mark);
  mark.git = git === undefined ? trustedGitDirs(resolved) : git;
  return true;
}

/** Mark a worktree before a Docker agent starts in it. */
export function markSandboxedWorktree(worktreePath: string): void {
  if (addMark(worktreePath, false)) writeJournal();
}

/** Mark the checkout a direct task works in before a Docker agent starts in it. */
export function markSandboxedCheckout(checkoutPath: string): void {
  if (addMark(checkoutPath, true)) writeJournal();
}

/**
 * Drop a removed worktree's mark, or that of a closed direct task's checkout,
 * so a later task there is not held to it.
 */
export function forgetSandboxedWorktree(folder: string): void {
  if (marked.delete(path.resolve(folder))) writeJournal();
}

interface JournalEntry {
  path: string;
  checkout: boolean;
  git: GitDirs | null;
}

function journalEntry(value: unknown): JournalEntry | null {
  if (typeof value !== 'object' || value === null) return null;
  const { path: p, checkout, git } = value as Record<string, unknown>;
  if (typeof p !== 'string' || typeof checkout !== 'boolean') return null;
  if (git === null) return { path: p, checkout, git: null };
  if (typeof git !== 'object') return null;
  const { workTree, gitDir, commonDir, configWorktree } = git as Record<string, unknown>;
  if (typeof workTree !== 'string' || typeof gitDir !== 'string') return null;
  if (typeof commonDir !== 'string') return null;
  if (configWorktree !== null && typeof configWorktree !== 'string') return null;
  return { path: p, checkout, git: { workTree, gitDir, commonDir, configWorktree } };
}

function readJournal(file: string): JournalEntry[] {
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      logWarn('git', 'could not read the sandboxed worktree journal', { err: errMessage(err) });
    }
    return [];
  }
  try {
    const parsed = JSON.parse(raw) as { folders?: unknown } | null;
    const list = parsed?.folders;
    if (!Array.isArray(list)) return [];
    return list.map(journalEntry).filter((entry): entry is JournalEntry => entry !== null);
  } catch (err) {
    logWarn('git', 'unparseable sandboxed worktree journal', { err: errMessage(err) });
    return [];
  }
}

function journalEntries(): JournalEntry[] {
  return [...marked].map(([p, mark]) => ({ path: p, checkout: mark.checkout, git: mark.git }));
}

function writeJournal(): void {
  if (!journalPath) return;
  try {
    const data = { version: JOURNAL_VERSION, folders: journalEntries() };
    atomicWriteFileSync(journalPath, `${JSON.stringify(data, null, 2)}\n`);
  } catch (err) {
    logWarn('git', 'could not write the sandboxed worktree journal', { err: errMessage(err) });
  }
}

/** Folders of saved tasks that run in Docker: worktrees, their own or their coordinator's, and direct tasks' checkouts. */
function dockerFoldersIn(stateJson: string | null): { worktrees: string[]; checkouts: string[] } {
  const found = { worktrees: [] as string[], checkouts: [] as string[] };
  if (!stateJson) return found;
  let tasks: unknown;
  try {
    tasks = (JSON.parse(stateJson) as { tasks?: unknown } | null)?.tasks;
  } catch {
    return found;
  }
  if (typeof tasks !== 'object' || tasks === null) return found;
  const byId = tasks as Record<string, unknown>;
  const field = (task: unknown, key: string): unknown =>
    typeof task === 'object' && task !== null ? (task as Record<string, unknown>)[key] : undefined;
  for (const task of Object.values(byId)) {
    const folder = field(task, 'worktreePath');
    if (typeof folder !== 'string') continue;
    const coordinator = field(task, 'coordinatedBy');
    const coordinatorTask = typeof coordinator === 'string' ? byId[coordinator] : undefined;
    const docker =
      field(task, 'dockerMode') === true || field(coordinatorTask, 'dockerMode') === true;
    if (!docker) continue;
    if (field(task, 'gitIsolation') === 'worktree') found.worktrees.push(folder);
    else if (field(task, 'gitIsolation') === 'direct') found.checkouts.push(folder);
  }
  return found;
}

/**
 * Open the journal at startup, add the folders of saved Docker tasks and drop
 * folders that no longer exist, and checkouts whose direct task is gone. Must
 * run before the app runs git.
 */
export function loadSandboxedWorktrees(file: string, savedStateJson: string | null): void {
  journalPath = file;
  neutral = null;
  marked.clear();
  const listed = readJournal(file);
  const saved = dockerFoldersIn(savedStateJson);
  const savedCheckouts = new Set(saved.checkouts.map((p) => path.resolve(p)));
  for (const entry of listed) {
    if (!fs.existsSync(entry.path)) continue;
    if (entry.checkout && !savedCheckouts.has(path.resolve(entry.path))) continue;
    addMark(entry.path, entry.checkout, entry.git);
  }
  for (const p of saved.worktrees) if (fs.existsSync(p)) addMark(p, false);
  for (const p of saved.checkouts) if (fs.existsSync(p)) addMark(p, true);
  if (JSON.stringify(journalEntries()) !== JSON.stringify(listed)) writeJournal();
}

/** The directory git runs in: `cwd`, then any leading `-C` options. */
function gitWorkingDir(args: readonly string[], cwd: string): { dir: string; subcommand: number } {
  let dir = path.resolve(cwd);
  let i = 0;
  while (i < args.length && args[i].startsWith('-')) {
    if (args[i] === '-C' && i + 1 < args.length) {
      dir = path.resolve(dir, args[i + 1]);
      i += 2;
    } else if (args[i] === '-c' && i + 1 < args.length) {
      i += 2;
    } else {
      i += 1;
    }
  }
  return { dir, subcommand: i };
}

/**
 * The git dirs and work tree to run git with, those the folder had when it
 * was marked. Throws unless they lie outside every folder a container wrote
 * and the folder still leads to them: no repository may sit between the
 * folder and the directory git runs in, and its `.git` and the git dir's
 * `commondir` must lead where they did. Git, given these dirs, reads neither,
 * so a change the check misses cannot redirect it.
 */
function trustedGitDirsFor(place: Place): GitDirs {
  const { folder, mark, base, rel } = place;
  let nested = base;
  for (const part of rel ? rel.split(path.sep) : []) {
    nested = path.join(nested, part);
    if (fs.existsSync(path.join(nested, '.git'))) {
      throw new SandboxedGitError(folder, `${nested} is a repository inside it`);
    }
  }
  if (!mark.git) {
    throw new SandboxedGitError(folder, 'its git dir failed the checks when it was marked');
  }
  const now = gitDirsOf(folder);
  const was = mark.git;
  if (
    now.workTree !== was.workTree ||
    now.gitDir !== was.gitDir ||
    now.commonDir !== was.commonDir
  ) {
    throw new SandboxedGitError(folder, 'its .git no longer leads to the git dir it had');
  }
  if (now.configWorktree !== was.configWorktree && readsConfigWorktree(was.commonDir)) {
    throw new SandboxedGitError(folder, "its git dir's config.worktree changed");
  }
  assertGitDirsOutside(folder, was);
  return was;
}

/** How to run a git command. */
export interface SandboxedGitRun {
  args: string[];
  /** In a marked folder, the environment that gives git its git dirs and work tree. */
  env: { GIT_DIR: string; GIT_COMMON_DIR: string; GIT_WORK_TREE: string } | null;
}

/**
 * How to run git with `args` in `cwd`: as given, or, in a marked folder, with
 * the settings and options that keep git from running anything the agent
 * planted, and with the git dirs and work tree the folder had when it was
 * marked. Throws a `SandboxedGitError` when the folder no longer leads to
 * those, or for a command that runs git inside submodules anyway.
 */
export function sandboxedGitRun(args: string[], cwd: string | undefined): SandboxedGitRun {
  if (marked.size === 0) return { args, env: null };
  const { dir, subcommand } = gitWorkingDir(args, cwd ?? process.cwd());
  const place = locate(dir);
  if (!place) return { args, env: null };
  const git = trustedGitDirsFor(place);
  const name = args[subcommand] ?? '';
  const after = args.slice(subcommand + 1);
  // Options end at `--`; past it a pathspec may look like one.
  const end = after.indexOf('--');
  let options = end === -1 ? after : after.slice(0, end);
  const operands = end === -1 ? [] : after.slice(end);
  const reason = refusal(name, options);
  if (reason) throw new SandboxedGitError(place.folder, reason);
  if (IGNORES_DIRTY_SUBMODULES.has(name)) {
    options = [
      '--ignore-submodules=dirty',
      // git status also takes it shortened, as in `--ignore-sub=none`.
      ...options.filter((o) => longOption(o, '--ignore-submodules') === null),
    ];
  } else if (QUIETED.has(name) && !options.some((o) => o === '-q' || o === '--quiet')) {
    options = ['-q', ...options];
  }
  // Last before the command, so they win over any the caller set.
  const settings = SANDBOXED_GIT_CONFIG.flatMap((setting) => ['-c', setting]);
  // merge-tree reads no work tree, index or HEAD, but to merge a change both
  // sides made to a submodule it opens the submodule's repository: at its path
  // in the work tree or, when that holds none, under `modules/` in the git dir.
  // The agent can make either one, since a linked worktree's git dir, which a
  // sub-task's agent writes, has a `modules/` of its own. One that says it is a
  // partial clone fetches the commits it lacks by running the command its
  // config names. Given an empty folder and the common dir, git finds only the
  // main checkout's submodule repositories, which no container writes, and
  // otherwise reports the submodule as a conflict.
  const inMemory = name === 'merge-tree';
  return {
    args: [...args.slice(0, subcommand), ...settings, name, ...options, ...operands],
    env: {
      GIT_DIR: inMemory ? git.commonDir : git.gitDir,
      GIT_COMMON_DIR: git.commonDir,
      GIT_WORK_TREE: inMemory ? neutralFolder() : git.workTree,
    },
  };
}

/** The arguments `sandboxedGitRun` gives git. */
export function sandboxedGitArgs(args: string[], cwd: string | undefined): string[] {
  return sandboxedGitRun(args, cwd).args;
}

/**
 * The environment for a host tool that runs git itself in `cwd`, such as gh,
 * or null outside marked folders. In one, the tool's git gets the git dirs and
 * work tree the folder had when it was marked. It also gets the settings
 * `SANDBOXED_GIT_CONFIG` holds, as environment config after any `env` sets;
 * git passes those on to the git it runs in a submodule, the git dirs it does
 * not. That leaves a plain `git status` asking a submodule about its files
 * when `.gitmodules` says to, which only a command-line option prevents: run a
 * tool that may do that in `neutralFolder()` instead. Throws as
 * `sandboxedGitRun` does. The git dirs follow every git the tool runs, so it
 * must not run git in another repository.
 */
export function sandboxedToolEnv(
  cwd: string,
  env: NodeJS.ProcessEnv,
): Record<string, string> | null {
  if (marked.size === 0) return null;
  const place = locate(cwd);
  if (!place) return null;
  const git = trustedGitDirsFor(place);
  const given = env.GIT_CONFIG_COUNT ?? '';
  const first = /^\d+$/.test(given) ? Number(given) : 0;
  const config: Record<string, string> = {};
  SANDBOXED_GIT_CONFIG.forEach((setting, i) => {
    const eq = setting.indexOf('=');
    config[`GIT_CONFIG_KEY_${first + i}`] = setting.slice(0, eq);
    config[`GIT_CONFIG_VALUE_${first + i}`] = setting.slice(eq + 1);
  });
  return {
    GIT_DIR: git.gitDir,
    GIT_COMMON_DIR: git.commonDir,
    GIT_WORK_TREE: git.workTree,
    ...config,
    GIT_CONFIG_COUNT: String(first + SANDBOXED_GIT_CONFIG.length),
  };
}

/**
 * An empty folder of the app's own, for a host tool to run in instead of a
 * marked folder it does not need to read: there it finds no repository, and
 * none of the settings, hooks or instructions the agent may have written. It
 * sits beside the journal in the app's data folder, where no other user can
 * plant any either. Run the tool with `neutralFolderEnv()` too.
 */
export function neutralFolder(): string {
  if (neutral && fs.existsSync(neutral)) return neutral;
  neutral = journalPath
    ? path.join(path.dirname(journalPath), 'helper-cwd')
    : fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-code-helper-'));
  fs.mkdirSync(neutral, { recursive: true, mode: 0o700 });
  return neutral;
}

/**
 * Keeps git from looking for a repository above `neutralFolder()`. A home
 * folder kept in git would otherwise be the repository git finds there, and
 * a `git status` would scan all of it.
 */
export function neutralFolderEnv(): Record<string, string> {
  return { GIT_CEILING_DIRECTORIES: path.dirname(neutralFolder()) };
}
