// Undoes what git did for a merge when it was stopped, or refused to finish: at
// once, or at the next start when the app did not get that far. What git wrote
// goes. What someone else wrote meanwhile, such as an agent, an editor or a
// hook, stays where it is, or goes to a stash where it builds on what git wrote.

import fs from 'fs';
import { warn as logWarn } from '../log.js';
import { fileList } from '../shared/file-list.js';
import { exec, gitErrorText, MAX_BUFFER } from './git-exec.js';
import { hasChangesOf, mergeCommits, resolveCommit } from './git-merge-tree.js';
import {
  abortRebase,
  autostashOf,
  changedFiles,
  endOperation,
  filesIn,
  filesUnlike,
  gitDirFile,
  gitDirFiles,
  hasOwnCommits,
  headRef,
  isRebasing,
  isStaged,
  keepHead,
  pseudoRef,
  REBASE_DIR,
  restoreFiles,
  stashFiles,
  unstash,
} from './git-undo.js';
import { type GitProgress, noteMerge, type UnfinishedMerge } from './merge-journal.js';
import { isAncestor } from './sandboxed-git-ops.js';
import { sandboxedWorktreeOf } from './sandboxed-worktrees.js';

/** For merges in memory, as the user waits for them: without one, more is saved than has to be. */
const LIMIT = { timeoutMs: 30_000 };

/**
 * Notes that git is about to merge `other` into what `cwd` has checked out, or
 * to rebase that onto it.
 */
export async function noteProgress(
  merge: UnfinishedMerge,
  kind: GitProgress['kind'],
  cwd: string,
  other: string,
  { prepares = false, subject }: Partial<Pick<GitProgress, 'prepares' | 'subject'>> = {},
): Promise<void> {
  const args = ['rev-parse', 'HEAD', `${other}^{commit}`, '--symbolic-full-name', 'HEAD'];
  const { stdout } = await exec('git', args, { cwd });
  const [head = '', otherId = '', ref = ''] = stdout.split('\n');
  noteMerge(merge, { progress: { kind, cwd, ref, head, other: otherId, prepares, subject } });
}

/**
 * Notes the uncommitted changes git has set aside for what was noted last. Has
 * to come before that is undone or ended: git then moves them to the stash
 * list, under a name that tells nobody whose they are.
 */
