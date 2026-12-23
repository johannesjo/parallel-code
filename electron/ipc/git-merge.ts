// Integrating a task branch: merge status checks, the merge itself (with the
// project's Kanban board and other local changes set aside around it), pushing,
// and rebasing or merging the base branch into the task.

import { unquoteGitPath } from '../shared/git-quoted-path.js';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Notify } from './notify.js';
import { KANBAN_FILE } from './kanban.js';
import { duplicatesCards, mergeAppBoardEdits } from './kanban-board-merge.js';
import { atomicWriteFileSync } from '../mcp/atomic.js';
import { filesWithOnlyPreamble, withoutPreamble } from '../mcp/preamble.js';
import { debug as logDebug } from '../log.js';
import { keepsCommitTimes, taskCommitTimeEnv } from './commit-times.js';
import { exec, failedOutput, MAX_BUFFER, spawnGit } from './git-exec.js';
import { mergeTrees } from './git-merge-tree.js';
import { fileList } from '../shared/file-list.js';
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
  detectRepoLockKey,
  getCurrentBranchName,
  invalidateDiffBaseCache,
} from './git-diff-base.js';
import { getBranchWorktreePath, removeWorktree, withWorktreeLock } from './git-worktree.js';
import { utf8Text } from './utf8-text.js';
import {
  baseUpstreamDivergence,
  conflictSourcesNote,
  fastForwardBaseToTaskStart,
  upstreamOf,
} from './git-base-upstream.js';
import type {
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
 * Unstaged edits to the project's Kanban board, which the app makes as tasks
 * move: ` M KANBAN.md` or `?? KANBAN.md`. Staged or conflicted states, and a
 * deleted board or one turned into a link, are not the app's doing and are
 * left to block a merge like any other change. So is a board that is not a
 * regular file, though its status line reads the same: see `boardIsFile`.
 */
function isUnstagedKanbanLine(line: string): boolean {
  return (line.startsWith(' M ') || line.startsWith('?? ')) && line.slice(3) === KANBAN_FILE;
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
 * Whether the board is a regular file, as the app only ever writes it. A link
 * (an agent may plant one pointing anywhere on the host), a FIFO or anything
 * else is left in place and blocks a merge like any other change, so the merge
 * never reads through it or writes the board over it.
 */
async function boardIsFile(root: string): Promise<boolean> {
  return fs.promises.lstat(path.join(root, KANBAN_FILE)).then(
    (stat) => stat.isFile(),
    () => false,
  );
}

/**
 * The board's bytes, read through one descriptor that refuses a link and does
 * not wait on a FIFO, with the type checked on that same descriptor: a link
 * swapped in after `boardIsFile` is never read through. Windows has no flag
 * that refuses a link, so the descriptor must also be the very file lstat
 * found. Null when the board is not a regular file, or is gone.
 */
async function readBoardIfFile(target: string): Promise<Buffer | null> {
  const entry = await fs.promises.lstat(target).catch(() => null);
  if (!entry?.isFile()) return null;
  let handle: fs.promises.FileHandle;
  try {
    handle = await fs.promises.open(
      target,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
    );
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ELOOP') return null;
    throw err;
  }
  try {
    const stat = await handle.stat();
    const same = stat.isFile() && stat.dev === entry.dev && stat.ino === entry.ino;
    return same ? await handle.readFile() : null;
  } finally {
    await handle.close();
  }
}

/**
 * The board as committed at HEAD, with the checkout's line-ending filters
 * applied so it compares with the working copy (CRLF on many Windows
 * checkouts); empty when HEAD has none (untracked or absent).
 */
async function committedBoard(mergeRoot: string): Promise<string> {
  const opts = { cwd: mergeRoot, maxBuffer: MAX_BUFFER };
  const { stdout: entry } = await exec(
    'git',
    ['ls-tree', '--name-only', 'HEAD', '--', KANBAN_FILE],
    opts,
  );
  if (!entry.trim()) return '';
  const { stdout } = await exec('git', ['cat-file', '--filters', `HEAD:${KANBAN_FILE}`], opts);
  return stdout;
}

/**
 * Three-way merge of the local board edits onto the board a merge committed,
 * via `git merge-file`. Null when the two sides' edits overlap.
 */
async function mergeBoardText(
  mergeRoot: string,
  sides: { local: Buffer; base: string; merged: string },
): Promise<string | null> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'kanban-merge-'));
  const files = [path.join(dir, 'local'), path.join(dir, 'base'), path.join(dir, 'merged')];
  try {
    await fs.promises.writeFile(files[0], sides.local);
    await fs.promises.writeFile(files[1], sides.base);
    await fs.promises.writeFile(files[2], sides.merged);
    const { stdout } = await exec('git', ['merge-file', '-p', ...files], {
      cwd: mergeRoot,
      maxBuffer: MAX_BUFFER,
    });
    return stdout;
  } catch (err) {
    // merge-file exits with the number of conflicts (1-127); anything else is a real failure.
    const code = (err as { code?: unknown }).code;
    if (typeof code === 'number' && code > 0 && code < 128) return null;
    throw err;
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
}

