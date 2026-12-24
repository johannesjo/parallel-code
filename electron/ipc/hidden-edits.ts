// Merging around edits that git was told not to look for; see `hiddenEdits`. Git erases them all
// when it sets other changes aside with `git stash push`, when it aborts a rebase and, unless it is
// an old one, when it cannot finish a merge, for whatever reason. A file with a second flag,
// `--skip-worktree`, it leaves alone, so they get that one for as long as a merge takes. Only a
// file in conflict it then writes by force, so a merge does not begin where one of them would be.

import fs from 'fs';
import path from 'path';
import { warn as logWarn } from '../log.js';
import { fileList } from '../shared/file-list.js';
import { exec, gitErrorText, type GitStep } from './git-exec.js';
import { BRIEFLY, mergeTrees } from './git-merge-tree.js';
import {
  filesFlagged,
  filesIn,
  filesOfCommits,
  flagFiles,
  hiddenEdits,
  isRebasing,
} from './git-undo.js';
import { noteMerge, type SkippedFiles, tryToNote, type UnfinishedMerge } from './merge-journal.js';
import { isAncestor } from './sandboxed-git-ops.js';

/** Whether a checkout may leave files out. There, git takes that second flag off a file itself. */
export function isSparse(cwd: string): Promise<boolean> {
  const args = ['config', '--type=bool', '--get', 'core.sparseCheckout'];
  return exec('git', args, { cwd }).then(
    ({ stdout }) => stdout.trim() === 'true',
    // It is not set.
    () => false,
  );
}

/** What git is about to do in a checkout. */
interface BringIn extends GitStep {
  operation: 'merge' | 'rebase';
  from: string;
  /** What it brings into that. */
  to: string;
}

/** The files that a rebase writes, some only on the way. */
async function filesRebased(cwd: string, from: string, onto: string): Promise<string[]> {
  if (await isAncestor(cwd, onto, from)) return [];
  // It starts from the base's files, and leaves out the commits that the base has as well.
  const replayed = ['--cherry-pick', '--right-only', '--no-merges', `${onto}...${from}`];
  return [...(await filesIn(cwd, [from, onto])), ...(await filesOfCommits(cwd, replayed))];
}

/** The files that a merge writes, those in conflict included. */
async function filesMerged(cwd: string, { from, to, signal }: BringIn): Promise<string[]> {
  const merged = await mergeTrees(cwd, from, to, { ...BRIEFLY, signal });
  if (merged.kind === 'clean') return filesIn(cwd, [from, merged.tree]);
  // Not all of them differ: of some, git writes our version again.
  if (merged.kind === 'conflicts')
    return [...(await filesIn(cwd, [from, merged.tree])), ...merged.files];
  return filesToMerge(cwd, from, to);
}

/** The files that a merge may write, whatever git makes of the changes to them. */
async function filesToMerge(cwd: string, from: string, to: string): Promise<string[]> {
  const sides = [`${from}...${to}`, `${to}...${from}`];
  const [changed, ...gone] = await Promise.all([
    filesIn(cwd, [sides[0]]),
    ...sides.map((side) => filesIn(cwd, ['--diff-filter=D', side])),
  ]);
  if (gone.every((files) => files.length === 0)) return changed;
  // Where one side has another name for a file or a folder, what the other did there goes to that.
  return [...changed, ...(await filesIn(cwd, ['--diff-filter=A', sides[1]]))];
}

/** The files that git may write for that, once the `others` are as committed. */
async function filesWritten(
  cwd: string,
  bringIn: BringIn,
  others: readonly string[],
): Promise<Set<string>> {
  const { operation, from, to } = bringIn;
  if (operation === 'rebase') return new Set(await filesRebased(cwd, from, to));
  // The checkout may have to switch to `from` first.
  const switched = await filesIn(cwd, ['HEAD', from]);
  // A merge in memory goes by the attributes that are in the checkout now.
  const isMergedAlike = ![...switched, ...others].some(
    (file) => path.posix.basename(file) === '.gitattributes',
  );
  const merged = isMergedAlike ? filesMerged(cwd, bringIn) : filesToMerge(cwd, from, to);
  return new Set([...switched, ...(await merged)]);
}

/**
 * Refuses because of such edits to `files`, which nothing else shows. `skipped` are those that git
 * was told to skip, which it does not even commit by name.
 */
function refusal(
  why: (files: string) => string,
  files: readonly string[],
  skipped: ReadonlySet<string>,
): Error {
  // One kind after the other, as they need different advice.
  const isSkipped = skipped.has(files[0]);
  const named = files.filter((file) => skipped.has(file) === isSkipped);
  const [it, that] = named.length === 1 ? ['it', 'that file'] : ['them', 'those files'];
  const advice = isSkipped
    ? 'Commit or move them first, after `git update-index --no-skip-worktree <file>`: Git was ' +
      `told to skip ${that}, so \`git status\` and \`git commit\` leave them out.`
    : `Commit ${it} by name, or move your edits first: Git was told to take ${that} as ` +
      'unchanged (git update-index --assume-unchanged), so `git status` and `git commit -a` ' +
      'leave them out.';
  return new Error(`${why(fileList(named))} ${advice}`);
}

