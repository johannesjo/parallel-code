// Integrating a task branch: merge status checks, the merge itself (with the
// project's Kanban board and other local changes set aside around it), pushing,
// and rebasing or merging the base branch into the task.

import { MERGE_CANCELLED, UPDATE_CANCELLED } from '../shared/git-cancelled.js';
import { unquoteGitPath } from '../shared/git-quoted-path.js';
import fs from 'fs';
import path from 'path';
import type { Notify } from './notify.js';
import { filesWithOnlyPreamble, withoutPreamble } from '../mcp/preamble.js';
import { debug as logDebug, errMessage } from '../log.js';
import { keepsCommitTimes, taskCommitTimeEnv } from './commit-times.js';
import {
  exec,
  failedOutput,
  gitErrorText,
  type GitStep,
  GitStoppedError,
  inOperation,
  MAX_BUFFER,
  runGit,
  spawnGit,
} from './git-exec.js';
import { hasChangesOf, haveSameFiles, mergeTrees, resolveCommit } from './git-merge-tree.js';
import { gitOperation } from './git-operations.js';
import {
  cutOff,
  filesIn,
  fullRef,
  gitNames,
  leftAutostash,
  lostByStash,
  namedAutostash,
  notStashable,
  operationInProgress,
  PLAIN_CONFLICTS,
  unstashLeft,
} from './git-undo.js';
import { endSkip, findHiddenEdits, skipFiles } from './hidden-edits.js';
import { ignoredInTheWay, requireNoneIgnored } from './ignored-files.js';
import { fileList, isAboutIgnoredFiles } from '../shared/file-list.js';
import { boardIsFile, isUnstagedKanbanLine } from './merge-board.js';
import {
  beginMerge,
  beginUpdate,
  checkoutArgsForHead,
  clearTheWay,
  describeHead,
  moveCheckout,
  putBack,
  returnFromBase,
  setAside,
  switchToBase,
} from './merge-checkout.js';
import { type GitProgress, settleMerge, type UnfinishedMerge } from './merge-journal.js';
import {
  isUndone,
  keepAlike,
  noteProgress,
  notUndone,
  settleProgress,
  takeOutBase,
} from './merge-undo.js';
import {
  isAncestor,
  MergeConflictsError,
  mergeWithoutStash,
  rebaseWithoutTodo,
} from './sandboxed-git-ops.js';
import { sandboxedWorktreeOf } from './sandboxed-worktrees.js';
import { originBranchState } from './git-origin-branch.js';
import { repoHasOrigin } from './git-remotes.js';
import {
  detectMainBranch,
  detectOneWayDiffRange,
  getCurrentBranchName,
  invalidateDiffBaseCache,
} from './git-diff-base.js';
import { getBranchWorktreePath } from './git-worktree.js';
import { type MayGo, unmergedWork } from './unmerged-work.js';
import { utf8Text } from './utf8-text.js';
import {
  baseUpstreamDivergence,
  conflictSourcesNote,
  taskStartAhead,
  upstreamOf,
} from './git-base-upstream.js';
import type {
  IgnoredOverlap,
  MergeResult,
  MergeStatus,
  MergeTargetChanges,
  RemoteBranchState,
  RemoteDivergence,
} from './shared-types.js';

const STDERR_CAP = 4096; // cap for stderr buffers in spawned git processes

async function computeBranchDiffStats(
  projectRoot: string,
  mainBranch: string,
  branchName: string,
): Promise<{ linesAdded: number; linesRemoved: number }> {
  const diffRange = await detectOneWayDiffRange(projectRoot, branchName, mainBranch);
  const { stdout } = await exec('git', ['diff', '--numstat', diffRange], {
    cwd: projectRoot,
    maxBuffer: MAX_BUFFER,
  });
  let linesAdded = 0;
  let linesRemoved = 0;
  for (const line of stdout.split('\n')) {
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    linesAdded += parseInt(parts[0], 10) || 0;
    linesRemoved += parseInt(parts[1], 10) || 0;
  }
  return { linesAdded, linesRemoved };
}

/**
 * Uncommitted changes that block a merge: all of them except unstaged board
 * edits, which block too when the board is not a regular file.
 */
export function blockingStatusLines(porcelain: string, boardIsFile = true): string[] {
  return porcelain
    .split('\n')
    .filter((line) => line.trim() && !(boardIsFile && isUnstagedKanbanLine(line)));
}

/**
 * Paths named by `git status --porcelain` lines; a rename names both sides.
 * shortcut: a path containing ` -> ` splits wrongly — parse `-z` output if that matters.
 */
function statusPaths(lines: string[]): string[] {
  return lines.flatMap((line) => line.slice(3).split(' -> ').map(unquoteGitPath));
}

/**
 * Uncommitted changes in `cwd` (except unstaged board edits), and those of
 * them `to` changed since it diverged from `from`. Bringing `to` in would
 * change those files under the user's edits, so a stash could not be put
 * back cleanly.
 */
async function uncommittedOverlap(
  cwd: string,
  from: string,
  to: string,
): Promise<{ files: string[]; overlap: string[]; porcelain: string }> {
  // Every untracked file, not just its directory, so paths compare one to one.
  const { stdout: porcelain } = await exec(
    'git',
    ['--no-optional-locks', 'status', '--porcelain', '-uall'],
    { cwd, maxBuffer: Infinity },
  );
  const board = porcelain.split('\n').some(isUnstagedKanbanLine);
  const files = statusPaths(blockingStatusLines(porcelain, !board || (await boardIsFile(cwd))));
  if (!files.length) return { files, overlap: [], porcelain };
  const changed = new Set(await filesIn(cwd, [`${from}...${to}`]));
  return { files, overlap: files.filter((file) => changed.has(file)), porcelain };
}

/** The ignored files in a task's worktree that git would overwrite as it brings the base in. */
async function ignoredByUpdate(
  worktreePath: string,
  operation: 'rebase' | 'merge',
  mainBranch: string,
  step: GitStep = {},
): Promise<string[]> {
  const move = { operation, from: 'HEAD', to: mainBranch, ...step };
  const files = await ignoredInTheWay(worktreePath, move);
  // Out of the way for the update; see `bringInBase`.
  const rules = files.length > 0 ? await filesWithOnlyPreamble(worktreePath) : new Set();
  return files.filter((file) => !rules.has(file));
}

/** Those for either way to bring it in. A rebase comes to all that a merge does, and more. */
async function ignoredByUpdates(
  worktreePath: string,
  mainBranch: string,
): Promise<IgnoredOverlap | undefined> {
  const rebase = await ignoredByUpdate(worktreePath, 'rebase', mainBranch);
  if (rebase.length === 0) return undefined;
  return { rebase, merge: await ignoredByUpdate(worktreePath, 'merge', mainBranch) };
}

/**
 * What to do first where git cannot set the changes in a checkout aside and put them back as they
 * are, or would delete some of them.
 */
