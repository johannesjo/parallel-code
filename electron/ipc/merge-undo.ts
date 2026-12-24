// Undoes what git did for a merge when it was stopped, or refused to finish: at
// once, or at the next start when the app did not get that far. What git wrote
// goes. What someone else wrote meanwhile, such as an agent, an editor or a
// hook, stays where it is, or goes to a stash where it builds on what git wrote.

import path from 'path';
import { warn as logWarn } from '../log.js';
import { fileList } from '../shared/file-list.js';
import { exec, gitErrorSentence, gitErrorText, MAX_BUFFER } from './git-exec.js';
import {
  BRIEFLY,
  hasChangesOf,
  haveSameFiles,
  mergeCommits,
  type MergeTreeResult,
  NEEDS_NEWER_GIT,
  resolveCommit,
} from './git-merge-tree.js';
import {
  abortRebase,
  autostashOf,
  type ChangedFile,
  changedFiles,
  type CutOff,
  endOperation,
  filesBegun,
  filesIn,
  filesOfCommits,
  filesOfTree,
  filesUnlike,
  filesWrittenFrom,
  gitDirFile,
  gitDirFiles,
  gitNames,
  hasOwnCommits,
  headRef,
  hiddenEdits,
  isFolder,
  isRebasing,
  isStaged,
  keepCommit,
  parentsOf,
  pseudoRef,
  REBASE_DIR,
  restoreFiles,
  restoreLeftBehind,
  stampOf,
  stashFiles,
  treesInConflict,
  unstage,
  unstash,
  writeMissing,
} from './git-undo.js';
import { hideAgain } from './hidden-edits.js';
import { alikeAlready, alikeTakenOut } from './ignored-files.js';
import {
  type AlikeFiles,
  type GitProgress,
  noteMerge,
  tryToNote,
  type UnfinishedMerge,
} from './merge-journal.js';
import { plainFs as fs } from './plain-fs.js';
import { isAncestor, replayOnto } from './sandboxed-git-ops.js';
import { sandboxedWorktreeOf } from './sandboxed-worktrees.js';

/** The files that git may come to in a checkout as it merges or replays commits. */
async function filesToCome(
  kind: GitProgress['kind'],
  cwd: string,
  [head, other]: readonly [string, string],
): Promise<string[]> {
  // Git itself says so if they have no commit in common.
  if (kind === 'merge') return filesIn(cwd, [`${head}...${other}`]).catch(() => []);
  if (sandboxedWorktreeOf(cwd)) return [];
  // Also those that only some of the commits have, as when a task has taken its settings out again.
  return filesOfCommits(cwd, [`${other}..${head}`]);
}

/** Those of `files` that are in a checkout without being tracked there. */
async function untrackedAmong(cwd: string, files: readonly string[]): Promise<string[]> {
  const untracked = new Set(files.filter((file) => isFolder(path.join(cwd, file)) === false));
  if (untracked.size === 0) return [];
  for (const file of await gitNames(cwd, ['ls-files', '-z'])) untracked.delete(file);
  return [...untracked];
}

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
  const untracked = await untrackedAmong(cwd, await filesToCome(kind, cwd, [head, otherId]));
  const missing = await gitNames(cwd, ['ls-files', '--deleted', '-z']);
  await noteAlike(merge, cwd, otherId);
  // In a Docker task's checkout, git does not come to those.
  if (kind === 'rebase' && !sandboxedWorktreeOf(cwd))
    noteFiles(merge, cwd, await alikeTakenOut(cwd, otherId));
  noteMerge(merge, {
    progress: { kind, cwd, ref, head, other: otherId, prepares, subject, untracked, missing },
  });
}

function noteFiles(
  merge: UnfinishedMerge,
  cwd: string,
  found: Omit<AlikeFiles, 'cwd'> | undefined,
): void {
  if (found?.files.length) noteMerge(merge, { alike: [...(merge.alike ?? []), { cwd, ...found }] });
}

/** Notes the files that git does not track in a checkout but that are as in the commit it goes to. */
export async function noteAlike(merge: UnfinishedMerge, cwd: string, tree: string): Promise<void> {
  noteFiles(merge, cwd, { tree, files: await alikeAlready(cwd, tree) });
}

/**
 * Notes the uncommitted changes git has set aside for what was noted last. Has
 * to come before that is undone or ended: git then moves them to the stash
 * list, under a name that tells nobody whose they are.
 */