const KANBAN_CLASH_WARNING =
  `${KANBAN_FILE} keeps your local edits: the board changes the task committed ` +
  `could not be combined with them and are only in the commit.`;

/**
 * Moves unstaged Kanban board edits out of the way for a merge and returns
 * a function that puts them back. The file returns to its committed state (or
 * is removed when untracked), so the merge, its checkout and any recovery
 * (`reset --hard`) run on a clean tree and can never touch the board's edits.
 *
 * Putting them back compares the board at HEAD before and after the merge.
 * Unchanged: the saved text is written back as is. Changed (the task branch
 * committed board edits): the saved edits are merged onto the new board with
 * `git merge-file`, so the branch's changes are not reverted in the working
 * copy (#337). When the lines overlap (the task edited the card the app
 * moved), or merge into a board that shows a card twice (both moved it), the
 * app's own card edits are replayed onto the new board instead.
 * When neither works, the saved text is written back and the function
 * resolves to a warning naming the board, since the file then lacks changes
 * that are in the commit.
 */
export async function setAsideKanbanEdits(
  mergeRoot: string,
  porcelain: string,
): Promise<() => Promise<string | undefined>> {
  const line = porcelain.split('\n').find(isUnstagedKanbanLine);
  if (!line) return async () => undefined;
  const target = path.join(mergeRoot, KANBAN_FILE);
  const saved = await readBoardIfFile(target);
  // Not a regular file: not the app's edit, so it stays where it is.
  if (!saved) return async () => undefined;
  const base = await committedBoard(mergeRoot);
  if (line.startsWith('??')) await fs.promises.unlink(target);
  else await exec('git', ['checkout', '--', KANBAN_FILE], { cwd: mergeRoot });
  return async () => {
    let text: Buffer | string = saved;
    let warning: string | undefined;
    try {
      const merged = await committedBoard(mergeRoot);
      if (merged !== base) {
        const local = saved.toString('utf8');
        const lines = await mergeBoardText(mergeRoot, { local: saved, base, merged });
        const clean = lines !== null && !duplicatesCards({ local, merged, result: lines });
        const combined = clean ? lines : mergeAppBoardEdits({ base, local, merged });
        if (combined === null) warning = KANBAN_CLASH_WARNING;
        else text = combined;
      }
    } catch (err) {
      console.warn(`Failed to merge ${KANBAN_FILE} edits after merge:`, err);
      warning = KANBAN_CLASH_WARNING;
    }
    try {
      atomicWriteFileSync(target, text);
    } catch (err) {
      console.warn(`Failed to restore ${KANBAN_FILE} after merge:`, err);
    }
    return warning;
  };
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
    { cwd },
  );
  const board = porcelain.split('\n').some(isUnstagedKanbanLine);
  const files = statusPaths(blockingStatusLines(porcelain, !board || (await boardIsFile(cwd))));
  if (!files.length) return { files, overlap: [], porcelain };
  // -z: unquoted paths, as statusPaths returns them.
  const { stdout } = await exec(
    'git',
    ['diff', '--name-only', '-z', '--no-renames', `${from}...${to}`, '--'],
    { cwd, maxBuffer: MAX_BUFFER },
  );
  const changed = new Set(stdout.split('\0').filter(Boolean));
  return { files, overlap: files.filter((file) => changed.has(file)), porcelain };
}

