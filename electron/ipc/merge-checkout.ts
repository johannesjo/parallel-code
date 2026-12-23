// The checkout a merge works in. What is in the merge's way there is set aside,
// and put back when the merge has ended, or at the next start when the app did
// not get that far: merge-journal.ts knows what is out of place in the meantime.

import fs from 'fs';
import { errMessage, warn as logWarn } from '../log.js';
import { getCurrentBranchName } from './git-diff-base.js';
import {
  dropLeftLocks,
  exec,
  gitErrorText,
  type GitStep,
  GitStoppedError,
  MAX_BUFFER,
  NO_HOOKS,
  OPERATION_SETTING,
  runGit,
  stopProcessGroup,
} from './git-exec.js';
import { mergeCommits, resolveCommit } from './git-merge-tree.js';
import {
  autostashOf,
  changedFiles,
  changesInStash,
  endOperation,
  filesIn,
  filesUnlike,
  gitDirFile,
  gitDirFiles,
  gitNames,
  headRef,
  isRebasing,
  REBASE_DIR,
  restoreFiles,
  restoreLeftBehind,
  undoOperation,
  unstash,
} from './git-undo.js';
import { withRepoLock } from './git-worktree.js';
import { KANBAN_FILE } from './kanban.js';
import { putBoardBack, setBoardAside, takeBoard } from './merge-board.js';
import {
  type GitProgress,
  isUnfinished,
  newMerge,
  noteMerge,
  openMergeJournal,
  settleMerge,
  type UnfinishedMerge,
  unfinishedMergesIn,
} from './merge-journal.js';
import { sandboxedWorktreeOf } from './sandboxed-worktrees.js';

// --- Branch ---