async function whyNotStashable(cwd: string): Promise<string | undefined> {
  const { names, inPlace } = await notStashable(cwd);
  if (names.length > 0)
    return (
      `Stage or unstage ${fileList(names)} in ${cwd} first: the index has no more than ` +
      `${names.length === 1 ? 'its name' : 'their names'} (git add --intent-to-add), and Git ` +
      'cannot set your changes aside like that.'
    );
  if (inPlace.length > 0)
    return (
      `Stage or move ${fileList(inPlace)} in ${cwd} first: something else is staged in ` +
      `${inPlace.length === 1 ? 'its' : 'their'} place, and Git cannot set your changes aside ` +
      'and put them back like that.'
    );
  const lost = await lostByStash(cwd);
  if (lost.length === 0) return undefined;
  const [their, them] = lost.length === 1 ? ['its', 'it'] : ['their', 'them'];
  return (
    `Commit or move ${fileList(lost)} in ${cwd} first: the last commit has something else in ` +
    `${their} place, and Git would delete ${them} when it sets your changes aside.`
  );
}

async function requireStashable(cwd: string): Promise<void> {
  const reason = await whyNotStashable(cwd);
  if (reason) throw new Error(reason);
}

/**
 * What tells the user a landed merge left its task's worktree or branch in
 * place: the merge stands, so this is a warning, not an error.
 */
export function worktreeCleanupWarning(worktreePath: string, branch: string, e: unknown): string {
  return `The task's worktree ${worktreePath} and branch ${branch} could not be removed: ${gitErrorText(e)}`;
}

/** Files left unmerged by a stopped merge or rebase; read before aborting it. */
function conflictedFiles(cwd: string): Promise<string[]> {
  return gitNames(cwd, ['diff', '--name-only', '-z', '--diff-filter=U']).catch(() => []);
}

/** Git would refuse to begin another one, and undoing that would abort theirs. */
async function requireNoOperation(cwd: string): Promise<void> {
  if (await operationInProgress(cwd))
    throw new Error(
      `A merge, rebase, cherry-pick or revert is in progress in ${cwd}. Finish or abort it first.`,
    );
}

/** Whether a checkout has unresolved conflicts, which git refuses to stash. */
async function hasUnresolvedConflicts(cwd: string): Promise<boolean> {
  return (await gitNames(cwd, ['ls-files', '-z', '--unmerged'])).length > 0;
}

async function requireNoConflicts(cwd: string): Promise<void> {
  if (await hasUnresolvedConflicts(cwd))
    throw new Error(`${cwd} has unresolved conflicts. Resolve them first.`);
}

/** A git read in a checkout: its trimmed output, or undefined when it fails. */
function gitReader(cwd: string) {
  return (args: string[]) =>
    exec('git', args, { cwd }).then(
      ({ stdout }) => stdout.trim(),
      () => undefined,
    );
}

/**
 * Where origin's copy of the checked-out branch stands. Reads the local
 * remote-tracking ref without fetching, so it costs no network; pushes from
 * the app update that ref.
 */
async function remoteBranchState(
  worktreePath: string,
): Promise<
  { state: RemoteBranchState; divergence?: RemoteDivergence; seenAt?: number } | undefined
> {
  // Without an origin there is no copy to compare or date.
  if (!(await repoHasOrigin(worktreePath))) return undefined;
  // One spawn for the head, its branch and the FETCH_HEADs remoteSeenAt reads.
  // An unborn head fails the read; a detached one names no branch.
  const out = await gitReader(worktreePath)([
    'rev-parse',
    'HEAD',
    '--symbolic-full-name',
    'HEAD',
    '--git-path',
    'FETCH_HEAD',
    '--git-common-dir',
  ]);
  const [head, ref, ownFetch, commonDir] = out?.split('\n') ?? [];
  const branch = ref?.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : undefined;
  if (!branch || !head) return undefined;
  const fetchHeads = [ownFetch, commonDir && path.join(commonDir, 'FETCH_HEAD')];
  const [origin, seenAt] = await Promise.all([
    originBranchState(worktreePath, branch, head),
    remoteSeenAt(worktreePath, branch, fetchHeads),
  ]);
  if (!origin) return undefined;
  return { ...origin, ...(seenAt !== undefined && { seenAt }) };
}

/**
 * When the local copy of origin's branch was last brought up to date, in ms:
 * the newer of its reflog (a push or a fetch that moved it) and a FETCH_HEAD
 * that lists the branch (a fetch that brought it, even unchanged). Undefined
 * when neither exists.
 */
// shortcut: reads this worktree's and the main checkout's FETCH_HEAD only, and does not
// tell remotes apart by URL, so a no-op fetch from another worktree is missed and one
// from another remote with the same branch counts — read every worktree's if that matters.
async function remoteSeenAt(
  worktreePath: string,
  branch: string,
  fetchHeads: (string | undefined)[],
): Promise<number | undefined> {
  const ref = `refs/remotes/origin/${branch}`;
  const [entry, ...fetched] = await Promise.all([
    gitReader(worktreePath)(['log', '-g', '-1', '--date=unix', '--format=%gd', ref]),
    ...fetchHeads.map((file) => (file ? fetchedAt(path.resolve(worktreePath, file), branch) : 0)),
  ]);
  const logged = Number(/@\{(\d+)\}$/.exec(entry ?? '')?.[1]) * 1_000;
  const newest = Math.max(logged || 0, ...fetched);
  return newest > 0 ? Math.floor(newest) : undefined;
}

/**
 * When a FETCH_HEAD was written, if its fetch brought the branch, else 0: a
 * fetch of another branch, or one that failed, says nothing about this one.
 */
async function fetchedAt(file: string, branch: string): Promise<number> {
  try {
    const [stat, text] = await Promise.all([
      fs.promises.stat(file),
      fs.promises.readFile(file, 'utf8'),
    ]);
    return text.includes(`\tbranch '${branch}' of `) ? stat.mtimeMs : 0;
  } catch (error) {
    // No fetch has run in this checkout yet.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    logDebug('git', `Could not read ${file}: ${String(error)}`);
    return 0;
  }
}

/**
 * `projectRoot`, when given, adds the uncommitted changes of the checkout a
 * merge of this task would run in.
 */
export async function checkMergeStatus(
  worktreePath: string,
  baseBranch?: string,
  projectRoot?: string,
): Promise<MergeStatus> {
  const remote = remoteBranchState(worktreePath);
  const mainBranch = baseBranch ?? (await detectMainBranch(worktreePath));
  const [status, target, divergence] = await Promise.all([
    checkBaseStatus(worktreePath, mainBranch),
    projectRoot ? mergeTargetChanges(projectRoot, worktreePath, mainBranch) : undefined,
    baseUpstreamDivergence(worktreePath, mainBranch).catch((err: unknown) => {
      // The merge does not depend on it; a missing notice must not hide the rest.
      logDebug('git', `baseUpstreamDivergence failed for ${worktreePath}: ${err}`);
      return undefined;
    }),
  ]);
  const state = await remote;
  return {
    ...status,
    ...(state && { remote: state.state }),
    ...(state?.divergence && { remote_divergence: state.divergence }),
    ...(state?.seenAt !== undefined && { remote_seen_at: state.seenAt }),
    ...(target && { target_uncommitted: target }),
    ...(divergence && { base_upstream: divergence }),
  };
}

