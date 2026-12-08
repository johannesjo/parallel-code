// Git operations whose porcelain runs git inside submodules, done another way
// in a worktree a Docker agent could write (see sandboxed-worktrees.ts, which
// refuses that porcelain there). A submodule's git dir sits in the worktree,
// so the agent writes its config, and git run inside it runs what that config
// names.

import { exec } from './git-exec.js';
import { mergeTrees, resolveCommit } from './git-merge-tree.js';
import { sandboxedWorktreeOf } from './sandboxed-worktrees.js';

const MAX_OUTPUT = 16 * 1024 * 1024;
// Paths per update-index call, well inside Windows' command-line limit.
const PATHS_PER_CALL = 100;

/**
 * `git add -A [-- pathspecs]` in `worktreePath`. `git add` asks every
 * submodule the pathspecs match whether its files changed, by running git
 * inside it. So in a worktree a Docker agent could write, `git status`, told
 * on its command line to leave submodules alone, lists the changes and
 * `git update-index` stages them: it reads a submodule's commit but runs
 * nothing there. A repository the worktree does not track stays out there.
 */
export async function stageAll(
  worktreePath: string,
  pathspecs: readonly string[] = [],
): Promise<void> {
  const tail = pathspecs.length ? ['--', ...pathspecs] : [];
  if (!sandboxedWorktreeOf(worktreePath)) {
    await exec('git', ['add', '-A', ...tail], { cwd: worktreePath });
    return;
  }
  const { stdout } = await exec(
    'git',
    [
      'status',
      '--porcelain=v1',
      '-z',
      '--untracked-files=all',
      '--no-renames',
      '--ignore-submodules=dirty',
      ...tail,
    ],
    { cwd: worktreePath, maxBuffer: MAX_OUTPUT },
  );
  // `XY path` entries; an untracked repository is listed as `path/`.
  const paths = stdout
    .split('\0')
    .filter((entry) => entry.length > 3 && !entry.endsWith('/'))
    .map((entry) => entry.slice(3));
  for (let i = 0; i < paths.length; i += PATHS_PER_CALL) {
    await exec(
      'git',
      ['update-index', '--add', '--remove', '--', ...paths.slice(i, i + PATHS_PER_CALL)],
      { cwd: worktreePath },
    );
  }
}

/** A merge that stopped on conflicts and changed nothing. */
export class MergeConflictsError extends Error {
  constructor(readonly files: string[]) {
    super(`Merge conflicts in ${files.join(', ')}`);
    this.name = 'MergeConflictsError';
  }
}

async function isAncestor(cwd: string, ancestor: string, commit: string): Promise<boolean> {
  try {
    await exec('git', ['merge-base', '--is-ancestor', ancestor, commit], { cwd });
    return true;
  } catch (err) {
    if ((err as { code?: unknown }).code === 1) return false;
    throw err;
  }
}

async function currentBranch(cwd: string): Promise<string | null> {
  const { stdout } = await exec('git', ['symbolic-ref', '--short', '-q', 'HEAD'], { cwd }).catch(
    () => ({ stdout: '' }),
  );
  return stdout.trim() || null;
}

/**
 * `git merge [--ff-only | --squash] -- theirs`, for a worktree a Docker agent
 * could write. `git merge` runs `git stash create` first, which asks every
 * submodule whether its files changed by running git inside it. Here the merge
 * is made from the commits alone (`merge-tree`, or a fast-forward), and the
 * checkout moves to it as a fast-forward moves it: uncommitted changes the
 * merge does not touch stay, and git changes nothing when it would touch one.
 * Conflicts throw `MergeConflictsError`, leaving the checkout as it was. A
 * squash leaves the result staged for the caller to commit, as git does.
 */
export async function mergeWithoutStash(
  cwd: string,
  theirs: string,
  mode: 'ff-only' | 'merge' | 'squash',
): Promise<void> {
  const [head, theirsId] = await Promise.all([
    resolveCommit(cwd, 'HEAD'),
    resolveCommit(cwd, theirs),
  ]);
  if (!head) throw new Error('HEAD is not a commit');
  if (!theirsId) throw new Error(`${theirs} is not a commit`);
  if (await isAncestor(cwd, theirsId, head)) return; // Already up to date.
  let target: string;
  if (mode !== 'squash' && (await isAncestor(cwd, head, theirsId))) {
    target = theirsId;
  } else if (mode === 'ff-only') {
    throw new Error(`Not possible to fast-forward to ${theirs}`);
  } else {
    const merged = await mergeTrees(cwd, head, theirsId);
    if (merged.kind === 'conflicts') throw new MergeConflictsError(merged.files);
    if (merged.kind === 'unknown') throw new Error(`git merge-tree failed: ${merged.reason}`);
    if (mode === 'squash') {
      await exec('git', ['read-tree', '-m', '-u', head, merged.tree], { cwd });
      return;
    }
    const branch = await currentBranch(cwd);
    const message = `Merge branch '${theirs}'${branch ? ` into ${branch}` : ''}`;
    const { stdout } = await exec(
      'git',
      ['commit-tree', merged.tree, '-p', head, '-p', theirsId, '-m', message],
      { cwd },
    );
    target = stdout.trim();
  }
  await exec('git', ['read-tree', '-m', '-u', head, target], { cwd });
  try {
    await exec('git', ['update-ref', '-m', `merge ${theirs}`, 'HEAD', target, head], { cwd });
  } catch (err) {
    // HEAD moved meanwhile: put the files back where it is.
    await exec('git', ['read-tree', '-m', '-u', target, head], { cwd }).catch(() => undefined);
    throw err;
  }
}

/**
 * Where HEAD is before a rebase, for `undoStoppedRebase`: the branch it is on,
 * or the commit when detached.
 */
export async function rebaseStart(cwd: string): Promise<string> {
  const branch = await currentBranch(cwd);
  if (branch) return branch;
  const head = await resolveCommit(cwd, 'HEAD');
  if (!head) throw new Error('HEAD is not a commit');
  return head;
}

/**
 * Undo a rebase that stopped, in a worktree a Docker agent could write.
 * `git rebase --abort` would apply an autostash recorded in the worktree's git
 * dir, which a sub-task's agent can write, and applying one runs git inside
 * submodules. `--quit` keeps such a stash in the stash list instead, and a
 * forced checkout of `start` puts the branch's files back. When no rebase is
 * in progress nothing is touched, so uncommitted changes are never lost here.
 */
export async function undoStoppedRebase(cwd: string, start: string): Promise<void> {
  try {
    await exec('git', ['rebase', '--quit'], { cwd });
  } catch {
    return;
  }
  await exec('git', ['checkout', '-q', '-f', start], { cwd });
}