/** Git's own explanation of a failed command, without Node's "Command failed: …" preamble. */
function gitErrorText(e: unknown): string {
  const stderr = typeof e === 'object' && e !== null ? (e as { stderr?: unknown }).stderr : null;
  if (typeof stderr === 'string' && stderr.trim()) return stderr.trim();
  return e instanceof Error ? e.message : String(e);
}

/**
 * What tells the user a landed merge left its task's worktree or branch in
 * place: the merge stands, so this is a warning, not an error.
 */
export function worktreeCleanupWarning(worktreePath: string, branch: string, e: unknown): string {
  return `The task's worktree ${worktreePath} and branch ${branch} could not be removed: ${gitErrorText(e)}`;
}

/** `git checkout` arguments that return to the current HEAD: its branch, or its commit when detached. */
async function checkoutArgsForHead(cwd: string): Promise<string[] | null> {
  const branch = await getCurrentBranchName(cwd).catch(() => null);
  if (branch) return [branch];
  const sha = await exec('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd }).then(
    ({ stdout }) => stdout.trim(),
    () => '',
  );
  return sha ? ['--detach', sha] : null;
}

/** Files left unmerged by a stopped merge or rebase; read before aborting it. */
async function conflictedFiles(cwd: string): Promise<string[]> {
  try {
    const { stdout } = await exec('git', ['diff', '--name-only', '-z', '--diff-filter=U'], {
      cwd,
    });
    return stdout.split('\0').filter(Boolean);
  } catch {
    return [];
  }
}

async function findStash(
  cwd: string,
  message: string,
): Promise<{ sha: string; ref: string } | undefined> {
  const { stdout } = await exec('git', ['stash', 'list', '--format=%H%x00%gd%x00%gs'], { cwd });
  for (const line of stdout.split('\n')) {
    const [sha, ref, subject] = line.split('\0');
    if (sha && ref && subject?.endsWith(message)) return { sha, ref };
  }
  return undefined;
}

/**
 * Whether a merge, rebase, cherry-pick or revert waits to be finished in a
 * checkout. A stash drops that state and applying it does not bring it back, so
 * the user's next commit would no longer be the merge they were making.
 */
async function operationInProgress(cwd: string): Promise<boolean> {
  const states = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply'];
  const { stdout } = await exec(
    'git',
    ['rev-parse', ...states.flatMap((state) => ['--git-path', state])],
    { cwd },
  );
  return stdout
    .split('\n')
    .filter(Boolean)
    .some((file) => fs.existsSync(path.resolve(cwd, file)));
}

/** Whether `git status --porcelain` lists unresolved conflicts, which git refuses to stash. */
function hasUnresolvedConflicts(porcelain: string): boolean {
  return /^(?:DD|AU|UD|UA|DU|AA|UU) /m.test(porcelain);
}

/**
 * Stashes the tracked changes in `mergeRoot` for a merge and returns a
 * function that puts them back, staged state included. It resolves to a
 * warning when they could not be put back, or `keep` asks to leave them; the
 * stash then stays for the user.
 * Untracked files stay in place: neither the merge nor its recovery
 * (`reset --hard`, `merge --abort`) removes them.
 */