/** Mirrors where `mergeTask` merges: the base's own worktree, else the project root. */
async function mergeTargetChanges(
  projectRoot: string,
  worktreePath: string,
  mainBranch: string,
): Promise<MergeTargetChanges | undefined> {
  try {
    const mergeRoot = (await getBranchWorktreePath(projectRoot, mainBranch))?.path ?? projectRoot;
    const { stdout } = await exec('git', ['rev-parse', 'HEAD'], { cwd: worktreePath });
    const head = stdout.trim();
    const { files, overlap } = await uncommittedOverlap(mergeRoot, mainBranch, head);
    const changes = { path: mergeRoot, files, overlap };
    if (await operationInProgress(mergeRoot)) return { ...changes, blocked: 'operation' };
    const merge = { operation: 'merge' as const, from: mainBranch, to: head };
    const ignored = await ignoredInTheWay(mergeRoot, merge);
    const target = { ...changes, ...(ignored.length && { ignored }) };
    if (!files.length) return ignored.length ? target : undefined;
    if (await hasUnresolvedConflicts(mergeRoot)) return { ...target, blocked: 'conflicts' };
    return sandboxedWorktreeOf(mergeRoot) ? { ...target, blocked: 'docker' } : target;
  } catch (err) {
    // The merge checks again; a missing notice must not hide the rest of the status.
    logDebug('git', `mergeTargetChanges failed for ${projectRoot}: ${err}`);
    return undefined;
  }
}

/**
 * Every commit of the branch has a patch-equivalent on the base, e.g. after a
 * cherry-pick. Merging it then could only conflict where the base changed
 * those lines since. A pick edited while resolving a conflict, or squashed,
 * has another patch-id and does not count.
 */
async function isAlreadyLanded(worktreePath: string, mainBranch: string): Promise<boolean> {
  const git = (args: string[]) => exec('git', args, { cwd: worktreePath });
  try {
    const [cherry, merges] = await Promise.all([
      // Marks each commit found on the base with `-`; skips merge commits.
      git(['cherry', mainBranch, 'HEAD']),
      git(['rev-list', '--count', '--merges', `${mainBranch}..HEAD`]),
    ]);
    // A merge commit can carry work of its own, such as a conflict resolution,
    // that no patch-id check sees; closing the task could then lose it.
    if (parseInt(merges.stdout.trim(), 10) !== 0) return false;
    const lines = cherry.stdout.split('\n').filter(Boolean);
    return lines.length > 0 && lines.every((line) => line.startsWith('-'));
  } catch (err) {
    // Not landed is today's status: the dialog stays as it was.
    logDebug('git', `isAlreadyLanded failed for ${worktreePath}: ${err}`);
    return false;
  }
}

async function checkBaseStatus(worktreePath: string, mainBranch: string): Promise<MergeStatus> {
  if (await isAlreadyLanded(worktreePath, mainBranch)) {
    return {
      main_ahead_count: 0,
      conflicting_files: [],
      base_branch: mainBranch,
      already_landed: true,
    };
  }

  // Count main commits not in HEAD, excluding patch-equivalents already
  // applied via rebase/cherry-pick. Mirrors the `--cherry-pick --right-only`
  // filter `refineDiffBaseWithCherryPick` uses on the diff side, so the
  // dialog doesn't demand a needless rebase when HEAD's history already
  // carries main's recent commits with different SHAs. Unlike the diff-side
  // helper we *don't* pass `--no-merges`: it's load-bearing there for `%H %P`
  // single-parent parsing, but here it would silently drop merge commits
  // that brought genuinely-new content into main (so-called "evil merges"),
  // turning a real "rebase first" warning into a quiet zero.
  let mainAheadCount = 0;
  try {
    const { stdout } = await exec(
      'git',
      ['rev-list', '--count', '--cherry-pick', '--right-only', `HEAD...${mainBranch}`],
      { cwd: worktreePath },
    );
    mainAheadCount = parseInt(stdout.trim(), 10) || 0;
  } catch (err) {
    // A base that cannot be counted against (deleted, never fetched) was not
    // checked for conflicts either; it must not read as mergeable.
    logDebug('git', `rev-list against ${mainBranch} failed in ${worktreePath}: ${err}`);
    return {
      main_ahead_count: 0,
      conflicting_files: [],
      conflicts_unknown: `could not compare with ${mainBranch}`,
      base_branch: mainBranch,
    };
  }

  if (mainAheadCount === 0) {
    return { main_ahead_count: 0, conflicting_files: [], base_branch: mainBranch };
  }

  const merged = await mergeTrees(worktreePath, 'HEAD', mainBranch);
  const conflictingFiles = merged.kind === 'conflicts' ? merged.files : [];
  if (merged.kind === 'unknown') {
    logDebug('git', `merge-tree check failed in ${worktreePath}: ${merged.reason}`);
  }

  const [uncommitted, ignored] = await Promise.all([
    uncommittedOverlap(worktreePath, 'HEAD', mainBranch)
      .then(async ({ overlap }) => {
        // Out of the way for the update; see `bringInBase`.
        const rules = await filesWithOnlyPreamble(worktreePath);
        return overlap.filter((file) => !rules.has(file));
      })
      .catch(() => []),
    ignoredByUpdates(worktreePath, mainBranch).catch((err: unknown) => {
      // The update looks for them again.
      logDebug('git', `ignoredByUpdates failed for ${worktreePath}: ${err}`);
      return undefined;
    }),
  ]);
  return {
    main_ahead_count: mainAheadCount,
    conflicting_files: conflictingFiles,
    ...(merged.kind === 'unknown' && { conflicts_unknown: merged.reason }),
    base_branch: mainBranch,
    overlapping_files: await overlappingFiles(worktreePath, mainBranch, conflictingFiles),
    ...(uncommitted.length && { uncommitted_overlap: uncommitted }),
    ...(ignored && { ignored_overlap: ignored }),
  };
}

/**
 * Paths both sides changed since they diverged, minus the conflicting ones.
 * The base side counts only commits `main_ahead_count` counts: one already
 * cherry-picked from this branch changes nothing this branch has not seen.
 */
async function overlappingFiles(
  worktreePath: string,
  mainBranch: string,
  conflictingFiles: string[],
): Promise<string[]> {
  const lines = async (args: string[]): Promise<string[]> => {
    const { stdout } = await exec('git', args, {
      cwd: worktreePath,
      maxBuffer: 8 * 1024 * 1024,
    });
    return stdout.split('\0').filter(Boolean);
  };
  try {
    // -z: unquoted names, which merge-tree's conflicting files are compared with.
    const [ours, theirs] = await Promise.all([
      lines(['diff', '--name-only', '-z', '--no-renames', `${mainBranch}...HEAD`, '--']),
      lines([
        'log',
        '--format=',
        '--name-only',
        '-z',
        '--no-renames',
        '--cherry-pick',
        '--right-only',
        `HEAD...${mainBranch}`,
        '--',
      ]),
    ]);
    const conflicting = new Set(conflictingFiles);
    const theirSet = new Set(theirs);
    return ours.filter((file) => theirSet.has(file) && !conflicting.has(file));
  } catch {
    return [];
  }
}

/**
 * Refuses a merge while the task's worktree is not on the task's branch. AI
 * agents sometimes check out a different branch (or detach HEAD), and merging
 * the original branch would silently discard their work.
 */
