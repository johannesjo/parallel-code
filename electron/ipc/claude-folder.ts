// Which files in a worktree's `.claude` folder are somebody's work. The app fills that folder
// itself: it copies in what the main checkout holds and points Claude at a plans folder there.

import fs from 'fs';
import path from 'path';
import { exec, MAX_BUFFER } from './git-exec.js';
import { CLAUDE_SETTINGS_PLACEHOLDER } from './git-worktree.js';
import { onlyPlansDirectorySet } from './plans.js';
import { commonGitDirOf, realOrResolved } from './sandboxed-worktrees.js';

const FOLDER = '.claude/';
const PLANS = '.claude/plans/';
const SETTINGS = '.claude/settings.json';
/** What Claude keeps for this one checkout, such as the permissions the user gave in it. */
const LOCAL_SETTINGS = '.claude/settings.local.json';

/** Whether a path `git status` lists is the `.claude` folder or something in it. */
export function inClaudeFolder(listed: string): boolean {
  return listed.startsWith(FOLDER);
}

/** A regular file's bytes, of `size` if given. Undefined for anything else an agent put there. */
async function regularFile(file: string, size?: number): Promise<Buffer | undefined> {
  let handle: fs.promises.FileHandle;
  try {
    if (!(await fs.promises.lstat(file)).isFile()) return undefined;
    // A link or a pipe that took the file's place since then is not followed or waited for.
    const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
    handle = await fs.promises.open(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  } catch {
    return undefined;
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || (size !== undefined && stat.size !== size)) return undefined;
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

/** Whether the worktree's file is still what the app copied from the main checkout. */
async function sameAsOriginal(copy: string, original: string): Promise<boolean> {
  try {
    // The app copied what a link there points at.
    const { size } = await fs.promises.stat(original);
    const bytes = await regularFile(copy, size);
    return !!bytes && bytes.equals(await fs.promises.readFile(original));
  } catch {
    return false;
  }
}

/** Whether a new file in the folder is nothing the user would miss. */
async function isLeftover(
  relative: string,
  worktreePath: string,
  mainCheckout: string | undefined,
): Promise<boolean> {
  // The Library keeps the newest plan of a closed task, which takes the place of older ones.
  if (relative.startsWith(PLANS) || relative === LOCAL_SETTINGS) return true;
  const file = path.join(worktreePath, relative);
  if (relative === SETTINGS) {
    const text = (await regularFile(file))?.toString('utf8');
    if (text === CLAUDE_SETTINGS_PLACEHOLDER) return true;
  }
  return !!mainCheckout && sameAsOriginal(file, path.join(mainCheckout, relative));
}

/** Whether committed local settings only got the plans folder the app sets. */
async function onlyAppChanged(worktreePath: string): Promise<boolean> {
  const { stdout } = await exec('git', ['show', `HEAD:${LOCAL_SETTINGS}`], { cwd: worktreePath });
  const current = await regularFile(path.join(worktreePath, LOCAL_SETTINGS));
  return !!current && onlyPlansDirectorySet(stdout, current.toString('utf8'));
}

/** The checkout the app copies files into a worktree from, unless it is that one itself. */
export function mainCheckoutOf(worktreePath: string): string | undefined {
  const commonDir = commonGitDirOf(worktreePath);
  if (path.basename(commonDir) !== '.git') return undefined;
  const root = path.dirname(commonDir);
  return root === realOrResolved(worktreePath) ? undefined : root;
}

/**
 * The uncommitted files in the worktree's `.claude` folder that are somebody's work: not plans,
 * not Claude's settings for this one checkout, and not what the app put there itself.
 */
export async function claudeFolderWork(worktreePath: string): Promise<string[]> {
  const { stdout } = await exec(
    'git',
    [
      '--no-optional-locks',
      'status',
      '--porcelain',
      '-z',
      '--no-renames',
      '--untracked-files=all',
      '--ignore-submodules=none',
      '--',
      FOLDER,
    ],
    { cwd: worktreePath, maxBuffer: MAX_BUFFER },
  );
  const mainCheckout = mainCheckoutOf(worktreePath);
  const work: string[] = [];
  for (const entry of stdout.split('\0').filter(Boolean)) {
    const relative = entry.slice(3);
    const isNew = entry.startsWith('??') || entry.startsWith('A');
    const leftover = isNew
      ? await isLeftover(relative, worktreePath, mainCheckout)
      : relative === LOCAL_SETTINGS && (await onlyAppChanged(worktreePath));
    if (!leftover) work.push(relative);
  }
  return work;
}