async function noteAutostash(merge: UnfinishedMerge, progress: GitProgress): Promise<GitProgress> {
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
 * Whether git had done what was noted last. That the branch has moved does not
 * tell alone: someone may have committed there since.
 */
async function hasLanded(progress: GitProgress): Promise<boolean> {
  const { kind, cwd, ref, head, other } = progress;
  // On no branch, HEAD moves with every commit a rebase replays.
  if (ref === 'HEAD' && (await isRebasing(cwd))) return false;
  const now = await resolveCommit(cwd, ref);
  if (now === null || now === head) return false;
  if (await isAncestor(cwd, other, now)) return true;
  return kind === 'merge' && hasSquash(progress, now);
}

/** Someone may have committed before the squash, but not as often as in what they pulled later. */
const SQUASH_IS_AMONG = 20;

/** Whether a commit after `head` is the task's squash: it says so, or has all of its changes. */
async function hasSquash(
  { cwd, head, other, subject }: GitProgress,
  now: string,
): Promise<boolean> {
  const args = ['log', '--no-show-signature', '--first-parent', '--reverse', '-z'];
  const { stdout } = await exec('git', [...args, '--format=%H%n%B', `${head}..${now}`, '--'], {
    cwd,
    maxBuffer: MAX_BUFFER,
  });
  const commits = stdout
    .split('\0')
    .filter(Boolean)
    .slice(0, SQUASH_IS_AMONG)
    .map((commit) => commit.split('\n'));
  if (subject && commits.some(([, says]) => says === subject)) return true;
  for (const [commit] of commits) {
    const isIn = await hasChangesOf(cwd, commit, other, LIMIT);
    // Unknown counts as not merged: otherwise the task would go. Git before 2.38 never knows.
    if (isIn !== false) return isIn === true;
  }
  return false;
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

/** The files git makes of the checkout, conflicts included, as a tree. */
async function treeToWrite(
  { kind, branch, base }: UnfinishedMerge,
  progress: GitProgress,
): Promise<string | undefined> {
  const { cwd, head, other } = progress;
  // A rebase starts from the base's files.
  if (progress.kind === 'rebase' && !sandboxedWorktreeOf(cwd)) return other;
  const name = kind === 'merge' ? branch : base;
  // Git marks conflicts with the names it was given.
  const named = !sandboxedWorktreeOf(cwd) && (await resolveCommit(cwd, name)) === other;
  const merged = await mergeCommits(cwd, head, other, {
    ...(named && { names: ['HEAD', name] as const }),
    ...LIMIT,
  });
  return merged.kind === 'unknown' ? undefined : merged.tree;
}

/** The files git makes of the checkout for the commit that a rebase is replaying, as a tree. */
async function treeToReplay(cwd: string): Promise<string | undefined> {
  const last = (await gitDirFile(cwd, `${REBASE_DIR}/done`))?.split('\n').pop() ?? '';
  const picked = /^(?:pick|fixup|squash) (?:-[cC] )?([0-9a-f]{40,})\b/.exec(last)?.[1];
  const head = await resolveCommit(cwd, 'HEAD');
  if (!picked || !head) return undefined;
  const merged = await mergeCommits(cwd, head, picked, { base: `${picked}^`, ...LIMIT });
  return merged.kind === 'unknown' ? undefined : merged.tree;
}

/** Saves someone's edits to `files` in a stash. */
async function saveEdits(
  { branch, startedAt }: UnfinishedMerge,
  { kind, cwd }: GitProgress,
  files: string[],
): Promise<{ sha: string; message: string; note: string }> {
  const message = `Parallel Code: unfinished ${kind} of ${branch} (${startedAt})`;
  const sha = await stashFiles(cwd, files, message);
  const note = `Edits made meanwhile to ${fileList(files)} in ${cwd} are saved in the stash “${message}”.`;
  return { sha, message, note };
}

/** Takes the files that git had written out of a checkout that is still on its branch. */
async function takeOut(
  merge: UnfinishedMerge,
  progress: GitProgress,
  add: (note: string | undefined) => void,
): Promise<void> {
  const { kind, cwd, ref, head, other, autostash } = progress;
  // Git notes this itself once it has written everything.
  const recorded = await pseudoRef(cwd, 'AUTO_MERGE');
  const tree = (await treeToWrite(merge, progress)) ?? recorded;
  const differ = new Set(await filesIn(cwd, tree ? [head, tree] : [`${head}...${other}`]));
  const changed = (await changedFiles(cwd)).filter((c) => c.unmerged || differ.has(c.file));
  const edited = await filesUnlike(
    cwd,
    [head, other, tree, recorded, autostash],
    changed.flatMap(({ file, submodule }) => (submodule ? [] : [file])),
  );
  // The index comes last. Until then git may not have come to a file, so the edits stay in it.
  const isWritten = changed.some(({ state }) => isStaged(state));
  if (edited.length > 0 && isWritten) add((await saveEdits(merge, progress, edited)).note);
  const theirs = new Set(isWritten ? [] : edited);
  await restoreFiles(
    cwd,
    changed.map(({ file }) => file).filter((file) => !theirs.has(file)),
  );
  add(await endOperation(cwd, kind, ref));
}

/**
 * Undoes a rebase that has left its branch. Git drops every change to a tracked
 * file then, so someone's edits go to a stash first, and those to files that the
 * rebase does not change come back from it. Commits they made go to a branch.
 * After a crash someone may be at resolving a conflict, so then the rebase stays.
 */
async function takeBack(
  merge: UnfinishedMerge,
  progress: GitProgress,
  add: (note: string | undefined) => void,
  crashed: boolean,
): Promise<void> {
  const { cwd, head, other, autostash } = progress;
  const tree = await treeToReplay(cwd);
  const trees = ['HEAD', head, other, tree, await pseudoRef(cwd, 'AUTO_MERGE'), autostash];
  const written = new Set([
    ...(await filesIn(cwd, [other, head])),
    ...(tree ? await filesIn(cwd, ['HEAD', tree]) : []),
  ]);
  const changed = (await changedFiles(cwd)).filter(
    ({ state, file, submodule }) => !submodule && (state !== '??' || written.has(file)),
  );
  const edited = await filesUnlike(
    cwd,
    trees,
    changed.map(({ file }) => file),
  );
  const committed = await hasOwnCommits(cwd);
  if (crashed && (edited.length > 0 || committed))
    return add(
      `The rebase of “${merge.branch}” onto ${merge.base} is unfinished in ${cwd}. ` +
        'There, `git rebase --continue` goes on with it, and `git rebase --abort` undoes it' +
        `${committed ? ', along with the commits made since' : ''}.`,
    );
  if (committed) {
    const name = `unfinished-rebase-${merge.startedAt.replace(/\D/g, '')}`;
    await keepHead(cwd, name);
    add(`Commits made meanwhile in ${cwd} are on the branch “${name}”.`);
  }
  const save = async (files: string[]) =>
    files.length > 0 ? saveEdits(merge, progress, files) : undefined;
  add((await save(edited.filter((file) => written.has(file))))?.note);
  const others = await save(edited.filter((file) => !written.has(file)));
  // Git does not abort over a file that it wrote but does not know of yet.
  await restoreFiles(cwd, [...written]);
  try {
    add(await abortRebase(cwd));
  } finally {
    if (others) add(await unstash(cwd, others));
  }
}

/** Words that a checkout is not as it was. */
export const notUndone = (cwd: string, err: unknown) =>
  `What Git left unfinished in ${cwd} could not be undone: ${gitErrorText(err)}.`;

/**
 * Settles what was noted last: git was stopped, or refused to finish. Resolves
 * to whether it was done after all, having waited for a hook that runs
 * afterwards; if not, it is undone. Adds to `notes` what the user has to know,
 * which a failure is part of: it never rejects.
 */
export async function settleProgress(
  merge: UnfinishedMerge,
  notes: string[],
  { crashed = false }: { crashed?: boolean } = {},
): Promise<boolean> {
  const { progress } = merge;
  if (!progress || !fs.existsSync(progress.cwd)) return false;
  const { kind, cwd, ref } = progress;
  const add = (note: string | undefined) => {
    if (note) notes.push(note);
  };
  let landed = false;
  try {
    landed = await hasLanded(progress);
    // The app was at this already, and git may have made it a stash by then.
    if (progress.autostash) add(await unstash(cwd, { sha: progress.autostash }));
    if (!(await isLeftOf(progress))) return landed;
    const noted = await noteAutostash(merge, progress);
    if (landed) add(await endOperation(cwd, kind, ref));
    else if (await isRebasing(cwd)) await takeBack(merge, noted, add, crashed);
    else await takeOut(merge, noted, add);
  } catch (err) {
    logWarn('git', `could not undo a ${kind}`, { cwd, err: gitErrorText(err) });
    add(notUndone(cwd, err));
  }
  return landed;
}