async function requireBranch(worktree: string, branchName: string): Promise<void> {
  if (!fs.existsSync(worktree)) return;
  const actualBranch = await getCurrentBranchName(worktree).catch(() => null);
  if (actualBranch === null) {
    throw new Error(
      `The worktree for '${branchName}' has a detached HEAD. ` +
        `Merging would use the stale branch ref and discard work. ` +
        `Please check out '${branchName}' in the worktree first.`,
    );
  }
  if (actualBranch !== branchName) {
    throw new Error(
      `Branch mismatch: the worktree is on '${actualBranch}' but the task expects '${branchName}'. ` +
        `Changes on '${actualBranch}' would be lost. Please check out '${branchName}' in the worktree first, or update the task branch.`,
    );
  }
}

/**
 * Refuses a merge the checkout `root` cannot take, and reads what is uncommitted
 * there: `files` that git sees, and `hidden` ones that it was told not to look
 * for. The project's Kanban board (KANBAN.md) is edited in place by the app as
 * tasks move, so its unstaged edits do not block a merge: they are set aside
 * around it. Other changes do, unless the caller allows setting them aside too
 * and the merge leaves the files they touch alone. So do ignored files that git
 * would overwrite.
 */
async function requireMergeable(
  root: string,
  mainBranch: string,
  branchName: string,
  allowDirtyTarget: boolean,
  { signal }: GitStep,
): Promise<{ files: string[]; porcelain: string; hidden: string[] }> {
  const local = await uncommittedOverlap(root, mainBranch, branchName);
  await requireNoOperation(root);
  await requireNoConflicts(root);
  if (local.files.length && !allowDirtyTarget)
    throw new Error(
      `${root} has uncommitted changes: ${fileList(local.files)}. ` +
        'Commit or stash them before merging.',
    );
  if (local.overlap.length)
    throw new Error(
      `Uncommitted changes in ${root} touch files this merge changes: ` +
        `${fileList(local.overlap)}. Commit or stash them first.`,
    );
  const merge = { operation: 'merge' as const, from: mainBranch, to: branchName, signal };
  await requireNoneIgnored(root, 'merge', merge);
  if (local.files.length && sandboxedWorktreeOf(root))
    throw new Error(
      `Commit or discard the changes in ${root} first: Parallel Code doesn't stash ` +
        "a Docker task's changes, as stashing could run code its agent planted.",
    );
  if (sandboxedWorktreeOf(root)) return { ...local, hidden: [] };
  if (local.files.length) await requireStashable(root);
  return { ...local, hidden: await findHiddenEdits(root, merge, local.files) };
}

/**
 * The commit of the task's branch that was approved or checked: no other is merged. A merge that
 * rebases it says here what it has become, for a second try.
 */
export interface ApprovedCommit {
  head: string;
}

interface Confirmable {
  /** Asked once the operations before this one are done: rejects if it is not wanted any more. */
  confirm?: () => Promise<void>;
}

export interface LandedMerge {
  /** The task's commit up to which it is in. */
  head: string;
  /** The branch that it is in now. */
  into: string;
}

/** What the one who asks for a merge wants beyond it. */
export interface MergeRequest extends Confirmable {
  /** Without it, whatever is on the task's branch may land. */
  approved?: ApprovedCommit;
  /** Told of the merge once it has landed, before another can begin. */
  onLanded?: (landed: LandedMerge) => Promise<void>;
}

export function mergeTask(
  projectRoot: string,
  branchName: string,
  squash: boolean,
  message: string | null,
  /** The task's worktree and branch are to go next: `kept` then says what that would lose
   *  beyond what `mayGo` allows. */
  cleanup: boolean,
  baseBranch?: string,
  worktreePath?: string,
  mergeWorktreePath?: string,
  /** Merge into a checkout with uncommitted changes by setting them aside. */
  allowDirtyTarget = false,
  mayGo: MayGo = {},
  { approved, confirm, onLanded }: MergeRequest = {},
): Promise<MergeResult> {
  // For imported/external worktrees, the caller passes the real path; for
  // managed ones we fall back to the conventional .worktrees/<branch> layout.
  const taskWorktree = worktreePath ?? path.join(projectRoot, '.worktrees', branchName);
  const cancellable = { folder: taskWorktree, message: MERGE_CANCELLED };
  return gitOperation(projectRoot, cancellable, async (signal, hold) => {
    // Asked here, as the merge may have waited for others for minutes.
    await confirm?.();
    const mainBranch = baseBranch ?? (await detectMainBranch(projectRoot));
    await requireBranch(taskWorktree, branchName);
    requireApproved(await resolveCommit(projectRoot, `refs/heads/${branchName}`), approved);
    const { linesAdded, linesRemoved } = await computeBranchDiffStats(
      projectRoot,
      mainBranch,
      branchName,
    );
    const env = await taskCommitTimeEnv(projectRoot, branchName, mainBranch);

    // When the target branch is already checked out in a worktree (e.g. a coordinator
    // worktree on a feature branch), we can't git checkout it in projectRoot — git
    // refuses to check out a branch that's live elsewhere. Merge in that worktree
    // instead; it's already on the right branch.
    const targetWorktree =
      mergeWorktreePath ?? (await getBranchWorktreePath(projectRoot, mainBranch))?.path;
    const root = targetWorktree ?? projectRoot;

    const checkouts = { root, worktree: taskWorktree };
    const { merge, notes } = await beginMerge(checkouts, branchName, mainBranch, hold);
    const landing: Landing = {
      ...{ merge, projectRoot, taskWorktree, env, step: { signal }, notes },
      takenOut: [],
      approved,
    };
    const mergedHead = await inOperation(merge.id, async () => {
      let landed: Landed;
      try {
        const { files, porcelain, hidden } = await requireMergeable(
          root,
          mainBranch,
          branchName,
          allowDirtyTarget,
          landing.step,
        );
        if (signal.aborted) throw new GitStoppedError('cancelled');
        const returnTo = targetWorktree ? undefined : await checkoutArgsForHead(root);
        await setAside(merge, { porcelain, changes: files.length > 0, hidden, returnTo, signal });
        if (!targetWorktree) await switchToBase(merge, signal);
        landed = await (squash ? landSquashed(landing, message) : landCommits(landing));
      } catch (e) {
        const stopped = signal.aborted || e instanceof GitStoppedError;
        const step = stopped ? { hooks: false } : { signal };
        notes.push(
          // What git could not undo is not someone's.
          ...(isUndone(notes) ? await clearTheWay(merge) : []),
          ...landing.takenOut,
          ...(await putBack(merge, { ...step, ended: cutOff(e) })),
        );
        // The reason alone would leave the user unaware of what is not back in place.
        if (signal.aborted) throw new Error([MERGE_CANCELLED, ...notes].join(' '));
        throw notes.length > 0 ? new Error(withNotes(errMessage(e), notes)) : e;
      }
      invalidateDiffBaseCache();
      await onLanded?.({ head: landed.mergedHead, into: mainBranch });
      const { stopped } = landed;
      notes.push(...lateNotes(stopped), ...(await clearTheWay(merge, true)));
      notes.push(...(await putBack(merge, stopped ? { hooks: false } : { signal })));
      return landed.mergedHead;
    });

    const task = { projectRoot, branchName, worktreePath: taskWorktree, mergedHead };
    const { takenOut } = landing;
    const kept = cleanup ? [...takenOut, ...(await unmergedWork({ ...task, ...mayGo }))] : [];
    if (!cleanup) notes.unshift(...takenOut);
    // Asked last: the task may go once this has answered.
    if (signal.aborted)
      (cleanup ? kept : notes).unshift('The merge had landed when you cancelled.');
    return {
      main_branch: mainBranch,
      lines_added: linesAdded,
      lines_removed: linesRemoved,
      merged_head: mergedHead,
      ...(kept.length > 0 && { kept }),
      ...(notes.length > 0 && { warning: notes.join(' ') }),
    };
  });
}