/**
 * Finds the edits that git has to skip meanwhile, and refuses where it could not leave them alone.
 * `others` are the names of the changes that git does see.
 */
export async function findHiddenEdits(
  cwd: string,
  bringIn: BringIn,
  others: readonly string[],
): Promise<string[]> {
  const { operation } = bringIn;
  const sparse = await isSparse(cwd);
  // The files that a sparse checkout leaves out are flagged like those to skip.
  const hidden = await hiddenEdits(cwd, sparse ? 'h' : 'hsS');
  if (hidden.length === 0) return [];
  const skipped = new Set(await filesFlagged(cwd, 'sS'));
  const staged = hidden.filter((file) => others.includes(file));
  if (staged.length > 0)
    throw refusal(
      (files) =>
        `Git cannot set aside staged changes to ${files} in ${cwd} with later edits on top.`,
      staged,
      skipped,
    );
  const written = await filesWritten(cwd, bringIn, others);
  const changed = hidden.filter((file) => written.has(file));
  if (changed.length > 0)
    throw refusal(
      (files) =>
        `This ${operation} may have to write ${files} in ${cwd}, but you have edits there.`,
      changed,
      skipped,
    );
  // That flag is the user's own, and stays.
  if (!sparse) return hidden.filter((file) => !skipped.has(file));
  // Undoing a rebase saves them in a stash.
  if (operation === 'rebase') return [];
  throw refusal(
    (files) =>
      `Git can erase your edits to ${files} when a merge stops in ${cwd}, a sparse checkout.`,
    hidden,
    skipped,
  );
}

/** Has git take files as unchanged again, which it forgets as it writes them. */
export async function hideAgain(cwd: string, files: readonly string[]): Promise<void> {
  if (files.length === 0) return;
  try {
    const shown = new Set(await filesFlagged(cwd, 'H'));
    await flagFiles(
      cwd,
      '--assume-unchanged',
      files.filter((file) => shown.has(file)),
    );
  } catch (err) {
    logWarn('git', 'could not hide edits again', { cwd, err: gitErrorText(err) });
  }
}

/** Has git leave files alone until `endSkip`, once that is noted for after a crash. */
export async function skipFiles(
  merge: UnfinishedMerge,
  cwd: string,
  files: string[],
): Promise<void> {
  if (files.length === 0) return;
  noteMerge(merge, { skipped: [...(merge.skipped ?? []), { cwd, files }] });
  await flagFiles(cwd, '--skip-worktree', files);
}

/**
 * Ends `skipFiles`, for one checkout or for all of them. What it cannot end stays noted, for the
 * next merge there or the next start. Resolves to what to tell the user of that, if anything.
 */
export async function endSkip(merge: UnfinishedMerge, cwd?: string): Promise<string | undefined> {
  if (!merge.skipped) return undefined;
  const left: SkippedFiles[] = [];
  const notes: string[] = [];
  for (const skipped of merge.skipped) {
    const isMeant = cwd === undefined || skipped.cwd === cwd;
    const failure = isMeant && fs.existsSync(skipped.cwd) ? await lookAgain(skipped) : undefined;
    if (isMeant && !failure) continue;
    left.push(skipped);
    if (failure)
      notes.push(
        `Git may still skip ${fileList(skipped.files)} in ${skipped.cwd}, where you have edits ` +
          `that it was told not to look for: ${failure}. Parallel Code tries to end that again at ` +
          'the next merge there or at its next start; `git update-index --no-skip-worktree ' +
          '<file>` ends it, too.',
      );
  }
  // This has been done, also where it cannot be written down.
  merge.skipped = left.length > 0 ? left : undefined;
  tryToNote(merge, { skipped: merge.skipped });
  return notes.join(' ') || undefined;
}

/** Has git look at the files again. Resolves to why it did not, if so. */
async function lookAgain({ cwd, files }: SkippedFiles): Promise<string | undefined> {
  try {
    // One that could not be undone, or that someone is at.
    if (await isRebasing(cwd))
      return 'a rebase is unfinished there, and aborting it would otherwise erase them';
    // Git takes none at all where it does not know one of them any more.
    const flagged = new Set(await filesFlagged(cwd, 'sS'));
    await flagFiles(
      cwd,
      '--no-skip-worktree',
      files.filter((file) => flagged.has(file)),
    );
    return undefined;
  } catch (err) {
    logWarn('git', 'could not have git look at files again', { cwd, err: gitErrorText(err) });
    // Of a lock, git goes on to say what else to do about it.
    return gitErrorText(err)
      .split('\n')[0]
      .replace(/^fatal: |\.$/g, '');
  }
}
