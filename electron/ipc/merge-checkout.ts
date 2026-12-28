// The checkout a merge works in. What is in the merge's way there is set aside,
// and put back when the merge has ended, or at the next start when the app did
// not get that far: merge-journal.ts knows what is out of place in the meantime.

import fs from 'fs';
import path from 'path';
import { errMessage, warn as logWarn } from '../log.js';
import { fileList } from '../shared/file-list.js';
import { detectRepoLockKey } from './git-diff-base.js';
import {
  dropDriverFiles,
  dropLeftLocks,
  exec,
  gitErrorSentence,
  gitErrorText,
  type GitStep,
  GitStoppedError,
  inOperation,
  MAX_BUFFER,
  NO_HOOKS,
  operationSetting,
  runGit,
  stopProcessGroup,
} from './git-exec.js';
import { resolveCommit } from './git-merge-tree.js';
import { gitOperation } from './git-operations.js';
import {
  type ChangedFile,
  changedFiles,
  type CutOff,
  cutOff,
  filesApplied,
  filesIn,
  filesOfStash,
  filesUnlike,
  gitDirFiles,
  headRef,
  hiddenEdits,
  inPlaceOf,
  isFolder,
  isGarbled,
  isOneNeverClean,
  isStaged,
  leaveStashed,
  leftAutostash,
  listAutostash,
  operationInProgress,
  REBASE_DIR,
  restoreFiles,
  restoreLeftBehind,
  stashNamed,
  unstash,
} from './git-undo.js';
import { parseWorktreeList } from './git-worktree.js';
import { endSkip, skipFiles } from './hidden-edits.js';
import { requireNoneIgnored } from './ignored-files.js';
import { KANBAN_FILE } from './kanban.js';
import { putBoardBack, setBoardAside, takeBoard } from './merge-board.js';
import {
  type GitProgress,
  isUnfinished,
  newMerge,
  noteMerge,
  onlySkips,
  openMergeJournal,
  settleMerge,
  tryToNote,
  type UnfinishedMerge,
  unfinishedMergesIn,
} from './merge-journal.js';
import {
  cutOffByCrash,
  keepAlike,
  noteAlike,
  notUndone,
  saveEdits,
  saveNewer,
  settleProgress,
} from './merge-undo.js';
import type { HoldCheckout } from './repo-lock.js';
import { isAncestor } from './sandboxed-git-ops.js';
import { realOrResolved, sandboxedWorktreeOf } from './sandboxed-worktrees.js';

// --- Branch ---

/** `git checkout` arguments that return to the current HEAD: its branch, or its commit when detached. */
export async function checkoutArgsForHead(cwd: string): Promise<string[] | undefined> {
  const branch = /^refs\/heads\/(.+)$/.exec(await headRef(cwd).catch(() => ''))?.[1];
  if (branch) return [branch];
  const commit = await resolveCommit(cwd, 'HEAD');
  return commit ? ['--detach', commit] : undefined;
}

async function isAt(cwd: string, target: readonly string[]): Promise<boolean> {
  return (await checkoutArgsForHead(cwd))?.join(' ') === target.join(' ');
}

function describeTarget([first, commit]: readonly string[]): string {
  return commit ? `commit ${commit.slice(0, 7)}` : first;
}

/** What a checkout is on, in words. */
export async function describeHead(cwd: string): Promise<string> {
  return describeTarget((await checkoutArgsForHead(cwd)) ?? ['HEAD']);
}

/** The revision that `git checkout` goes to with these arguments. */
function revisionOf([first, commit]: readonly string[]): string {
  return commit ?? `refs/heads/${first}`;
}

/** Puts files back to HEAD that git had written to move the checkout to `to` when it `ended`. */
async function undoMove(
  cwd: string,
  to: string,
  ended: CutOff | undefined,
  /** Files with changes that were there before. */
  changed: readonly string[] = [],
): Promise<void> {
  const versions = ['HEAD', to];
  const files = await filesIn(cwd, versions);
  await restoreLeftBehind(
    cwd,
    versions,
    files.filter((file) => !changed.includes(file)),
    ended,
  );
}

/**
 * Runs a git command that moves a checkout to the revision `to`. When it fails,
 * or is stopped halfway, the files that it had written by then go back.
 * Uncommitted changes stay in any case.
 */