/** What both ways to land a task work with. The checkout is on the base branch. */
interface Landing {
  merge: UnfinishedMerge;
  projectRoot: string;
  taskWorktree: string;
  /** For the commit the merge makes, such as the dates to give it. */
  env: NodeJS.ProcessEnv | undefined;
  step: GitStep;
  /** What the user has to know beyond the outcome; both ways add to it. */
  notes: string[];
  /** Work of the task's that is no longer in its worktree but in a stash, a sentence each. */
  takenOut: string[];
  /** Without one, any commit of the task's branch may land. */
  approved?: ApprovedCommit;
}

const notApproved = () =>
  new Error('The branch has new commits since it was approved; nothing was merged.');

/** Refuses commits that nobody has approved. */
function requireApproved(head: string | null, approved: ApprovedCommit | undefined): void {
  if (approved && head !== approved.head) throw notApproved();
}

/**
 * Follows the approved commit through the rebase noted in `progress`, which gives the task's
 * commits other ids. Someone may have added one as it ran, so each has to be one of those before.
 */
async function followRebase(approved: ApprovedCommit, progress: GitProgress): Promise<void> {
  const { cwd, ref, head, other } = progress;
  requireApproved(head, approved);
  // A rebase keeps who wrote a commit, and when.
  const commits = async (tip: string) => {
    const args = ['log', '--no-show-signature', '--format=%at %ae', `${other}..${tip}`, '--'];
    const { stdout } = await exec('git', args, { cwd, maxBuffer: MAX_BUFFER });
    return stdout.split('\n').filter(Boolean);
  };
  const before = await commits(head);
  const now = await resolveCommit(cwd, ref);
  if (now === null) throw notApproved();
  for (const commit of await commits(now)) {
    const known = before.indexOf(commit);
    if (known === -1) throw notApproved();
    before.splice(known, 1);
  }
  approved.head = now;
}

interface Landed {
  /** The task's commit the merge took in. */
  mergedHead: string;
  /** The merge is in, but a hook that runs after it had to be stopped. */
  stopped?: GitStoppedError;
}

/** What the user has to know of a git that was stopped when the merge was in. */
function lateNotes(stopped: GitStoppedError | undefined): string[] {
  switch (stopped?.reason) {
    case 'timed out':
      return ['A hook that runs afterwards did not finish in time and was stopped.'];
    case 'killed':
      return ['Git ended unexpectedly afterwards, maybe before a hook that runs then was done.'];
    default:
      return [];
  }
}

/**
 * What a git command that failed has come to: it is undone, unless it was done
 * and only its last hook was stopped. `conflicts` are what stopped it. Never
 * rejects: the failure is what the user has to hear.
 */
async function settle(
  merge: UnfinishedMerge,
  notes: string[],
  error: unknown,
): Promise<{ landed: boolean; conflicts: string[] }> {
  const cwd = merge.progress?.cwd ?? merge.root;
  if (error instanceof MergeConflictsError)
    return { landed: await settleProgress(merge, notes), conflicts: error.files };
  const conflicts = await conflictedFiles(cwd);
  const conflicted = conflicts.length > 0 && !(error instanceof GitStoppedError);
  const ended = { conflicted, cutOff: cutOff(error) };
  return { landed: await settleProgress(merge, notes, ended), conflicts };
}

/**
 * Notes the merge as begun. Resolves to the task's commit it takes in. Git would merge that into
 * whatever is checked out, which someone may have changed while a hook ran.
 */
async function beginLanding(
  { merge, projectRoot, approved, step }: Landing,
  subject?: string,
): Promise<string> {
  // Read just before the merge, so that whatever the branch gains later counts as left out.
  const { stdout } = await exec('git', ['rev-parse', '--verify', `refs/heads/${merge.branch}`], {
    cwd: projectRoot,
  });
  const taskHead = stdout.trim();
  // By now it may also have waited for a commit in the checkout, or for a hook.
  requireApproved(taskHead, approved);
  await noteProgress(merge, 'merge', merge.root, taskHead, { subject });
  const { root, base, progress } = merge;
  const baseRef = await fullRef(root, `refs/heads/${base}`).catch(() => undefined);
  if (!baseRef) throw new Error(`Nothing was merged: there is no local branch ${base}.`);
  if (progress?.ref !== baseRef)
    throw new Error(
      `Nothing was merged: ${root} is on ${await describeHead(root)}, not on ${base}.`,
    );
  // Again, as a rebase can bring back a file that the task has taken out and put in again, and the
  // base may have other rules for what git ignores than the branch that was checked out before.
  const move = { operation: 'merge' as const, from: 'HEAD', to: taskHead, ...step };
  await requireNoneIgnored(root, 'merge', move);
  return taskHead;
}

/**
 * Checks that git, which says it is done, has merged into the base and not into a branch that
 * someone has switched to while it ran a hook.
 */
async function requireLanded(merge: UnfinishedMerge): Promise<void> {
  const { branch, base, progress } = merge;
  if (!progress) return;
  const { cwd, ref, head, other } = progress;
  if ((await resolveCommit(cwd, ref)) !== head || (await isAncestor(cwd, other, head))) return;
  throw new Error(
    `“${branch}” is not in ${base}: Git has merged it in ${cwd}, which is on ` +
      `${await describeHead(cwd)} by now.`,
  );
}

/**
 * Checks that the squash git has just committed is not empty. Git looks for something to commit
 * before it runs its hooks, and someone may take that out of the index while they run.
 */
async function requireChanges({ base, progress }: UnfinishedMerge): Promise<void> {
  if (!progress) return;
  const { cwd, ref, head } = progress;
  const now = await resolveCommit(cwd, ref);
  if (now === null || now === head || !(await haveSameFiles(cwd, head, now))) return;
  throw new Error(
    `the commit that Git made in ${base} is empty. While a hook ran, something took the changes ` +
      `out of ${cwd} again, such as \`git stash\`.`,
  );
}

/**
 * Merges `theirs` into what `root` has checked out. Without git's own merge
 * where a Docker agent can write, as that stashes first (see sandboxed-git-ops.ts).
 */
