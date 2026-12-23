// Merging around edits that git was told not to look for; see `hiddenEdits`. Git erases them all
// when it sets other changes aside with `git stash push`, when it aborts a rebase and, unless it is
// an old one, when it cannot finish a merge, for whatever reason. A file with a second flag,
// `--skip-worktree`, it leaves alone, so they get that one for as long as a merge takes.

import fs from 'fs';
import { warn as logWarn } from '../log.js';
import { fileList } from '../shared/file-list.js';
import { exec, gitErrorText, type GitStep } from './git-exec.js';
import { BRIEFLY, mergeTrees } from './git-merge-tree.js';
import { filesFlagged, filesIn, flagFiles, hiddenEdits } from './git-undo.js';
import { noteMerge, type SkippedFiles, tryToNote, type UnfinishedMerge } from './merge-journal.js';
import { isAncestor } from './sandboxed-git-ops.js';

/** Whether a checkout may leave files out. There, git takes that second flag off a file itself. */
function isSparse(cwd: string): Promise<boolean> {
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

/** The files that git writes for that, as far as it can tell. */
async function filesWritten(
  cwd: string,
  { operation, from, to, signal }: BringIn,
): Promise<Set<string>> {
  // A rebase starts from the base's files, unless the branch has all of its commits.
  if (operation === 'rebase')
    return new Set((await isAncestor(cwd, to, from)) ? [] : await filesIn(cwd, [from, to]));
  const merged = await mergeTrees(cwd, from, to, { ...BRIEFLY, signal });
  const range = merged.kind === 'unknown' ? [`${from}...${to}`] : [from, merged.tree];
  // The checkout may have to switch to `from` first.
  return new Set([...(await filesIn(cwd, ['HEAD', from])), ...(await filesIn(cwd, range))]);
}

/** Refuses because of such edits to `files`, which nothing else shows. */
function refusal(why: string, files: readonly string[]): Error {
  const [it, that] = files.length === 1 ? ['it', 'that file'] : ['them', 'those files'];
  return new Error(
    `${why} Commit ${it} by name, or move your edits first: Git was told to take ${that} as ` +
      'unchanged (git update-index --assume-unchanged), so `git status` and `git commit -a` ' +
      'leave them out.',
  );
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
  const hidden = await hiddenEdits(cwd);
  if (hidden.length === 0) return [];
  const staged = hidden.filter((file) => others.includes(file));
  if (staged.length > 0)
    throw refusal(
      `Git cannot set aside staged changes to ${fileList(staged)} in ${cwd} with later edits on top.`,
      staged,
    );
  const written = await filesWritten(cwd, bringIn);
  const changed = hidden.filter((file) => written.has(file));
  if (changed.length > 0)
    throw refusal(
      `This ${operation} has to write ${fileList(changed)} in ${cwd}, but you have edits there.`,
      changed,
    );
  if (!(await isSparse(cwd))) return hidden;
  // Undoing a rebase saves them in a stash.
  if (operation === 'rebase') return [];
  throw refusal(
    `Git can erase your edits to ${fileList(hidden)} when a merge stops in ${cwd}, a sparse checkout.`,
    hidden,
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
 * Ends `skipFiles`, for one checkout or for all of them. Resolves to what to tell the user, if
 * anything.
 */
export async function endSkip(merge: UnfinishedMerge, cwd?: string): Promise<string | undefined> {
  const left: SkippedFiles[] = [];
  const notes: string[] = [];
  for (const skipped of merge.skipped ?? []) {
    if (cwd !== undefined && skipped.cwd !== cwd) left.push(skipped);
    else if (fs.existsSync(skipped.cwd)) notes.push(...(await endSkipIn(skipped)));
  }
  if (merge.skipped) tryToNote(merge, { skipped: left.length > 0 ? left : undefined });
  return notes.join(' ') || undefined;
}

async function endSkipIn({ cwd, files }: SkippedFiles): Promise<string[]> {
  try {
    // Git takes none at all where it does not know one of them any more.
    const flagged = new Set(await filesFlagged(cwd, 'sS'));
    await flagFiles(
      cwd,
      '--no-skip-worktree',
      files.filter((file) => flagged.has(file)),
    );
    return [];
  } catch (err) {
    logWarn('git', 'could not have git look at files again', { cwd, err: gitErrorText(err) });
    return [
      `Git may still skip ${fileList(files)} in ${cwd}, where you have edits that it was told not ` +
        'to look for; `git update-index --no-skip-worktree <file>` ends that.',
    ];
  }
}