async function setAsideLocalChanges(
  mergeRoot: string,
  branchName: string,
): Promise<(keep?: boolean) => Promise<string | undefined>> {
  const message = `Parallel Code: set aside to merge ${branchName} (${new Date().toISOString()})`;
  await exec('git', ['stash', 'push', '-m', message], { cwd: mergeRoot });
  const kept = `Your uncommitted changes in ${mergeRoot} could not be put back; they are saved in the stash “${message}”.`;
  // The stash list is shared with every worktree, so find ours by its message.
  const stash = await findStash(mergeRoot, message).catch((err: unknown) => {
    console.warn('git stash list failed after stashing for a merge:', err);
    return 'unknown' as const;
  });
  if (stash === 'unknown') return async () => kept;
  // Only untracked files: git had nothing to stash.
  if (!stash) return async () => undefined;
  return async (keep = false) => {
    // Applied on another commit than they were made on, they would land on the wrong branch.
    if (keep) return kept;
    try {
      await exec('git', ['stash', 'apply', '--index', stash.sha], { cwd: mergeRoot });
    } catch (err) {
      console.warn('git stash apply failed after merge:', err);
      return kept;
    }
    // Other stashes may have been pushed meanwhile: look the entry up again.
    const current = await findStash(mergeRoot, message).catch(() => undefined);
    if (current)
      await exec('git', ['stash', 'drop', current.ref], { cwd: mergeRoot }).catch((err) =>
        console.warn('git stash drop failed after merge:', err),
      );
    return undefined;
  };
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
  const status = await checkBaseStatus(worktreePath, baseBranch);
  const [target, divergence] = await Promise.all([
    projectRoot ? mergeTargetChanges(projectRoot, worktreePath, status.base_branch) : undefined,
    baseUpstreamDivergence(worktreePath, status.base_branch).catch((err: unknown) => {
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
    const { stdout: head } = await exec('git', ['rev-parse', 'HEAD'], { cwd: worktreePath });
    const { files, overlap, porcelain } = await uncommittedOverlap(
      mergeRoot,
      mainBranch,
      head.trim(),
    );
    const target = { path: mergeRoot, files, overlap };
    if (await operationInProgress(mergeRoot)) return { ...target, blocked: 'operation' };
    if (!files.length) return undefined;
    if (hasUnresolvedConflicts(porcelain)) return { ...target, blocked: 'conflicts' };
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

async function checkBaseStatus(worktreePath: string, baseBranch?: string): Promise<MergeStatus> {
  const mainBranch = baseBranch ?? (await detectMainBranch(worktreePath));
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

  const uncommitted = await uncommittedOverlap(worktreePath, 'HEAD', mainBranch)
    .then(async ({ overlap }) => {
      // Out of the way for the update; see `syncWithBaseUnlocked`.
      const rules = await filesWithOnlyPreamble(worktreePath);
      return overlap.filter((file) => !rules.has(file));
    })
    .catch(() => []);
  return {
    main_ahead_count: mainAheadCount,
    conflicting_files: conflictingFiles,
    ...(merged.kind === 'unknown' && { conflicts_unknown: merged.reason }),
    base_branch: mainBranch,
    overlapping_files: await overlappingFiles(worktreePath, mainBranch, conflictingFiles),
    ...(uncommitted.length && { uncommitted_overlap: uncommitted }),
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

export async function mergeTask(
  projectRoot: string,
  branchName: string,
  squash: boolean,
  message: string | null,
  cleanup: boolean,
  baseBranch?: string,
  worktreePath?: string,
  mergeWorktreePath?: string,
  /** Merge into a checkout with uncommitted changes by setting them aside. */
  allowDirtyTarget = false,
): Promise<MergeResult> {
  const lockKey = await detectRepoLockKey(projectRoot).catch(() => projectRoot);

  return withWorktreeLock(lockKey, async () => {
    const mainBranch = baseBranch ?? (await detectMainBranch(projectRoot));

    // Safety check: verify the worktree is actually on the expected branch.
    // AI agents sometimes check out a different branch (or detach HEAD),
    // and merging the original branch would silently discard their work.
    // For imported/external worktrees, the caller passes the real path; for
    // managed ones we fall back to the conventional .worktrees/<branch> layout.
    const checkWorktreePath = worktreePath ?? path.join(projectRoot, '.worktrees', branchName);
    if (fs.existsSync(checkWorktreePath)) {
      const actualBranch = await getCurrentBranchName(checkWorktreePath).catch(() => null);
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

    const { linesAdded, linesRemoved } = await computeBranchDiffStats(
      projectRoot,
      mainBranch,
      branchName,
    );
    const commitEnv = await taskCommitTimeEnv(projectRoot, branchName, mainBranch);

    // When the target branch is already checked out in a worktree (e.g. a coordinator
    // worktree on a feature branch), we can't git checkout it in projectRoot — git
    // refuses to check out a branch that's live elsewhere. Merge in that worktree
    // instead; it's already on the right branch.
    const targetWorktree =
      mergeWorktreePath ?? (await getBranchWorktreePath(projectRoot, mainBranch))?.path;
    const mergeRoot = targetWorktree ?? projectRoot;
    // A checkout a Docker agent can write is merged into without git's merge,
    // which stashes first (see sandboxed-git-ops.ts).
    const sandboxedRoot = sandboxedWorktreeOf(mergeRoot) !== null;

    // Verify clean working tree in the merge root. The project's Kanban board
    // (KANBAN.md) is edited in place by the app as tasks move, so its unstaged
    // edits do not block a merge: they are set aside and restored around it.
    // Other changes block it unless the caller allows setting them aside too,
    // and the merge leaves the files they touch alone.
    const local = await uncommittedOverlap(mergeRoot, mainBranch, branchName);
    // Even without uncommitted changes: git refuses to merge, and the recovery would abort theirs.
    if (await operationInProgress(mergeRoot))
      throw new Error(
        `A merge, rebase, cherry-pick or revert is in progress in ${mergeRoot}. Finish or abort it first.`,
      );
    if (hasUnresolvedConflicts(local.porcelain))
      throw new Error(`${mergeRoot} has unresolved conflicts. Resolve them first.`);
    if (local.files.length && !allowDirtyTarget)
      throw new Error(
        `${mergeRoot} has uncommitted changes: ${fileList(local.files)}. ` +
          'Commit or stash them before merging.',
      );
    if (local.overlap.length)
      throw new Error(
        `Uncommitted changes in ${mergeRoot} touch files this merge changes: ` +
          `${fileList(local.overlap)}. Commit or stash them first.`,
      );
    // Nor are its changes stashed, so the recovery's `reset --hard` finds none.
    if (local.files.length && sandboxedRoot)
      throw new Error(
        `Commit or discard the changes in ${mergeRoot} first: Parallel Code doesn't stash ` +
          "a Docker task's changes, as stashing could run code its agent planted.",
      );
    const restoreKanban = await setAsideKanbanEdits(mergeRoot, local.porcelain);
    let restoreLocal = async (_keep?: boolean): Promise<string | undefined> => undefined;
    let branchRestoreFailed = false;
    // Runs once, from catch on failure or else from finally.
    let restored = false;
    const putBack = () => {
      restored = true;
      return restoreLocal(branchRestoreFailed);
    };
    // Same once-only rule for the board: on failure its warning joins the error.
    let boardRestored = false;
    const putBoardBack = () => {
      boardRestored = true;
      return restoreKanban();
    };
    let result: MergeResult;
    let warning: string | undefined;
    try {
      if (local.files.length) restoreLocal = await setAsideLocalChanges(mergeRoot, branchName);
      // Capture the current branch, or commit when detached, BEFORE any
      // checkout so we can restore it afterward.
      const originalHead = targetWorktree ? null : await checkoutArgsForHead(projectRoot);

      if (!targetWorktree) {
        // Need to checkout the target branch in the main repo
        await exec('git', ['checkout', mainBranch], { cwd: projectRoot });
      }

      const restoreBranch = async () => {
        if (originalHead) {
          try {
            await exec('git', ['checkout', ...originalHead], { cwd: projectRoot });
          } catch (e) {
            branchRestoreFailed = true;
            console.warn(`Failed to restore '${originalHead.join(' ')}':`, e);
          }
        }
      };

      const conflictSources = (files: string[]) =>
        conflictSourcesNote(mergeRoot, { mainBranch, branch: branchName }, files);

      if (squash) {
        try {
          await fastForwardBaseToTaskStart(mergeRoot, mainBranch, branchName);
          if (sandboxedRoot) await mergeWithoutStash(mergeRoot, branchName, 'squash');
          else await exec('git', ['merge', '--squash', '--', branchName], { cwd: mergeRoot });
        } catch (e) {
          const conflicts =
            e instanceof MergeConflictsError ? e.files : await conflictedFiles(mergeRoot);
          await exec('git', ['reset', '--hard', 'HEAD'], { cwd: mergeRoot }).catch((recoverErr) =>
            console.warn('git reset --hard failed during squash recovery:', recoverErr),
          );
          await restoreBranch();
          throw mergeFailure('Squash merge', conflicts, e, await conflictSources(conflicts));
        }
        const msg = message ?? 'Squash merge';
        try {
          await exec('git', ['commit', `--message=${msg}`], {
            cwd: mergeRoot,
            env: commitEnv,
            // A hook can print a lot without failing.
            maxBuffer: MAX_BUFFER,
          });
        } catch (e) {
          await exec('git', ['reset', '--hard', 'HEAD'], { cwd: mergeRoot }).catch((recoverErr) =>
            console.warn('git reset --hard failed during commit recovery:', recoverErr),
          );
          await restoreBranch();
          throw new Error(`Commit failed: ${failedOutput(e) || gitErrorText(e)}`);
        }
      } else {
        // A base that moved on since the task branched would get a merge commit;
        // replaying the task onto it first keeps the base's history linear.
        // Without a worktree there is nowhere to rebase, so it merges as before,
        // and so does a task with merge commits: a rebase drops them, and with
        // them any fix or conflict resolution made inside one. So does a Docker
        // task with uncommitted changes, which its rebase could not stash.
        let rebased =
          fs.existsSync(checkWorktreePath) &&
          !(await hasMergeCommits(checkWorktreePath, mainBranch)) &&
          !(sandboxedWorktreeOf(checkWorktreePath) && (await hasTrackedChanges(checkWorktreePath)));
        if (rebased) {
          let failed: Awaited<ReturnType<typeof syncWithBaseUnlocked>>;
          try {
            failed = await syncWithBaseUnlocked(checkWorktreePath, mainBranch, 'rebase');
          } catch (e) {
            await restoreBranch();
            throw e;
          }
          // Replaying commit by commit can conflict where the branches agree
          // overall, which is all the Finish dialog's conflict check tests; the
          // merge commit below then still lands it, or reports real conflicts.
          if (failed?.conflicts.length) rebased = false;
          else if (failed) {
            await restoreBranch();
            throw mergeFailure('Merge', failed.conflicts, failed.error);
          }
        }
        try {
          if (sandboxedRoot) {
            await mergeWithoutStash(
              mergeRoot,
              branchName,
              rebased ? 'ff-only' : 'merge',
              commitEnv,
            );
          } else {
            const args = ['merge', ...(rebased ? ['--ff-only'] : []), '--', branchName];
            // A fast-forward adds no commit to date, only an entry in the reflog.
            await exec('git', args, { cwd: mergeRoot, env: rebased ? undefined : commitEnv });
          }
        } catch (e) {
          const conflicts =
            e instanceof MergeConflictsError ? e.files : await conflictedFiles(mergeRoot);
          // mergeWithoutStash changes nothing when it fails.
          if (!sandboxedRoot)
            await exec('git', ['merge', '--abort'], { cwd: mergeRoot }).catch((recoverErr) =>
              console.warn('git merge --abort failed:', recoverErr),
            );
          await restoreBranch();
          throw mergeFailure('Merge', conflicts, e, await conflictSources(conflicts));
        }
      }

      invalidateDiffBaseCache();

      // The merge has landed: a failed cleanup leaves the worktree behind, it
      // does not undo the merge, and the checkout still goes back below.
      let cleanupWarning: string | undefined;
      if (cleanup) {
        try {
          await removeWorktree(projectRoot, branchName, true, worktreePath);
        } catch (e) {
          console.warn('Worktree cleanup failed after merge:', e);
          cleanupWarning = worktreeCleanupWarning(checkWorktreePath, branchName, e);
        }
      }

      await restoreBranch();

      result = { main_branch: mainBranch, lines_added: linesAdded, lines_removed: linesRemoved };
      warning = cleanupWarning;
    } catch (e) {
      // The merge error alone would leave the user unaware their changes sit in a stash.
      const kept = [await putBack(), await putBoardBack()].filter(Boolean).join(' ');
      if (kept) throw new Error(`${e instanceof Error ? e.message : String(e)} ${kept}`);
      throw e;
    } finally {
      // After restoreBranch: the changes go back onto the commit they were made on.
      const localWarning = restored ? undefined : await putBack();
      const boardWarning = boardRestored ? undefined : await putBoardBack();
      warning = [warning, localWarning, boardWarning].filter(Boolean).join(' ') || undefined;
    }
    return warning ? { ...result, warning } : result;
  });
}

/** `sources` names the base commits behind the conflicts; see `conflictSourcesNote`. */
function mergeFailure(operation: string, conflicts: string[], e: unknown, sources = ''): Error {
  return new Error(
    conflicts.length
      ? `${operation} stopped on conflicts in ${fileList(conflicts)}; nothing was merged.${sources}`
      : `${operation} failed: ${gitErrorText(e)}`,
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

/**
 * Brings the base branch into the task branch, by rebase or by merge commit.
 * Uncommitted changes are stashed and put back, unless the base changed the
 * same files. A failure is aborted, so the worktree is never left mid-operation.
 */
async function syncWithBase(
  worktreePath: string,
  baseBranch: string | undefined,
  requested: 'rebase' | 'merge',
  /** What a rebase does about merge commits the task holds: refuse, or merge instead. */
  ifMerged: 'refuse' | 'merge' = 'refuse',
): Promise<void> {
  const lockKey = await detectRepoLockKey(worktreePath).catch(() => worktreePath);

  return withWorktreeLock(lockKey, async () => {
    const mainBranch = baseBranch ?? (await detectMainBranch(worktreePath));
    let operation = requested;
    if (operation === 'rebase' && (await hasMergeCommits(worktreePath, mainBranch))) {
      if (ifMerged === 'refuse')
        throw new Error(
          `This branch has merge commits, which a rebase would drop along with any change made in them. Merge ${mainBranch} in instead.`,
        );
      operation = 'merge';
    }
    const failed = await syncWithBaseUnlocked(worktreePath, mainBranch, operation);
    if (!failed) return;
    const label = operation === 'merge' ? 'Merge' : 'Rebase';
    const sources = await conflictSourcesNote(
      worktreePath,
      { mainBranch, branch: 'HEAD' },
      failed.conflicts,
    );
    throw new Error(
      failed.conflicts.length
        ? `${label} stopped on conflicts in ${fileList(failed.conflicts)} and was undone; the branch is unchanged.${sources}`
        : `${label} failed: ${gitErrorText(failed.error)}`,
    );
  });
}

/** Whether tracked files in `cwd` have uncommitted changes, staged or not. */
async function hasTrackedChanges(cwd: string): Promise<boolean> {
  const { stdout } = await exec(
    'git',
    ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=no'],
    { cwd },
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
 * `syncWithBase` for callers that already hold the repo's worktree lock.
 * Returns an aborted operation's failure, so each caller can word it.
 */
async function syncWithBaseUnlocked(
  worktreePath: string,
  mainBranch: string,
  operation: 'rebase' | 'merge',
): Promise<{ conflicts: string[]; error: unknown } | null> {
  // Its own would fail on it, and the abort after that would end the one the agent has open.
  if (await operationInProgress(worktreePath))
    throw new Error('Finish or abort the Git operation in progress in the worktree first.');
  return withoutPreamble(worktreePath, () => bringBaseIn(worktreePath, mainBranch, operation));
}

async function bringBaseIn(
  worktreePath: string,
  mainBranch: string,
  operation: 'rebase' | 'merge',
): Promise<{ conflicts: string[]; error: unknown } | null> {
  // Otherwise the autostash would come back with conflict markers in them.
  const { overlap, porcelain } = await uncommittedOverlap(worktreePath, 'HEAD', mainBranch);
  if (overlap.length)
    throw new Error(
      `Commit or stash your changes to ${fileList(overlap)} first: ${mainBranch} changed them too.`,
    );
  if (sandboxedWorktreeOf(worktreePath)) {
    return syncWithoutStash(worktreePath, mainBranch, operation, porcelain);
  }
  const merging = operation === 'merge';
  const env = merging ? await taskCommitTimeEnv(worktreePath, 'HEAD', mainBranch) : undefined;
  // With this option git re-creates the commits even when the branch is up to
  // date, which would give commits that are already pushed new ids. Without
  // --merge it ignores the option where rebase.backend is set to apply.
  const keepTimes =
    !merging && (await keepsCommitTimes()) && !(await isAncestor(worktreePath, mainBranch, 'HEAD'));
  const args = merging
    ? ['merge', '--no-edit', '--autostash', mainBranch]
    : [
        'rebase',
        ...(keepTimes ? ['--merge', '--committer-date-is-author-date'] : []),
        '--autostash',
        mainBranch,
      ];
  try {
    await exec('git', args, { cwd: worktreePath, env });
  } catch (e) {
    const conflicts = await conflictedFiles(worktreePath);
    // --abort also puts the autostash back.
    await exec('git', [operation, '--abort'], { cwd: worktreePath }).catch((recoverErr) =>
      console.warn(`git ${operation} --abort failed:`, recoverErr),
    );
    return { conflicts, error: e };
  }
  invalidateDiffBaseCache();
  return null;
}

/**
 * `syncWithBaseUnlocked` in a worktree a Docker agent could write, where git
 * must neither stash nor run `git rebase` (see sandboxed-git-ops.ts). Either
 * way the result is made from the commits and changes nothing on failure. A
 * merge leaves uncommitted changes in place, which the overlap check lets it;
 * a rebase needs a clean checkout, so it asks for one.
 */
async function syncWithoutStash(
  worktreePath: string,
  mainBranch: string,
  operation: 'rebase' | 'merge',
  porcelain: string,
): Promise<{ conflicts: string[]; error: unknown } | null> {
  if (operation === 'merge') {
    try {
      const env = await taskCommitTimeEnv(worktreePath, 'HEAD', mainBranch);
      await mergeWithoutStash(worktreePath, mainBranch, 'merge', env);
    } catch (e) {
      return { conflicts: e instanceof MergeConflictsError ? e.files : [], error: e };
    }
    invalidateDiffBaseCache();
    return null;
  }
  const tracked = statusPaths(
    porcelain.split('\n').filter((line) => line.trim() && !line.startsWith('??')),
  );
  if (tracked.length)
    throw new Error(
      `Commit or discard your changes to ${fileList(tracked)} before rebasing, or merge ` +
        `${mainBranch} in instead: Parallel Code doesn't stash a Docker task's changes, as ` +
        'stashing could run code its agent planted.',
    );
  try {
    await rebaseWithoutTodo(worktreePath, mainBranch);
  } catch (e) {
    return { conflicts: e instanceof MergeConflictsError ? e.files : [], error: e };
  }
  invalidateDiffBaseCache();
  return null;
}

/**
 * Points the base branch at its upstream, dropping local commits the
 * upstream lacks; for a base whose local work already landed upstream in
 * another form. Refuses when the base moved since `expectedHead` was read.
 * Uses `reset --keep` in the base's checkout, so uncommitted changes and
 * untracked files survive or the reset stops. Resolves to the old commit.
 */
export async function resetBaseToUpstream(
  projectRoot: string,
  mainBranch: string,
  expectedHead: string,
): Promise<string> {
  const lockKey = await detectRepoLockKey(projectRoot).catch(() => projectRoot);
  return withWorktreeLock(lockKey, async () => {
    const upstream = await upstreamOf(projectRoot, mainBranch);
    if (!upstream) throw new Error(`${mainBranch} does not track a remote branch.`);
    const { stdout } = await exec('git', ['rev-parse', `refs/heads/${mainBranch}`], {
      cwd: projectRoot,
    });
    const head = stdout.trim();
    if (head !== expectedHead)
      throw new Error(`${mainBranch} changed since it was checked. Review it again first.`);
    const checkout = await getBranchWorktreePath(projectRoot, mainBranch);
    try {
      // `branch -f` itself refuses a branch another worktree is rebasing.
      await (checkout
        ? exec('git', ['reset', '--keep', upstream], { cwd: checkout.path })
        : exec('git', ['branch', '-f', mainBranch, upstream], { cwd: projectRoot }));
    } catch (e) {
      throw new Error(`Could not reset ${mainBranch} to ${upstream}: ${gitErrorText(e)}`);
    }
    invalidateDiffBaseCache();
    return head;
  });
}

/**
 * Replays the task onto its base. A task that holds merge commits is refused,
 * since a rebase drops them; `mergeIfMerged` merges the base in instead.
 */
export function rebaseTask(
  worktreePath: string,
  baseBranch?: string,
  opts?: { mergeIfMerged?: boolean },
): Promise<void> {
  return syncWithBase(worktreePath, baseBranch, 'rebase', opts?.mergeIfMerged ? 'merge' : 'refuse');
}

/** Like `rebaseTask`, but keeps the branch history and adds a merge commit. */
export function mergeBaseIntoTask(worktreePath: string, baseBranch?: string): Promise<void> {
  return syncWithBase(worktreePath, baseBranch, 'merge');
}