async function mergeInto(
  root: string,
  theirs: string,
  mode: 'ff-only' | 'merge' | 'squash',
  /** `name` is the branch, for the message: `theirs` is the commit noted, as the branch may have moved since. */
  { name, ...options }: { env?: NodeJS.ProcessEnv; name?: string } & GitStep,
): Promise<void> {
  if (sandboxedWorktreeOf(root))
    return mergeWithoutStash(root, mode === 'merge' && name ? name : theirs, mode, options);
  const said = name ? ['--no-log', '-m', await mergeMessage(root, name, theirs)] : [];
  const args = ['merge', ...(mode === 'merge' ? said : [`--${mode}`]), '--', theirs];
  // What was uncommitted is set aside by now. Edits made since are better refused than merged
  // into: they would be left in conflict, and keep the checkout from returning to its branch.
  const noAutostash = ['-c', 'merge.autoStash=false'];
  await runGit([...PLAIN_CONFLICTS, ...noAutostash, ...args], { cwd: root, ...options });
}

/** The message git gives a merge of the branch `name`, whose commit is `id`; with the log, if the user wants that. */
async function mergeMessage(cwd: string, name: string, id: string): Promise<string> {
  const input = `${id}\t\tbranch '${name}' of .\n`;
  return (await runGit(['fmt-merge-msg'], { cwd, input })).stdout.trim();
}

/** Words the failure of a merge that is undone. */
async function mergeError(
  { root, base, branch }: UnfinishedMerge,
  operation: 'Merge' | 'Squash merge',
  conflicts: string[],
  e: unknown,
): Promise<Error> {
  const sources = await conflictSourcesNote(root, { mainBranch: base, branch }, conflicts);
  return mergeFailure(operation, conflicts, e, sources);
}

/**
 * Whether the branch has every change of the commit to merge already, as after an earlier merge.
 * It is asked for by its ref: a hook may have switched the checkout to another one.
 */
async function wasInAlready({ cwd, ref, other }: GitProgress, step: GitStep): Promise<boolean> {
  const now = await resolveCommit(cwd, ref);
  return now !== null && (await hasChangesOf(cwd, now, other, step)) === true;
}

/** Lands the task as one commit. */
async function landSquashed(landing: Landing, message: string | null): Promise<Landed> {
  const { merge, env, step, notes } = landing;
  const { root, branch, base } = merge;
  const msg = message ?? 'Squash merge';
  let mergedHead: string;
  try {
    const start = await taskStartAhead(root, base, branch);
    if (start) {
      // The task may have taken out again what this brings.
      const move = { operation: 'reset' as const, from: 'HEAD', to: start, ...step };
      await requireNoneIgnored(root, 'merge', move);
      await noteProgress(merge, 'merge', root, start, { prepares: true });
      await mergeInto(root, start, 'ff-only', step);
    }
    mergedHead = await beginLanding(landing, msg.trim().split('\n')[0].trimEnd());
    await mergeInto(root, mergedHead, 'squash', step);
  } catch (e) {
    const { conflicts } = await settle(merge, notes, e);
    throw await mergeError(merge, 'Squash merge', conflicts, e);
  }
  try {
    await runGit(['commit', `--message=${msg}`], { cwd: root, env, ...step });
    await requireChanges(merge);
  } catch (e) {
    const { landed } = await settle(merge, notes, e);
    const stopped = stoppedLate(e);
    // Git makes no commit without a change.
    const nothingNew = !stopped && merge.progress && (await wasInAlready(merge.progress, step));
    if (!landed && !nothingNew) {
      throw failureOf(e, `Commit failed: ${failedOutput(e) || gitErrorText(e)}`);
    }
    return { mergedHead, stopped };
  }
  await requireLanded(merge);
  return { mergedHead };
}

/** Why the last hook of a merge that is in did not finish. */
function stoppedLate(e: unknown): GitStoppedError | undefined {
  return e instanceof GitStoppedError ? e : undefined;
}

/** Lands the task's own commits. */
async function landCommits(landing: Landing): Promise<Landed> {
  const { merge, taskWorktree, env, step, notes } = landing;
  const { root, branch, base } = merge;
  // A base that moved on since the task branched would get a merge commit;
  // replaying the task onto it first keeps the base's history linear.
  // Without a worktree there is nowhere to rebase, so it merges as before,
  // and so does a task with merge commits: a rebase drops them, and with
  // them any fix or conflict resolution made inside one. So does a Docker
  // task with uncommitted changes, which its rebase could not stash, any
  // other whose changes git cannot stash as they are, such as conflicts that
  // are not resolved yet, and one with an ignored file in its worktree that
  // the rebase would overwrite.
  let rebased =
    fs.existsSync(taskWorktree) &&
    !(await hasMergeCommits(taskWorktree, base)) &&
    !(await hasUnresolvedConflicts(taskWorktree)) &&
    !(sandboxedWorktreeOf(taskWorktree)
      ? await hasTrackedChanges(taskWorktree)
      : (await whyNotStashable(taskWorktree)) !== undefined) &&
    (await ignoredByUpdate(taskWorktree, 'rebase', base, step)).length === 0;
  if (rebased) {
    const before = notes.length;
    const failed = await bringInBase(merge, taskWorktree, 'rebase', step, notes);
    // Replaying commit by commit can conflict where the branches agree
    // overall, which is all the Finish dialog's conflict check tests; the
    // merge commit below then still lands it, or reports real conflicts.
    if (failed?.conflicts.length) rebased = false;
    else if (failed) throw mergeFailure('Merge', failed.conflicts, failed.error);
    else if (landing.approved && merge.progress)
      await followRebase(landing.approved, merge.progress);
    landing.takenOut.push(...notes.splice(before));
  }
  const mergedHead = await beginLanding(landing);
  try {
    // A fast-forward adds no commit to date, only an entry in the reflog.
    if (rebased) await mergeInto(root, mergedHead, 'ff-only', step);
    else await mergeInto(root, mergedHead, 'merge', { env, name: branch, ...step });
  } catch (e) {
    const { landed, conflicts } = await settle(merge, notes, e);
    if (!landed) throw await mergeError(merge, 'Merge', conflicts, e);
    return { mergedHead, stopped: stoppedLate(e) };
  }
  await requireLanded(merge);
  return { mergedHead };
}

/** Why something failed, with what else there is to say. Git's own words end without a full stop. */
const withNotes = (reason: string, notes: readonly string[]): string =>
  [notes.length > 0 ? reason.trimEnd().replace(/\.?$/, '.') : reason, ...notes].join(' ');

/** `e` in other words. That git was stopped still shows. */
function failureOf(e: unknown, message: string): Error {
  return e instanceof GitStoppedError ? new GitStoppedError(e.reason, message) : new Error(message);
}

/** `sources` names the base commits behind the conflicts; see `conflictSourcesNote`. */
function mergeFailure(operation: string, conflicts: string[], e: unknown, sources = ''): Error {
  const reason = gitErrorText(e);
  // Nothing has failed: the app did not begin with it.
  if (isAboutIgnoredFiles(reason)) return failureOf(e, reason);
  return failureOf(
    e,
    conflicts.length
      ? `${operation} stopped on conflicts in ${fileList(conflicts)}; nothing was merged.${sources}`
      : `${operation} failed: ${reason}`,
  );
}