export async function moveCheckout(
  args: string[],
  { cwd, to, signal }: GitStep & { cwd: string; to: string },
): Promise<void> {
  const changed = (await changedFiles(cwd)).map(({ file }) => file);
  try {
    await runGit(args, { cwd, signal });
  } catch (err) {
    await undoMove(cwd, to, cutOff(err), changed).catch((undoErr: unknown) =>
      logWarn('git', 'could not undo a move of the checkout', { cwd, err: gitErrorText(undoErr) }),
    );
    throw err;
  }
}

/** Switches a checkout to `target`. Rejects when it is not there afterwards, or when it was stopped. */
export async function switchTo(
  cwd: string,
  target: readonly string[],
  { hooks = true, signal }: GitStep & { hooks?: boolean } = {},
): Promise<void> {
  // Git would take submodules along if `submodule.recurse` says so. It ignores files in them, too.
  // Without the `--`, it may take a branch's name for that of a file, and undo the edits to it.
  const checkout = ['checkout', '--no-recurse-submodules', ...target, '--'];
  const args = [...(hooks ? [] : NO_HOOKS), ...checkout];
  try {
    await moveCheckout(args, { cwd, to: revisionOf(target), signal });
  } catch (err) {
    if (err instanceof GitStoppedError || !(await isAt(cwd, target))) throw err;
    // Git passes a post-checkout hook's failure off as its own, but it has switched by then.
    logWarn('git', 'post-checkout hook failed', { cwd, err: gitErrorText(err) });
  }
}