async function noteAutostash(merge: UnfinishedMerge, progress: GitProgress): Promise<GitProgress> {
  try {
    const autostash = await autostashOf(progress.cwd, progress.kind);
    if (!autostash) return { ...progress, autostash: undefined };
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

/**
 * Whether a commit after `head` is the task's squash: it says so and is not empty, or it has all
 * of the task's changes.
 */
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
  for (const [commit, says] of commits)
    if (subject && says === subject && !(await haveSameFiles(cwd, `${commit}~1`, commit)))
      return true;
  for (const [commit] of commits) {
    const isIn = await hasChangesOf(cwd, commit, other, BRIEFLY);
    // Unknown counts as not merged: otherwise the task would go. Git before 2.38 never knows.
    if (isIn !== false) return isIn === true;
  }
  return false;
}

/** Whether what git left in the checkout is of what was noted. Someone may have begun something else there. */
async function isLeftOf({ kind, cwd, ref, head, other }: GitProgress): Promise<boolean> {
  if (kind === 'rebase' && !sandboxedWorktreeOf(cwd)) {
    const onto = await gitDirFile(cwd, `${REBASE_DIR}/onto`);
    return onto === other || (!onto && (await gitDirFiles(cwd, [REBASE_DIR])).length > 0);
  }
  const merging = await gitDirFile(cwd, 'MERGE_HEAD');
  if (merging && merging !== other) return false;
  // It is also of that on a branch that someone has made of the same commit.
  return (await headRef(cwd)) === ref || (await resolveCommit(cwd, 'HEAD')) === head;
}

/** Merges in memory what git merges in the checkout. Without that, more is saved than has to be. */
async function mergeAgain(progress: GitProgress): Promise<MergeTreeResult> {
  const { cwd, head, other } = progress;
  // A rebase starts from the base's files.
  if (progress.kind === 'rebase' && !sandboxedWorktreeOf(cwd))
    return { kind: 'clean', tree: other };
  // Git marks conflicts with the names it was given.
  const isMain = !sandboxedWorktreeOf(cwd) && (await resolveCommit(cwd, 'HEAD')) === head;
  return mergeCommits(cwd, head, other, {
    ...(isMain && { names: ['HEAD', other] as const }),
    ...BRIEFLY,
  });
}

/** The commit that a rebase is replaying. */
async function commitToReplay(cwd: string): Promise<string | undefined> {
  const last = (await gitDirFile(cwd, `${REBASE_DIR}/done`))?.split('\n').pop() ?? '';
  return /^(?:pick|fixup|squash) (?:-[cC] )?([0-9a-f]{40,})\b/.exec(last)?.[1];
}

/** Replays that commit in memory, as git does in the checkout. */
function replayAgain(cwd: string, picked: string): Promise<MergeTreeResult> {
  return replayOnto(cwd, { id: picked, parent: `${picked}^` }, 'HEAD^{tree}', BRIEFLY).catch(
    // The first commit of all has no parent, for example.
    (err: unknown) => ({ kind: 'unknown', reason: gitErrorText(err) }),
  );
}

/**
 * What git notes to have written last, as a tree, which it does since 2.34. The note may be older,
 * and its tree gone, so it counts if what is staged is all in it.
 */
async function treeNoted(cwd: string, all: readonly ChangedFile[]): Promise<string | undefined> {
  const tree = await pseudoRef(cwd, 'AUTO_MERGE');
  const staged = all.filter(({ state }) => isStaged(state));
  if (!tree || staged.length === 0) return undefined;
  const unlike = await filesIn(cwd, ['--cached', tree]).catch(() => undefined);
  const isIn = ({ unmerged, file }: ChangedFile) => unmerged || !unlike?.includes(file);
  return unlike && staged.every(isIn) ? tree : undefined;
}

/**
 * The files that git has written, conflicts included, as a tree. Its note is only sure to be of
 * them in a conflict. Otherwise that may be of someone's edits: git also notes what it takes from a
 * stash, for them or where it has refused to merge. Before 2.38, when it could not merge in memory
 * either, it did not do that yet.
 */
async function treeWritten(
  cwd: string,
  all: readonly ChangedFile[],
  again: () => Promise<MergeTreeResult>,
): Promise<string | undefined> {
  const noted = await treeNoted(cwd, all);
  if (noted && all.some(({ unmerged }) => unmerged)) return noted;
  const merged = await again();
  if (merged.kind !== 'unknown') return merged.tree;
  return merged.reason === NEEDS_NEWER_GIT ? noted : undefined;
}

/** How git ended, unless someone stopped it. */
interface Ended {
  /** With the app, so that people may have worked on what it left. */
  crashed?: boolean;
  /** By itself, in a conflict, so that nobody had the time to. */
  conflicted?: boolean;
  /** Maybe among the files that it was writing. */
  cutOff?: CutOff;
}

function hasConflictMarkers(file: string): boolean {
  try {
    return /^<{7,} /m.test(fs.readFileSync(file, 'utf8'));
  } catch {
    // It is gone, or a folder.
    return false;
  }
}

/**
 * Tells for sure that git has written a file, where it has not noted what it wrote in a `tree` but
 * has just ended in a conflict. It begins only with nothing staged, and stages what it merges. A
 * conflict can leave a file alone, for example where the other side has deleted it, with any edits
 * to it.
 */
const isJustWritten =
  (cwd: string, tree: string | undefined, { conflicted }: Ended) =>
  ({ file, unmerged, state }: ChangedFile): boolean =>
    !!conflicted &&
    !tree &&
    (unmerged ? hasConflictMarkers(path.join(cwd, file)) : state[1] === '.');

/** What a file may be like without being someone's work. */
interface Known {
  /** What git has made of both sides, as `treeWritten` has it. */
  tree: string | undefined;
  /** Other commits and trees that have a version of it. */
  versions: readonly (string | undefined)[];
}

/** Those of the changed files that are someone's work. */
async function editedFiles(
  cwd: string,
  changed: readonly ChangedFile[],
  { tree, versions }: Known,
): Promise<string[]> {
  const names = changed.map(({ file }) => file);
  // Git may have taken a file to where the other side has renamed its folder to.
  const moved = tree ? [] : await treesInConflict(cwd);
  const unlike = await filesUnlike(cwd, [...versions, ...moved, tree], names);
  if (!tree) return unlike;
  const inConflict = new Set(changed.filter((c) => c.unmerged).map(({ file }) => file));
  const unsure = unlike.filter((file) => inConflict.has(file));
  const written = new Set(await filesWrittenFrom(cwd, tree, unsure));
  return unlike.filter((file) => !written.has(file));
}

/** Where someone has edited files, and during what. */
interface EditedIn extends Pick<GitProgress, 'kind' | 'cwd'> {
  landed?: boolean;
}

/** Saves someone's edits to `files` in a stash. `say` words that for the user. */
export async function saveEdits(
  merge: UnfinishedMerge,
  { kind, cwd, landed }: EditedIn,
  files: string[],
  say = (where: string, stash: string) =>
    `Edits made meanwhile to ${where} are saved in the stash “${stash}”.`,
): Promise<{ sha: string; message: string; note: string }> {
  const { branch, startedAt } = merge;
  const what = landed ? kind : `unfinished ${kind}`;
  const message = `Parallel Code: ${what} of ${branch} (${startedAt})`;
  const sha = await stashFiles(cwd, files, message);
  const note = say(`${fileList(files)} in ${cwd}`, message);
  tryToNote(merge, { saved: [...(merge.saved ?? []), note] });
  return { sha, message, note };
}

/**
 * How git ended there in a crash of the app. Since then, someone may have cut off the end of a file
 * that it seems to have only begun to write, so that goes to a stash, which `notes` names.
 */
export function cutOffByCrash(
  merge: UnfinishedMerge,
  progress: Pick<GitProgress, 'kind' | 'cwd'>,
  notes: string[],
): CutOff {
  const say = (where: string, stash: string) =>
    `Git may not have finished writing ${where}. What was there is saved in the stash “${stash}”.`;
  const save = async (files: string[]) => {
    notes.push((await saveEdits(merge, progress, files, say)).note);
  };
  return { since: Date.parse(merge.startedAt), save };
}

/**
 * Has `restoreFiles` save to a stash what someone has written since `all` was listed, or since it
 * was saved: git has ended by then.
 */
export function saveNewer(
  merge: UnfinishedMerge,
  where: EditedIn,
  all: readonly ChangedFile[],
  add: (note: string | undefined) => void,
): (files: string[]) => Promise<void> {
  const stamps = new Map(all.map(({ file }) => [file, stampOf(where.cwd, file)]));
  return async (files) => {
    const newer = files.filter((file) => {
      const stamp = stampOf(where.cwd, file);
      return stamp !== undefined && stamp !== stamps.get(file);
    });
    if (newer.length > 0) add((await saveEdits(merge, where, newer)).note);
  };
}

/**
 * Those of the changed files that git has not written: it only calls them a conflict, as both sides
 * have given a file of that name another one. What is there now is someone's. As git goes back to
 * `head`, it does not write there either, but it would delete that.
 */
async function filesLeftAlone(
  { cwd, head }: GitProgress,
  all: readonly ChangedFile[],
): Promise<string[]> {
  const names = all.filter(({ state }) => state === 'DD').map(({ file }) => file);
  const inHead = await filesOfTree(cwd, head, names);
  return names.filter((file) => !inHead.has(file));
}

/** Takes the files that git had written out of a checkout that is still on its branch. */
async function takeOut(
  merge: UnfinishedMerge,
  progress: GitProgress,
  add: (note: string | undefined) => void,
  ended: Ended,
): Promise<void> {
  const { kind, cwd, ref, head, other, autostash, untracked, missing = [] } = progress;
  const listed = await changedFiles(cwd);
  const leftAlone = await filesLeftAlone(progress, listed);
  const all = listed.filter(({ file }) => !leftAlone.includes(file));
  const newer = saveNewer(merge, progress, all, add);
  const tree = await treeWritten(cwd, all, () => mergeAgain(progress));
  const isGits = isJustWritten(cwd, tree, ended);
  // The other side may have a file under another name, which git goes by as it merges.
  const gits = new Set(all.filter(isGits).map(({ file }) => file));
  const differ = new Set(await filesIn(cwd, tree ? [head, tree] : [`${head}...${other}`]));
  const changed = all.filter(
    (c) =>
      c.unmerged ||
      gits.has(c.file) ||
      (differ.has(c.file) && !(c.state === '??' && untracked?.includes(c.file))),
  );
  const edited = await editedFiles(
    cwd,
    changed.filter((c) => !c.submodule && !isGits(c)),
    { tree, versions: [head, other, autostash] },
  );
  // The index comes last. Until then git may not have come to a file, so the edits stay in it.
  const isWritten = changed.some(({ state }) => isStaged(state));
  if (edited.length > 0 && isWritten) add((await saveEdits(merge, progress, edited)).note);
  const theirs = new Set(isWritten ? [] : edited);
  // The app may have crashed as it put the files of `head` back.
  const mayWrite = [tree, other, ended.crashed ? head : undefined];
  if (!isWritten)
    for (const file of await filesBegun(cwd, mayWrite, edited, ended.cutOff)) theirs.delete(file);
  // Edits may also be to what is in a folder that has taken the place of a file, or be a file in
  // place of a folder, which then comes back with all that was in it.
  const places = new Set(edited);
  const replaced = all.filter(({ file }) => parentsOf(file).some((name) => places.has(name)));
  const written = [...[...changed, ...replaced].map(({ file }) => file), ...edited];
  const files = written.filter((file) => !theirs.has(file));
  await unstage(cwd, leftAlone);
  await restoreFiles(cwd, files, newer);
  // Of these, git may not have come to setting aside that they were gone.
  for (const file of autostash ? [] : missing.filter((name) => files.includes(name)))
    if (isFolder(path.join(cwd, file)) === false) await fs.promises.rm(path.join(cwd, file));
  add(await endOperation(cwd, kind, ref, ended.cutOff));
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
  ended: Ended,
): Promise<void> {
  const { cwd, ref, head, other, autostash, untracked } = progress;
  const listed = await changedFiles(cwd);
  const leftAlone = await filesLeftAlone(progress, listed);
  const all = listed.filter(({ file }) => !leftAlone.includes(file));
  const newer = saveNewer(merge, progress, all, add);
  const picked = await commitToReplay(cwd);
  const tree = picked && (await treeWritten(cwd, all, () => replayAgain(cwd, picked)));
  const range = tree ? ['HEAD', tree] : picked && [`${picked}^`, picked];
  // The first commit of all has none before it.
  const replayed = range ? await filesIn(cwd, range).catch(() => []) : [];
  const isGits = isJustWritten(cwd, tree, ended);
  const gits = all.filter(isGits).map(({ file }) => file);
  const mayWrite = [...(await filesIn(cwd, [other, head])), ...replayed, ...gits];
  const written = new Set(mayWrite.filter((file) => !untracked?.includes(file)));
  const folders = new Set([...written].flatMap(parentsOf));
  // Git also deletes, or does not abort over, what is new and in the way of one of these.
  const isInTheWay = (file: string) =>
    [file, ...parentsOf(file)].some((name) => written.has(name)) || folders.has(file);
  const versions = ['HEAD', head, other, picked, autostash];
  const editedAmong = (changed: readonly ChangedFile[]) =>
    editedFiles(
      cwd,
      changed.filter((c) => !c.submodule && (c.state !== '??' || isInTheWay(c.file))),
      { tree, versions },
    );
  const edited = await editedAmong(all.filter((c) => !isGits(c)));
  // As in `takeOut`.
  const undone = ended.crashed ? ['HEAD', head] : [];
  const begun = all.some(({ state }) => isStaged(state))
    ? []
    : await filesBegun(cwd, [tree, picked, ...undone], edited, ended.cutOff);
  const theirs = edited.filter((file) => !begun.includes(file));
  const committed = await hasOwnCommits(cwd);
  if (ended.crashed && (theirs.length > 0 || committed))
    return add(
      `The rebase of “${merge.branch}” onto ${merge.base} is unfinished in ${cwd}. ` +
        'There, `git rebase --continue` goes on with it, and `git rebase --abort` undoes it' +
        `${committed ? ', along with the commits made since' : ''}.`,
    );
  const keep = async (commit: string, prefix: string) => {
    const name = `${prefix}-rebase-${merge.startedAt.replace(/\D/g, '')}`;
    await keepCommit(cwd, commit, name);
    add(`Commits made meanwhile in ${cwd} are on the branch “${name}”.`);
  };
  // Someone may also have committed when git had begun but was still on the branch, which goes
  // back to where it was before that.
  const returnsTo = (await gitDirFile(cwd, `${REBASE_DIR}/orig-head`)) ?? head;
  const last = ref === 'HEAD' ? null : await resolveCommit(cwd, ref);
  if (last && last !== returnsTo) await keep(last, 'before');
  if (committed) await keep('HEAD', 'unfinished');
  await unstage(cwd, leftAlone);
  const save = async (files: string[]) =>
    files.length > 0 ? saveEdits(merge, progress, files) : undefined;
  add((await save(theirs.filter((file) => written.has(file))))?.note);
  // Git does not abort over a file that it wrote but does not know of yet. One that was as
  // committed when git had ended is someone's if it has changed by now, so it stays for `others`.
  const files = all.map(({ file }) => file);
  await restoreFiles(
    cwd,
    files.filter((file) => written.has(file)),
    newer,
  );
  // All that is left is someone's. A filter may have taken its time by now, so it is looked for
  // last thing. With `core.ignoreStat`, git also hides what it has written itself.
  const hidden = await filesUnlike(cwd, [...versions, tree], await hiddenEdits(cwd));
  const left = await changedFiles(cwd);
  const late = await editedAmong(left);
  const others = await save([...late, ...hidden]);
  try {
    const tracked = new Set(left.filter(({ state }) => state !== '??').map(({ file }) => file));
    await restoreFiles(
      cwd,
      late.filter((file) => !tracked.has(file)),
    );
    add(await abortRebase(cwd));
  } finally {
    if (others) {
      const left = await unstash(cwd, others);
      add(left);
      const saved = (merge.saved ?? []).filter((note) => note !== others.note);
      tryToNote(merge, { saved: left ? [...saved, left] : saved });
    }
    await hideAgain(cwd, hidden);
  }
}

/**
 * Takes out what git had written of the base when it ended a rebase itself, as it does where it
 * cannot write one of the files, for example because a program has it open. `theirs` are the files
 * with changes in them that git did not make.
 */
export async function takeOutBase(
  { cwd, ref, head, other, untracked = [] }: GitProgress,
  theirs: readonly string[],
  ended: CutOff | undefined,
): Promise<void> {
  if ((await gitDirFiles(cwd, [REBASE_DIR, 'MERGE_HEAD'])).length > 0) return;
  if ((await headRef(cwd)) !== ref || (await resolveCommit(cwd, 'HEAD')) !== head) return;
  const wanted = new Set(await filesIn(cwd, [head, other]));
  for (const file of [...theirs, ...untracked]) wanted.delete(file);
  const changed = (await changedFiles(cwd)).filter((c) => !c.submodule && wanted.has(c.file));
  const files = changed.map(({ file }) => file);
  await restoreLeftBehind(cwd, [head, other], files, ended);
}

/** Words that a checkout is not as it was. */
export const notUndone = (cwd: string, err: unknown) =>
  `What Git left unfinished in ${cwd} could not be undone: ${gitErrorSentence(err)}`;

/** Whether nothing says so. */
export const isUndone = (notes: readonly string[]) =>
  !notes.some((note) => / could not be undone: /.test(note));

/** Says where the uncommitted changes are that git still has set aside for what it left there. */
async function noteSetAside({ kind, cwd }: GitProgress): Promise<string | undefined> {
  if (!(await autostashOf(cwd, kind))) return undefined;
  if (kind === 'merge' && !(await gitDirFile(cwd, 'MERGE_HEAD'))) return undefined;
  return `There, \`git ${kind} --abort\` undoes it, and puts back the uncommitted changes that Git set aside.`;
}

/**
 * Settles what was noted last: git was stopped, or refused to finish. Resolves
 * to whether it was done after all, having waited for a hook that runs
 * afterwards; if not, it is undone. Adds to `notes` what the user has to know,
 * which a failure is part of: it never rejects.
 */
export async function settleProgress(
  merge: UnfinishedMerge,
  notes: string[],
  ended: Ended = {},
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
    if (progress.autostash)
      add(await unstash(cwd, { sha: progress.autostash }, { ended: ended.cutOff }));
    if (!(await isLeftOf(progress))) return landed;
    const noted = await noteAutostash(merge, progress);
    if (landed) add(await endOperation(cwd, kind, ref, ended.cutOff));
    else if (await isRebasing(cwd)) await takeBack(merge, noted, add, ended);
    else if (noted.autostash || !progress.autostash) await takeOut(merge, noted, add, ended);
    // Git has let go of what it had set aside, which it does once its files are out.
    else add(await endOperation(cwd, kind, ref, ended.cutOff));
  } catch (err) {
    logWarn('git', `could not undo a ${kind}`, { cwd, err: gitErrorText(err) });
    add(notUndone(cwd, err));
    add(await noteSetAside(progress).catch(() => undefined));
  } finally {
    add(await keepAlike(merge, cwd, ended.cutOff));
  }
  return landed;
}