export function pushTask(
  notify: Notify,
  projectRoot: string,
  branchName: string,
  channelId: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawnGit(['push', '--progress', '-u', 'origin', '--', branchName], {
      cwd: projectRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const send = (msg: string) => notify(`channel:${channelId}`, msg);

    proc.stdout?.on('data', utf8Text(send));

    // Only the last line is used for error messages — cap the buffer to avoid
    // unbounded growth from verbose git push output (progress, LFS, etc.).
    let stderrBuf = '';
    proc.stderr?.on(
      'data',
      utf8Text((text) => {
        stderrBuf += text;
        if (stderrBuf.length > STDERR_CAP) {
          stderrBuf = stderrBuf.slice(-STDERR_CAP);
        }
        send(text);
      }),
    );

    let settled = false;
    proc.on('close', (code, signal) => {
      if (settled) return;
      settled = true;
      if (code === 0) {
        resolve();
      } else {
        const lastLine = stderrBuf.trim().split('\n').pop() || '';
        const fallback = signal
          ? `git push killed by signal ${signal}`
          : `git push exited with code ${code}`;
        reject(new Error(lastLine || fallback));
      }
    });

    proc.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(new Error(`git push failed: ${err.message}`));
    });
  });
}

interface RebaseOptions extends Confirmable {
  /**
   * Merges the base in instead of refusing where a rebase would drop merge commits that the task
   * holds, or overwrite ignored files, some of which a merge may not come to.
   */
  mayMerge?: boolean;
}

/**
 * Brings the base branch into the task branch, by rebase or by merge commit.
 * Uncommitted changes are stashed and put back, unless the base changed the
 * same files. A failure is undone, so the worktree is never left mid-operation.
 * Resolves to what the user has to know beyond that it is done, if anything.
 */
function syncWithBase(
  worktreePath: string,
  baseBranch: string | undefined,
  requested: 'rebase' | 'merge',
  { mayMerge, confirm }: RebaseOptions = {},
): Promise<string | undefined> {
  const cancellable = { folder: worktreePath, message: UPDATE_CANCELLED };
  return gitOperation(worktreePath, cancellable, async (signal, hold) => {
    await confirm?.();
    const mainBranch = baseBranch ?? (await detectMainBranch(worktreePath));
    let operation = requested;
    if (operation === 'rebase' && (await hasMergeCommits(worktreePath, mainBranch))) {
      if (!mayMerge)
        throw new Error(
          `This branch has merge commits, which a rebase would drop along with any change made in them. Merge ${mainBranch} in instead.`,
        );
      operation = 'merge';
    }
    if (operation === 'rebase' && mayMerge) {
      const ignored = await ignoredByUpdate(worktreePath, operation, mainBranch, { signal });
      if (ignored.length > 0) operation = 'merge';
    }
    const { update, notes } = await beginUpdate(worktreePath, mainBranch, hold);
    const failed = await inOperation(update.id, () =>
      bringInBase(update, worktreePath, operation, { signal }, notes),
    ).finally(() => settleMerge(update));
    if (!failed) return notes.join(' ') || undefined;
    if (signal.aborted) throw new Error([UPDATE_CANCELLED, ...notes].join(' '));
    const label = operation === 'merge' ? 'Merge' : 'Rebase';
    const sources = await conflictSourcesNote(
      worktreePath,
      { mainBranch, branch: 'HEAD' },
      failed.conflicts,
    );
    const undone = isUndone(notes) ? ' and was undone' : '';
    const reason = failed.conflicts.length
      ? `${label} stopped on conflicts in ${fileList(failed.conflicts)}${undone}; the branch is unchanged.${sources}`
      : `${label} failed: ${gitErrorText(failed.error)}`;
    throw new Error(withNotes(reason, notes));
  });
}

/** Whether tracked files in `cwd` have uncommitted changes, staged or not. */
async function hasTrackedChanges(cwd: string): Promise<boolean> {
  const { stdout } = await exec(
    'git',
    ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=no'],
    { cwd, maxBuffer: Infinity },
  );
  return stdout.trim() !== '';
}

/** Whether HEAD holds merge commits `mainBranch` lacks, which a rebase would drop. */
async function hasMergeCommits(worktreePath: string, mainBranch: string): Promise<boolean> {
  try {
    const { stdout } = await exec(
      'git',
      ['rev-list', '--merges', '-n', '1', `${mainBranch}..HEAD`, '--'],
      { cwd: worktreePath },
    );
    return stdout.trim() !== '';
  } catch {
    // A base that is gone, not merge commits, is then the reason to stop.
    const baseExists = await exec(
      'git',
      ['rev-parse', '--verify', '--quiet', `${mainBranch}^{commit}`],
      { cwd: worktreePath },
    ).then(
      () => true,
      () => false,
    );
    if (!baseExists) throw new Error(`The base branch ${mainBranch} was not found.`);
    // Unknown: never risk dropping them.
    return true;
  }
}

/**
 * `syncWithBase` for callers that already hold the repo's lock, as a step of
 * `merge`. Returns the failure of an operation that was undone, so each caller
 * can word it, and adds to `notes` what else the user has to know.
 */
async function bringInBase(
  merge: UnfinishedMerge,
  worktreePath: string,
  operation: 'rebase' | 'merge',
  step: GitStep,
  notes: string[],
): Promise<{ conflicts: string[]; error: unknown } | null> {
  // Git would refuse either, and undoing that would end or drop what is theirs.
  await requireNoOperation(worktreePath);
  await requireNoConflicts(worktreePath);
  try {
    return await withoutPreamble(worktreePath, () =>
      bringBaseIn(merge, worktreePath, operation, step, notes),
    );
  } finally {
    const note = await endSkip(merge, worktreePath);
    // Otherwise `putBack` tries again, and says so if it has to.
    if (note && merge.kind === 'update') notes.push(note);
  }
}