/** `git checkout` arguments that go back to where a merge or rebase has begun. */
const beganOn = ({ ref, head }: GitProgress): string[] =>
  ref === 'HEAD' ? ['--detach', head] : [ref.replace(/^refs\/heads\//, '')];

/**
 * Whether git has ended a rebase itself but is on the base by then, as it does before 2.36 when a
 * post-checkout hook fails.
 */
async function isLeftOnBase({ kind, cwd, ref, head, other }: GitProgress): Promise<boolean> {
  if (kind !== 'rebase') return false;
  if ((await gitDirFiles(cwd, [REBASE_DIR, 'MERGE_HEAD'])).length > 0) return false;
  if ((await headRef(cwd)) !== 'HEAD' || (await resolveCommit(cwd, 'HEAD')) !== other) return false;
  // Someone may also have checked it out, while a hook ran that then kept git from beginning.
  const lastMove = ['log', '--no-show-signature', '-g', '-1', '--format=%gs', 'HEAD', '--'];
  const { stdout } = await exec('git', lastMove, { cwd });
  if (stdout.trim() && !stdout.startsWith('rebase')) return false;
  // On no branch before either, this may be where it was to go.
  return ref !== 'HEAD' || !(await isAncestor(cwd, head, other));
}

/**
 * Returns from the base to the branch if git has left the checkout there. Resolves to whether it
 * has. The changes that git had set aside, which `findAutostash` looks for, are then on the stash
 * list, even if git had put them back on the base: some may have been no change there. What someone
 * has done meanwhile is noted as set aside, for `settleProgress` to put back, or stays in a stash
 * that `notes` names where that is to the same files.
 */
export async function returnFromBase(
  merge: UnfinishedMerge,
  progress: GitProgress,
  findAutostash: () => Promise<string | undefined>,
  notes: string[],
): Promise<boolean> {
  if (!(await isLeftOnBase(progress))) return false;
  const { cwd, head, other, untracked } = progress;
  const autostash = await findAutostash();
  // With `core.ignoreStat`, git also hides what it has put back.
  const hidden = await hiddenEdits(cwd);
  if (hidden.length > 0) throw new Error(`it is on the base, with edits to ${fileList(hidden)}`);
  if (autostash) await listAutostash(cwd, autostash);
  const differ = new Set(await filesIn(cwd, [other, head]));
  const changed = await changedFiles(cwd);
  // As late as possible: someone may be at work on them.
  const gits = autostash ? (await filesApplied(cwd, autostash)).same : new Set();
  const inTheWay = (file: string) => differ.has(file) && !untracked?.includes(file);
  const files = changed
    .filter(({ file, state }) => state !== '??' || gits.has(file) || inTheWay(file))
    .filter(({ submodule }) => !submodule)
    .map(({ file }) => file);
  const others = files.filter((file) => !gits.has(file));
  const unlike = await filesUnlike(cwd, [other], others);
  // Git has also deleted some, and a conflict leaves others as they are on the base.
  const edited = autostash ? unlike : [...new Set([...others, ...unlike])];
  if (edited.length > 0) {
    const { sha, note } = await saveEdits(merge, progress, edited);
    const own = new Set(autostash ? await filesOfStash(cwd, autostash) : []);
    if (edited.some((file) => own.has(file))) notes.push(note);
    else noteMerge(merge, { progress: { ...progress, autostash: sha } });
  }
  await restoreFiles(cwd, [...files, ...edited]);
  await switchTo(cwd, beganOn(progress), { hooks: false });
  return true;
}

/**
 * Adds to `notes` what git has left where it ended by itself after the app had stopped. Someone
 * may be at work on that by now, so it stays.
 */
async function noteLeftByGit(
  { base, startedAt }: UnfinishedMerge,
  progress: GitProgress,
  notes: string[],
): Promise<void> {
  const { cwd, head, ref } = progress;
  if (sandboxedWorktreeOf(cwd)) return;
  try {
    if (await isLeftOnBase(progress)) {
      // Git switches from no conflict. What it has in one is in a stash.
      const inConflict = (await changedFiles(cwd)).some(({ unmerged }) => unmerged);
      const before = inConflict ? '`git reset --merge` and then ' : '';
      notes.push(
        `Git left ${cwd} on the last commit of ${base}, on no branch. There, ${before}` +
          `\`git checkout ${beganOn(progress).join(' ')}\` returns to where it was.`,
      );
    }
    const left = await leftAutostash(cwd, head, ref, Date.parse(startedAt));
    const note = left && (await leaveStashed(cwd, { sha: left }));
    if (note && !notes.includes(note)) notes.push(note);
  } catch (err) {
    logWarn('git', 'could not see what git has left', { cwd, err: gitErrorText(err) });
  }
}

// --- The merge as a whole ---

/**
 * What an earlier merge could not put back, such as a board it could not
 * write, goes back before the next one. Resolves to what became of it.
 */
async function finishEarlier(folder: string, hold: HoldCheckout): Promise<string[]> {
  const outcomes: string[] = [];
  for (const merge of unfinishedMergesIn(folder)) {
    const outcome = await inOperation(merge.id, () => recoverMerge(merge, hold));
    if (outcome) outcomes.push(outcome);
  }
  // Edits in files that git skips are safe from the next merge as well.
  if (!unfinishedMergesIn(folder).every(onlySkips))
    throw new Error(
      [`An earlier merge in ${folder} could not put everything back yet.`, ...outcomes].join(' '),
    );
  return outcomes;
}

/**
 * Begins a merge in the checkout `root` of what the task has in `worktree`. From
 * here on the app edits the board without touching its file, so that no card
 * moves under the merge. Has to end in `putBack`. `notes` says what became of an
 * earlier merge in either.
 */
export async function beginMerge(
  { root, worktree }: { root: string; worktree: string },
  branch: string,
  base: string,
  hold: HoldCheckout,
): Promise<{ merge: UnfinishedMerge; notes: string[] }> {
  await hold(root);
  const notes = [...(await finishEarlier(worktree, hold)), ...(await finishEarlier(root, hold))];
  const repo = await detectRepoLockKey(root);
  const merge = newMerge({ kind: 'merge', root, repo, branch, base });
  takeBoard(merge);
  return { merge, notes };
}

/** Begins an update of the task's branch in `worktree` from its base. Has to end in `settleMerge`. */
export async function beginUpdate(
  worktree: string,
  base: string,
  hold: HoldCheckout,
): Promise<{ update: UnfinishedMerge; notes: string[] }> {
  const notes = await finishEarlier(worktree, hold);
  const branch = await describeHead(worktree);
  const repo = await detectRepoLockKey(worktree);
  return { update: newMerge({ kind: 'update', root: worktree, repo, branch, base }), notes };
}

/** When the checkout was last switched: git writes to HEAD at the very end of it. */
async function lastSwitch(cwd: string): Promise<number | undefined> {
  const [file] = await gitDirFiles(cwd, ['HEAD']);
  return file ? (await fs.promises.stat(file)).mtimeMs : undefined;
}

/** `switchTo` between the base and what was checked out, noted as a crash may leave it halfway. */
async function switchFor(
  merge: UnfinishedMerge,
  target: readonly string[],
  options: GitStep & { hooks?: boolean },
): Promise<void> {
  tryToNote(merge, { switching: await lastSwitch(merge.root) });
  try {
    await switchTo(merge.root, target, options);
  } finally {
    tryToNote(merge, { switching: undefined });
  }
}

/** Switches the checkout to the base. `putBack` returns to what `setAside` was told. */
export async function switchToBase(merge: UnfinishedMerge, signal: AbortSignal): Promise<void> {
  const { root, base } = merge;
  const tree = await resolveCommit(root, `refs/heads/${base}`);
  if (tree) {
    // Again, as edits to what git is to ignore are set aside by now.
    await requireNoneIgnored(root, 'merge', { operation: 'reset', from: 'HEAD', to: tree, signal });
    // On the way back, git deletes what the other branch does not have.
    await noteAlike(merge, root, tree);
  }
  await switchFor(merge, [base], { signal });
}

/**
 * Moves what would be in the merge's way out of the checkout: unstaged edits to
 * the board, and with `changes` the other tracked changes, but not those to the
 * `hidden` files. Untracked files stay: neither the merge nor its recovery
 * removes them.
 */
export async function setAside(
  merge: UnfinishedMerge,
  {
    porcelain,
    changes,
    hidden,
    returnTo,
    signal,
  }: GitStep & { porcelain: string; changes: boolean; hidden: string[]; returnTo?: string[] },
): Promise<void> {
  const { root, branch, startedAt } = merge;
  const stash = changes ? `Parallel Code: set aside to merge ${branch} (${startedAt})` : undefined;
  if (stash || returnTo) noteMerge(merge, { stash, returnTo });
  await skipFiles(merge, root, hidden);
  await setBoardAside(merge, porcelain, signal);
  if (!stash) return;
  // Every worktree shares the list, and a hook elsewhere (lint-staged) may drop this entry from it.
  const { stdout: copy } = await runGit(['stash', 'create', stash], { cwd: root, signal });
  await runGit(['stash', 'push', '-m', stash], { cwd: root, signal });
  noteMerge(merge, { stashId: (await stashNamed(root, stash)) ?? (copy.trim() || undefined) });
}

/** Whether a stash would have only the last of two versions that someone has made of a file. */
const hasTwoVersions = ({ state }: ChangedFile) => isStaged(state) && state[1] !== '.';

/**
 * Saves what a hook or someone has left meanwhile in files that `putBack` needs: git would not
 * switch back over it, nor put the uncommitted changes back, which are set aside by now. It leaves
 * all of it where a part could not be saved, or where someone has begun something else. Resolves
 * to what the user has to know of it. Never rejects: what became of the merge matters more.
 */
export async function clearTheWay(merge: UnfinishedMerge, landed = false): Promise<string[]> {
  const { root, base, returnTo, stashId } = merge;
  const notes: string[] = [];
  try {
    const needed = new Set([
      ...(returnTo ? await filesIn(root, ['HEAD', revisionOf(returnTo)]) : []),
      ...(stashId ? await filesOfStash(root, stashId) : []),
    ]);
    if (needed.size === 0) return notes;
    const changed = await changedFiles(root);
    let inTheWay = changed.filter(({ file, submodule }) => needed.has(file) && !submodule);
    if (returnTo && inTheWay.length > 0) {
      // Git takes a file that is as it will be there, as when a hook has taken the merge back.
      const others = new Set(await filesIn(root, ['--cached', revisionOf(returnTo)]));
      inTheWay = inTheWay.filter(({ file, state }) => state[1] !== '.' || others.has(file));
    }
    if (inTheWay.length === 0) return notes;
    const files = [...new Set(inTheWay.map(({ file }) => file))];
    const isReplaced = ({ file }: ChangedFile) =>
      isFolder(path.join(root, file)) || inPlaceOf(root, file) !== undefined;
    if (
      changed.some(({ unmerged }) => unmerged) ||
      inTheWay.some((c) => hasTwoVersions(c) || isReplaced(c) || isGarbled(c.file)) ||
      (await operationInProgress(root)) ||
      !((await isAt(root, [base])) || (returnTo && (await isAt(root, returnTo)))) ||
      (await isOneNeverClean(root, files))
    )
      return notes;
    const where = { kind: 'merge' as const, cwd: root, landed };
    const beforeWrite = saveNewer(merge, where, inTheWay, (note) => note && notes.push(note));
    notes.push((await saveEdits(merge, where, files)).note);
    await restoreFiles(root, files, beforeWrite);
  } catch (err) {
    logWarn('git', 'could not clear the way back', { cwd: root, err: gitErrorText(err) });
  }
  return notes;
}

/**
 * Ends a merge: the checkout returns to what was checked out, unless `stay`
 * says to leave it, with its uncommitted changes and the board's edits; git may
 * have `ended` while it set them aside. Resolves to what the user has to know of
 * it.
 */
export async function putBack(
  merge: UnfinishedMerge,
  {
    stay = false,
    ended,
    ...step
  }: GitStep & { hooks?: boolean; stay?: boolean; ended?: CutOff } = {},
): Promise<string[]> {
  const { root, base, returnTo, stash, stashId } = merge;
  const notes: (string | undefined)[] = [];
  if (returnTo && !stay && !(await isAt(root, returnTo)))
    await switchFor(merge, returnTo, step)
      // Stopped, wherever that was: without hooks there is nothing left to wait for.
      .catch(() => switchFor(merge, returnTo, { hooks: false }))
      .catch((err: unknown) =>
        notes.push(
          `${root} could not be switched back to ${describeTarget(returnTo)}: ${gitErrorSentence(err)}`,
        ),
      );
  notes.push(await keepAlike(merge, root, ended));
  if (stash) {
    const changes = { sha: stashId, message: stash };
    const onApplied = () => tryToNote(merge, { stashId: undefined });
    notes.push(
      // Someone may have switched the checkout, and there they would land on the wrong branch.
      await ((await isAt(root, returnTo ?? [base]))
        ? unstash(root, changes, { staged: true, ended, onApplied })
        : leaveStashed(root, changes)),
    );
  }
  notes.push(await endSkip(merge));
  let boardLeft = false;
  try {
    notes.push(await putBoardBack(merge));
  } catch (err) {
    boardLeft = true;
    notes.push(
      `${KANBAN_FILE} in ${root} could not be written: ${errMessage(err)}. Parallel Code keeps ` +
        'its edits, and tries again at the next merge or start.',
    );
  }
  settleMerge(merge, boardLeft);
  return notes.filter((note) => note !== undefined);
}

// --- After a crash ---

/**
 * Opens the journal at startup, and takes over the boards it still has before
 * the app reads or edits any. `recoverMerges` then puts everything back.
 */
export function reopenMerges(journal: string): UnfinishedMerge[] {
  const merges = openMergeJournal(journal);
  for (const merge of merges) if (merge.kind === 'merge' && !onlySkips(merge)) takeBoard(merge);
  return merges;
}

/** Lists the processes of git on Windows as `ps` does elsewhere, but by their own ids. */
const LIST_GIT =
  `Get-CimInstance Win32_Process -Filter "Name='git.exe'" | ` +
  `ForEach-Object { '{0} {1}' -f $_.ProcessId, $_.CommandLine }`;

/**
 * Stops the git commands that outlived a crash of the app. Waiting for a slow
 * hook, one would otherwise commit once that ends, with whatever is staged by
 * then.
 */
async function stopLeftBehind({ id }: UnfinishedMerge): Promise<void> {
  const [command, args] =
    process.platform === 'win32'
      ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', LIST_GIT]]
      : ['ps', ['-A', '-ww', '-o', 'pgid=', '-o', 'args=']];
  try {
    const { stdout } = await exec(command, args, { maxBuffer: MAX_BUFFER, windowsHide: true });
    for (const line of stdout.split(/\r?\n/)) {
      const [, process, shown] = /^\s*(\d+)\s+(.*)$/.exec(line) ?? [];
      if (process && shown.includes(operationSetting(id))) await stopProcessGroup(Number(process));
    }
  } catch (err) {
    logWarn('git', 'could not look for a git command left behind', { err: errMessage(err) });
  }
}

/** Whether tracked files have changed, not counting submodules, or if that cannot be told. */
function hasEdits(cwd: string): Promise<boolean> {
  return changedFiles(cwd).then(
    (changed) => changed.some(({ state, submodule }) => state !== '??' && !submodule),
    () => true,
  );
}

/** Whether git still knows of a worktree, although its folder may be missing. */
async function isListed(repo: string, worktree: string): Promise<boolean> {
  const { stdout } = await exec('git', ['worktree', 'list', '--porcelain'], { cwd: repo });
  const target = realOrResolved(worktree);
  return parseWorktreeList(stdout).some((entry) => realOrResolved(entry.path) === target);
}

/**
 * Puts back what a merge left when the app stopped in the middle of it, and
 * says what became of it. Null when there is nothing to say, or when its folder
 * is missing: it may be on a drive that is not connected, so its record waits
 * for the next start. The caller holds the repository's lock.
 */
async function recoverMerge(merge: UnfinishedMerge, hold: HoldCheckout): Promise<string | null> {
  const { kind, root, repo, branch, base, returnTo, stash, board, progress } = merge;
  const { skipped = [] } = merge;
  if (onlySkips(merge)) {
    for (const { cwd } of skipped) await hold(cwd);
    const said = [await endSkip(merge), ...(merge.saved ?? [])].filter((note) => note);
    settleMerge(merge);
    return said.join(' ') || null;
  }
  if (!fs.existsSync(root)) {
    const isRemoved = fs.existsSync(repo) && !(await isListed(repo, root).catch(() => true));
    if (!isRemoved) return null;
    const note = await endSkip(merge);
    settleMerge(merge);
    return note ?? null;
  }
  try {
    await exec('git', ['rev-parse', '--git-dir'], { cwd: root });
  } catch (err) {
    return (
      `What the ${kind} of “${branch}” left in ${root} is not put back yet, ` +
      `as Git does not work there: ${gitErrorText(err)}`
    );
  }
  // An update that comes first holds the task's worktree only.
  await hold(root);
  for (const { cwd } of skipped) await hold(cwd);
  if (merge.ended) {
    const { saved = [] } = merge;
    return [...saved, ...(await putBack(merge))].join(' ') || null;
  }
  if (progress) await hold(progress.cwd);
  const notes: string[] = [];
  await stopLeftBehind(merge);
  const refs = ['refs/stash', ...(progress ? [progress.ref] : [])];
  const ended = cutOffByCrash(merge, { kind: 'merge', cwd: root }, notes);
  for (const dir of new Set([root, progress?.cwd ?? root, ...skipped.map(({ cwd }) => cwd)])) {
    if (!fs.existsSync(dir)) continue;
    await dropLeftLocks(dir, ended.since, refs);
    await dropDriverFiles(dir, ended.since);
  }
  try {
    // Later, git had got there, or someone has gone elsewhere since.
    if (returnTo && merge.switching && merge.switching === (await lastSwitch(root)))
      await undoMove(root, revisionOf((await isAt(root, [base])) ? returnTo : [base]), ended);
  } catch (err) {
    notes.push(notUndone(root, err));
  }
  const settled = await settleProgress(merge, notes, {
    crashed: true,
    cutOff: progress && cutOffByCrash(merge, progress, notes),
  });
  // Elsewhere, git has nothing to set aside.
  if (progress && (kind === 'update' || progress.prepares))
    await noteLeftByGit(merge, progress, notes);
  // The app may have stopped before it could say so.
  notes.push(...(merge.saved ?? []).filter((note) => !notes.includes(note)));
  const landed = settled && !progress?.prepares;
  let stay = false;
  if (returnTo && !(await isAt(root, returnTo))) {
    // Anywhere but on the base, someone has switched it since.
    const onBase = await isAt(root, [base]);
    stay = !onBase || (await hasEdits(root));
    if (stay && onBase)
      notes.push(
        `${root} is still on ${base}, as it has uncommitted changes there now. Before the merge it was on ${describeTarget(returnTo)}.`,
      );
  }
  notes.push(...(await putBack(merge, { hooks: false, stay, ended })));
  if (notes.length === 0 && (returnTo || stash || board))
    notes.push(`Your branch and uncommitted changes in ${root} are back in place.`);
  const what = kind === 'merge' ? `merged into ${base}` : `updated from ${base}`;
  return [`“${branch}” ${landed ? 'had been' : 'was not'} ${what}.`, ...notes].join(' ');
}

/**
 * Puts back what the last run left unfinished. Resolves to what became of each
 * merge. Quitting the app waits for one that has begun, and leaves those behind
 * it to the next start.
 */
export async function recoverMerges(merges: UnfinishedMerge[]): Promise<string[]> {
  const outcomes = await Promise.all(
    merges.map((merge) =>
      gitOperation(merge.root, null, async (_signal, hold) =>
        isUnfinished(merge) ? inOperation(merge.id, () => recoverMerge(merge, hold)) : null,
      ).catch((err: unknown) => {
        if (err instanceof GitStoppedError) return null;
        throw err;
      }),
    ),
  );
  return outcomes.filter((outcome) => outcome !== null);
}