/** Those of the files that git left as the merge has them, or halfway to that, when it was cut off. */
async function filesLeft(
  { progress }: UnfinishedMerge,
  { cwd, tree, files }: AlikeFiles,
  cutOff: CutOff,
): Promise<string[]> {
  const unlike = await filesUnlike(cwd, [tree], files);
  if (unlike.length === 0) return [];
  const here = progress?.cwd === cwd ? progress : undefined;
  const merged = here?.other === tree ? await mergeAgain(here) : undefined;
  // A rebase first goes to the other side.
  const made = merged && merged.kind !== 'unknown' ? merged.tree : here?.other;
  const edited = await filesUnlike(cwd, [made], unlike);
  const begun = await filesBegun(cwd, [tree, made], edited, cutOff);
  return unlike.filter((file) => !edited.includes(file) || begun.includes(file));
}

/**
 * Writes the files in a checkout again that git had taken over as they were and that then went:
 * with what was undone, as the checkout left the base again, or because a rebase has replayed the
 * commit that takes them out of git. If git was cut off, it may also have changed one. Resolves to
 * what the user has to know of those it could not write. Never rejects.
 */
export async function keepAlike(
  merge: UnfinishedMerge,
  cwd: string,
  ended?: CutOff,
): Promise<string | undefined> {
  const notes: string[] = [];
  for (const alike of merge.alike?.filter((noted) => noted.cwd === cwd) ?? []) {
    const { tree, files } = alike;
    let own = files;
    try {
      // Git has the others by now, whatever has become of them.
      const inHead = await filesOfTree(cwd, 'HEAD', files);
      own = files.filter((file) => !inHead.has(file));
      const left = ended ? await filesLeft(merge, { cwd, tree, files: own }, ended) : [];
      for (const file of left) await fs.promises.rm(path.join(cwd, file), { force: true });
      await writeMissing(cwd, tree, own);
    } catch (err) {
      logWarn('git', 'could not write ignored files again', { cwd, err: gitErrorText(err) });
    }
    const gone = own.filter((file) => isFolder(path.join(cwd, file)) === undefined);
    if (gone.length === 0) continue;
    // Said once: the merge may come back here as it ends.
    tryToNote(merge, { alike: merge.alike?.filter((noted) => noted !== alike) });
    const them = gone.length > 1 ? 'them' : 'it';
    notes.push(
      `Git has deleted ${fileList(gone)} in ${cwd}, and Parallel Code could not write ${them} ` +
        `again. Git still has ${them}: \`git show ${tree.slice(0, 7)}:<file>\`.`,
    );
  }
  return notes.join(' ') || undefined;
}