async function bringBaseIn(
  merge: UnfinishedMerge,
  worktreePath: string,
  operation: 'rebase' | 'merge',
  step: GitStep,
  notes: string[],
): Promise<{ conflicts: string[]; error: unknown } | null> {
  const mainBranch = merge.base;
  const sandboxed = sandboxedWorktreeOf(worktreePath) !== null;
  const { files, overlap, porcelain } = await uncommittedOverlap(worktreePath, 'HEAD', mainBranch);
  // Otherwise the autostash would come back with conflict markers in them.
  if (overlap.length)
    throw new Error(
      `Commit or stash your changes to ${fileList(overlap)} first: ${mainBranch} changed them too.`,
    );
  const move = { operation, from: 'HEAD', to: mainBranch, ...step };
  // Within a merge, `landCommits` has looked for them.
  if (merge.kind === 'update') await requireNoneIgnored(worktreePath, 'update', move);
  if (!sandboxed) {
    await requireStashable(worktreePath);
    await skipFiles(merge, worktreePath, await findHiddenEdits(worktreePath, move, files));
  } else if (operation === 'rebase') requireCleanForRebase(porcelain, mainBranch);
  await noteProgress(merge, operation, worktreePath, mainBranch, {
    prepares: merge.kind === 'merge',
  });
  const { head, ref } = merge.progress ?? {};
  const autostash = async () =>
    !sandboxed && head && ref
      ? leftAutostash(worktreePath, head, ref).catch(() => undefined)
      : undefined;
  const before = await autostash();
  // Git does not say so when it could not put back what it had set aside, for example because an
  // agent has changed one of the files again.
  const leftStashed = async () => {
    const left = await autostash();
    return left === before ? undefined : left;
  };
  const putBackLeft = async () => {
    const left = await leftStashed();
    const note = left && (await unstashLeft(worktreePath, left));
    if (note && !notes.includes(note)) notes.push(note);
  };
  const bringIn = sandboxed ? bringInWithoutStash : bringInWithStash;
  try {
    await bringIn(worktreePath, mainBranch, operation, { ...step, id: merge.progress?.other });
  } catch (error) {
    const rebase = operation === 'rebase' && !sandboxed ? merge.progress : undefined;
    const sayNotUndone = (err: unknown) => void notes.push(notUndone(worktreePath, err));
    if (rebase) {
      const { stdout } = error as { stdout?: unknown };
      const findAutostash = async () =>
        (await leftStashed()) ?? namedAutostash(worktreePath, rebase.head, String(stdout ?? ''));
      if (await returnFromBase(merge, rebase, findAutostash, notes).catch(sayNotUndone)) {
        // Before what someone has done meanwhile comes back, which may be in their way.
        await putBackLeft();
        await settleProgress(merge, notes);
        return { conflicts: [], error: new Error(withoutAdvice(gitErrorText(error))) };
      }
    }
    const { landed, conflicts } = await settle(merge, notes, error);
    if (!landed) {
      if (rebase) {
        // Changes to tracked files are in that stash, or in place again.
        const lines = porcelain.split('\n').filter(Boolean);
        const inPlace = (await leftStashed()) ? lines.filter((l) => l.startsWith('??')) : lines;
        await takeOutBase(rebase, statusPaths(inPlace), cutOff(error)).catch(sayNotUndone);
      }
      await putBackLeft();
      return { conflicts, error };
    }
    notes.push(...lateNotes(stoppedLate(error)));
  }
  const lost = await keepAlike(merge, worktreePath);
  if (lost) notes.push(lost);
  await putBackLeft();
  invalidateDiffBaseCache();
  return null;
}

/** What git says of where the checkout and the uncommitted changes are, which is not so any more. */
const ADVICE =
  /^(?:HEAD is now at |Appl(?:ied|ying) autostash|Your changes are safe in|You can run "git stash).*\n?/gm;

const withoutAdvice = (text: string) => text.replace(ADVICE, '').trim();

/** Has git stash uncommitted changes around the operation. */
async function bringInWithStash(
  worktreePath: string,
  mainBranch: string,
  operation: 'rebase' | 'merge',
  { id = mainBranch, ...step }: GitStep & { id?: string },
): Promise<void> {
  if (operation === 'merge') {
    const env = await taskCommitTimeEnv(worktreePath, 'HEAD', mainBranch);
    const message = await mergeMessage(worktreePath, mainBranch, id);
    const args = [...PLAIN_CONFLICTS, 'merge', '--no-log', '--autostash', '-m', message, id];
    await runGit(args, { cwd: worktreePath, env, ...step });
    return;
  }
  // With this option git re-creates the commits even when the branch is up to
  // date, which would give commits that are already pushed new ids.
  const keepTimes =
    (await keepsCommitTimes()) && !(await isAncestor(worktreePath, mainBranch, 'HEAD'));
  // --merge also where rebase.backend says otherwise: that ignores the option, and
  // git could not undo a rebase that was stopped while it applies the commits.
  const args = [
    ...[...PLAIN_CONFLICTS, '-c', 'advice.detachedHead=false', 'rebase', '--merge', '--autostash'],
    ...(keepTimes ? ['--committer-date-is-author-date'] : []),
    id,
  ];
  await runGit(args, { cwd: worktreePath, ...step });
}

/**
 * For a worktree a Docker agent could write, where git must neither stash nor
 * run `git rebase` (see sandboxed-git-ops.ts). Either way the result is made
 * from the commits. A merge leaves uncommitted changes in place, which the
 * overlap check lets it; a rebase needs a clean checkout.
 */
async function bringInWithoutStash(
  worktreePath: string,
  mainBranch: string,
  operation: 'rebase' | 'merge',
  step: GitStep,
): Promise<void> {
  if (operation === 'rebase') return rebaseWithoutTodo(worktreePath, mainBranch, step);
  const env = await taskCommitTimeEnv(worktreePath, 'HEAD', mainBranch);
  await mergeWithoutStash(worktreePath, mainBranch, 'merge', { env, ...step });
}

/** Refuses to rebase a Docker task with uncommitted changes, given its `git status` lines. */
function requireCleanForRebase(porcelain: string, mainBranch: string): void {
  const tracked = statusPaths(
    porcelain.split('\n').filter((line) => line.trim() && !line.startsWith('??')),
  );
  if (tracked.length)
    throw new Error(
      `Commit or discard your changes to ${fileList(tracked)} before rebasing, or merge ` +
        `${mainBranch} in instead: Parallel Code doesn't stash a Docker task's changes, as ` +
        'stashing could run code its agent planted.',
    );
}

/**
 * Points the base branch at its upstream, dropping local commits the
 * upstream lacks; for a base whose local work already landed upstream in
 * another form. Refuses when the base moved since `expectedHead` was read.
 * Uses `reset --keep` in the base's checkout, so uncommitted changes and
 * untracked files survive or the reset stops, and looks for ignored files
 * first, which git would overwrite. Resolves to the old commit.
 */
export async function resetBaseToUpstream(
  projectRoot: string,
  mainBranch: string,
  expectedHead: string,
): Promise<string> {
  return gitOperation(projectRoot, null, async (signal, hold) => {
    const upstream = await upstreamOf(projectRoot, mainBranch);
    if (!upstream) throw new Error(`${mainBranch} does not track a remote branch.`);
    const { stdout } = await exec('git', ['rev-parse', `refs/heads/${mainBranch}`], {
      cwd: projectRoot,
    });
    const head = stdout.trim();
    if (head !== expectedHead)
      throw new Error(`${mainBranch} changed since it was checked. Review it again first.`);
    const checkout = await getBranchWorktreePath(projectRoot, mainBranch);
    if (checkout) {
      await hold(checkout.path);
      const move = { operation: 'reset' as const, from: 'HEAD', to: upstream, signal };
      await requireNoneIgnored(checkout.path, 'reset', move);
    }
    try {
      // `branch -f` itself refuses a branch another worktree is rebasing.
      if (checkout)
        await moveCheckout(['reset', '--keep', upstream], {
          cwd: checkout.path,
          to: upstream,
          signal,
        });
      else await exec('git', ['branch', '-f', mainBranch, upstream], { cwd: projectRoot });
    } catch (e) {
      throw new Error(`Could not reset ${mainBranch} to ${upstream}: ${gitErrorText(e)}`);
    }
    invalidateDiffBaseCache();
    return head;
  });
}

/** Replays the task onto its base. */
export function rebaseTask(
  worktreePath: string,
  baseBranch?: string,
  options?: RebaseOptions,
): Promise<string | undefined> {
  return syncWithBase(worktreePath, baseBranch, 'rebase', options);
}

/** Like `rebaseTask`, but keeps the branch history and adds a merge commit. */
export function mergeBaseIntoTask(
  worktreePath: string,
  baseBranch?: string,
): Promise<string | undefined> {
  return syncWithBase(worktreePath, baseBranch, 'merge');
}