/** `git checkout` arguments that return to the current HEAD: its branch, or its commit when detached. */
export async function checkoutArgsForHead(cwd: string): Promise<string[] | undefined> {
  const branch = await getCurrentBranchName(cwd).catch(() => null);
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

/**
 * Switches a checkout without uncommitted changes, `keep` lists its untracked
 * files, to `target`. Rejects when it is not there afterwards, or when the
 * switch was stopped, wherever that left it.
 */
export async function switchTo(
  cwd: string,
  target: readonly string[],
  {
    hooks = true,
    keep = [],
    ...step
  }: GitStep & { hooks?: boolean; keep?: readonly string[] } = {},
): Promise<void> {
  try {
    await runGit([...(hooks ? [] : NO_HOOKS), 'checkout', ...target], { cwd, ...step });
  } catch (err) {
    const there = await isAt(cwd, target);
    if (err instanceof GitStoppedError) {
      if (!there) {
        const written = await filesIn(cwd, ['HEAD', target[target.length - 1]]);
        await restoreFiles(
          cwd,
          written.filter((file) => !keep.includes(file)),
        );
      }
      throw err;
    }
    if (!there) throw err;
    // Git passes a post-checkout hook's failure off as its own, but it has switched by then.
    logWarn('git', 'post-checkout hook failed', { cwd, err: gitErrorText(err) });
  }
}

// --- The merge as a whole ---

/**
 * What an earlier merge could not put back, such as a board it could not
 * write, goes back before the next one. Resolves to what became of it.
 */
async function finishEarlier(folder: string): Promise<string[]> {
  const outcomes: string[] = [];
  for (const merge of unfinishedMergesIn(folder)) {
    const outcome = await recoverMerge(merge);
    if (outcome) outcomes.push(outcome);
  }
  if (unfinishedMergesIn(folder).length > 0)
    throw new Error(
      [`An earlier merge in ${folder} could not put everything back yet.`, ...outcomes].join(' '),
    );
  return outcomes;
}

/**
 * Begins a merge in the checkout `root`. From here on the app edits the board
 * without touching its file, so that no card moves under the merge. Has to end
 * in `putBack`. `notes` says what became of an earlier merge there.
 */
export async function beginMerge(
  root: string,
  branch: string,
  base: string,
): Promise<{ merge: UnfinishedMerge; notes: string[] }> {
  const notes = await finishEarlier(root);
  const merge = newMerge({ kind: 'merge', root, branch, base });
  takeBoard(merge);
  return { merge, notes };
}

/** Begins an update of the task's branch in `worktree` from its base. Has to end in `settleMerge`. */
export async function beginUpdate(worktree: string, base: string): Promise<UnfinishedMerge> {
  await finishEarlier(worktree);
  const branch = (await checkoutArgsForHead(worktree)) ?? ['HEAD'];
  return newMerge({ kind: 'update', root: worktree, branch: describeTarget(branch), base });
}

/**
 * Moves what would be in the merge's way out of the checkout: unstaged edits to
 * the board, and with `changes` the other tracked changes. Untracked files
 * stay: neither the merge nor its recovery removes them.
 */
export async function setAside(
  merge: UnfinishedMerge,
  { porcelain, changes, returnTo }: { porcelain: string; changes: boolean; returnTo?: string[] },
): Promise<void> {
  const { root, branch, startedAt } = merge;
  const stash = changes ? `Parallel Code: set aside to merge ${branch} (${startedAt})` : undefined;
  if (stash || returnTo) noteMerge(merge, { stash, returnTo });
  await setBoardAside(merge, porcelain);
  if (stash) await runGit(['stash', 'push', '-m', stash], { cwd: root });
}

/**
 * Notes that git is about to merge `other` into what `cwd` has checked out, or
 * to rebase that onto it; `prepares` when the merge itself comes later.
 */
export async function noteProgress(
  merge: UnfinishedMerge,
  kind: GitProgress['kind'],
  cwd: string,
  other: string,
  { prepares = false } = {},
): Promise<GitProgress> {
  const args = ['rev-parse', 'HEAD', `${other}^{commit}`, '--symbolic-full-name', 'HEAD'];
  const { stdout } = await exec('git', args, { cwd });
  const [head = '', otherId = '', ref = ''] = stdout.split('\n');
  const progress = { kind, cwd, ref, head, other: otherId, prepares };
  noteMerge(merge, { progress });
  return progress;
}

/**
 * Notes the uncommitted changes git has set aside for what was noted last. Has
 * to come before that is undone or ended: git then moves them to the stash
 * list, under a name that tells nobody whose they are.
 */
export async function noteAutostash(
  merge: UnfinishedMerge,
  progress: GitProgress,
): Promise<GitProgress> {
  try {
    const autostash = await autostashOf(progress.cwd, progress.kind);
    if (!autostash) return progress;
    const noted = { ...progress, autostash };
    noteMerge(merge, { progress: noted });
    return noted;
  } catch (err) {
    // Undoing goes on: it puts them back itself, unless the app stops right then.
    logWarn('git', 'could not note what git set aside', { err: gitErrorText(err) });
    return progress;
  }
}

/**
 * Whether git had done what was noted last, though it was stopped. A rebase
 * moves the branch at its end too; after that both only run hooks, and put
 * back what they had set aside.
 */
export async function hasLanded({ progress }: UnfinishedMerge): Promise<boolean> {
  if (!progress) return false;
  const now = await resolveCommit(progress.cwd, progress.ref);
  return now !== null && now !== progress.head;
}

/** The tree with what git writes to the checkout for a merge, conflicts included. */
async function mergedTree(
  { kind, branch, base }: UnfinishedMerge,
  { cwd, head, other }: GitProgress,
): Promise<string | undefined> {
  const name = kind === 'merge' ? branch : base;
  // Git marks conflicts with the names it was given.
  const named = !sandboxedWorktreeOf(cwd) && (await resolveCommit(cwd, name)) === other;
  const merged = await mergeCommits(cwd, head, other, named ? ['HEAD', name] : undefined);
  return merged.kind === 'unknown' ? undefined : merged.tree;
}

/** The files git may write to the checkout for what was noted last. */
export async function writtenFiles(merge: UnfinishedMerge): Promise<string[]> {
  const { progress } = merge;
  if (!progress) return [];
  const { kind, cwd, head, other } = progress;
  // A rebase starts from the base's files, and then makes those of the commits it replays.
  if (kind === 'rebase') return filesIn(cwd, [other, head]);
  const tree = await mergedTree(merge, progress);
  return filesIn(cwd, tree ? [head, tree] : [`${head}...${other}`]);
}

/**
 * Ends a merge: the checkout returns to what was checked out, unless `stay`
 * says to leave it, with its uncommitted changes and the board's edits.
 * Resolves to what the user has to know of it.
 */
export async function putBack(
  merge: UnfinishedMerge,
  { stay = false, ...step }: GitStep & { hooks?: boolean; stay?: boolean } = {},
): Promise<string[]> {
  const { root, returnTo, stash } = merge;
  const notes: (string | undefined)[] = [];
  let elsewhere = false;
  if (returnTo) {
    if (!stay && !(await isAt(root, returnTo)))
      await switchTo(root, returnTo, step)
        // Stopped, wherever that was: without hooks there is nothing left to wait for.
        .catch(() => switchTo(root, returnTo, { hooks: false }))
        .catch((err: unknown) =>
          notes.push(
            `${root} could not be switched back to ${describeTarget(returnTo)}: ${gitErrorText(err)}.`,
          ),
        );
    elsewhere = !(await isAt(root, returnTo));
  }
  // On another commit than they were made on, the changes would land on the wrong branch.
  if (stash)
    notes.push(
      elsewhere
        ? changesInStash(root, stash)
        : await unstash(root, { message: stash }, { staged: true }),
    );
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
  for (const merge of merges) if (merge.kind === 'merge') takeBoard(merge);
  return merges;
}

/**
 * Stops the git command that outlived a crash of the app. Waiting for a slow
 * hook, it would otherwise commit once that ends, with whatever is staged by
 * then. On Windows it is killed with the app; see `dropLeftLocks`.
 */
async function stopLeftBehind({ id }: UnfinishedMerge): Promise<void> {
  if (process.platform === 'win32') return;
  try {
    const args = ['-A', '-ww', '-o', 'pgid=', '-o', 'args='];
    const { stdout } = await exec('ps', args, { maxBuffer: MAX_BUFFER });
    for (const line of stdout.split('\n')) {
      const [, group, command] = /^\s*(\d+)\s+(.*)$/.exec(line) ?? [];
      if (group && command.includes(`${OPERATION_SETTING}=${id}`))
        await stopProcessGroup(Number(group));
    }
  } catch (err) {
    logWarn('git', 'could not look for a git command left behind', { err: errMessage(err) });
  }
}

/** Whether what git left in the checkout is of what was noted. Someone may have begun something else there. */
async function isLeftOf({ kind, cwd, ref, other }: GitProgress): Promise<boolean> {
  if (kind === 'rebase' && !sandboxedWorktreeOf(cwd)) {
    const onto = await gitDirFile(cwd, `${REBASE_DIR}/onto`);
    return onto === other || (!onto && (await gitDirFiles(cwd, [REBASE_DIR])).length > 0);
  }
  const merging = await gitDirFile(cwd, 'MERGE_HEAD');
  return (await headRef(cwd)) === ref && (!merging || merging === other);
}

/**
 * Takes what git left halfway out of the checkout. What may be someone's work
 * goes to a stash, or stays. Resolves to whether git had finished after all.
 */
async function settleProgress(merge: UnfinishedMerge, notes: string[]): Promise<boolean> {
  if (!merge.progress || !fs.existsSync(merge.progress.cwd)) return false;
  const { kind, cwd, ref, head, other } = merge.progress;
  const landed = await hasLanded(merge);
  const add = (note: string | undefined) => {
    if (note) notes.push(note);
  };
  // The app was undoing it already, and git may have made it a stash by then.
  if (merge.progress.autostash) add(await unstash(cwd, { sha: merge.progress.autostash }));
  if (!(await isLeftOf(merge.progress))) return landed;
  const progress = await noteAutostash(merge, merge.progress);
  if (landed) {
    add(await endOperation(cwd, kind, ref));
    return true;
  }
  const rebasing = await isRebasing(cwd);
  const tree = await (rebasing ? gitDirFile(cwd, 'AUTO_MERGE') : mergedTree(merge, progress));
  // Every version of a file that git has at some point of it.
  const trees = [head, other, tree, progress.autostash];
  const written = await writtenFiles(merge);
  // Stopped for a conflict, that may have been resolved and staged. Else git has staged what is.
  const waiting = !rebasing || (await gitDirFile(cwd, `${REBASE_DIR}/stopped-sha`)) !== undefined;
  const changed = (await changedFiles(cwd)).filter(({ state, file }) =>
    state === '??' ? written.includes(file) : waiting || state[1] !== ' ',
  );
  const theirs = await filesUnlike(
    cwd,
    trees,
    changed.map(({ file }) => file),
  );
  if (theirs.length > 0) {
    if (rebasing) {
      add(
        `The rebase of “${merge.branch}” onto ${merge.base} is unfinished in ${cwd}; \`git rebase --abort\` there undoes it.`,
      );
      return false;
    }
    // Whichever it has got to: it notes the tree when it has written that.
    const begun =
      (tree !== undefined && (await gitDirFile(cwd, 'AUTO_MERGE')) === tree) ||
      (await gitDirFile(cwd, 'MERGE_HEAD')) === other ||
      (await gitDirFile(cwd, 'SQUASH_MSG'))?.includes(other);
    if (kind === 'merge' && begun) {
      const name = `Parallel Code: unfinished merge of ${merge.branch} (${merge.startedAt})`;
      add(await undoOperation(cwd, kind, name));
      add(`What had changed in ${cwd} by then is saved in the stash “${name}”.`);
      return false;
    }
  }
  await restoreLeftBehind(cwd, trees, written);
  add(await (theirs.length > 0 ? endOperation(cwd, kind, ref) : undoOperation(cwd, kind)));
  return false;
}

/**
 * Puts back what a merge left when the app stopped in the middle of it, and
 * says what became of it. Null when its folder is missing: a project may be on
 * a drive that is not connected, so its record waits for the next start. The
 * caller holds the repository's lock.
 */
async function recoverMerge(merge: UnfinishedMerge): Promise<string | null> {
  const { kind, root, branch, base, returnTo, stash, board } = merge;
  if (!fs.existsSync(root)) {
    if (kind === 'update') settleMerge(merge);
    return null;
  }
  const notes: string[] = [];
  let landed = false;
  try {
    await stopLeftBehind(merge);
    const refs = ['refs/stash', ...(merge.progress ? [merge.progress.ref] : [])];
    for (const dir of new Set([root, merge.progress?.cwd ?? root]))
      if (fs.existsSync(dir)) await dropLeftLocks(dir, Date.parse(merge.startedAt), refs);
    landed = (await settleProgress(merge, notes)) && merge.progress?.prepares === false;
    if (returnTo && ((await isAt(root, returnTo)) || (await isAt(root, [base])))) {
      // Git may have been killed while it switched, there or back.
      const both = [base, returnTo[returnTo.length - 1]];
      await restoreLeftBehind(root, both, await filesIn(root, both));
    }
  } catch (err) {
    notes.push(
      `What Git left unfinished in ${merge.progress?.cwd ?? root} could not be undone: ${gitErrorText(err)}.`,
    );
  }
  let stay = false;
  if (returnTo && !(await isAt(root, returnTo))) {
    const changed = await gitNames(root, ['diff', '--name-only', '-z', 'HEAD']).catch(() => ['?']);
    // Anywhere but on the base, someone has switched it since.
    stay = changed.length > 0 || !(await isAt(root, [base]));
    if (stay && (await isAt(root, [base])))
      notes.push(
        `${root} is still on ${base}, as it has uncommitted changes there now. Before the merge it was on ${describeTarget(returnTo)}.`,
      );
  }
  const left = await putBack(merge, { hooks: false, stay });
  notes.push(...left);
  if (notes.length === 0 && (returnTo || stash || board))
    notes.push(`Your branch and uncommitted changes in ${root} are back in place.`);
  const what = kind === 'merge' ? `merged into ${base}` : `updated from ${base}`;
  return [`“${branch}” ${landed ? 'had been' : 'was not'} ${what}.`, ...notes].join(' ');
}

/** Puts back what the last run left unfinished. Resolves to what became of each merge. */
export async function recoverMerges(merges: UnfinishedMerge[]): Promise<string[]> {
  const outcomes = await Promise.all(
    merges.map((merge) =>
      withRepoLock(merge.root, () => (isUnfinished(merge) ? recoverMerge(merge) : null)),
    ),
  );
  return outcomes.filter((outcome) => outcome !== null);
}
