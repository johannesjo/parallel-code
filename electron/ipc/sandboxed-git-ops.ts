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
  await moveHead(cwd, head, target, `merge ${theirs}`);
}

/**
 * Moves HEAD from `head` to `target` and the checkout with it, as a
 * fast-forward moves them: uncommitted changes to files the move leaves alone
 * stay, and git changes nothing when it would touch one.
 */
async function moveHead(cwd: string, head: string, target: string, reflog: string): Promise<void> {
  await exec('git', ['read-tree', '-m', '-u', head, target], { cwd });
  try {
    await exec('git', ['update-ref', '-m', reflog, 'HEAD', target, head], { cwd });
  } catch (err) {
    // HEAD moved meanwhile: put the files back where it is.
    await exec('git', ['read-tree', '-m', '-u', target, head], { cwd }).catch(() => undefined);
    throw err;
  }
}

interface Replayed {
  id: string;
  parent: string;
  tree: string;
  /** GIT_AUTHOR_* for the replayed commit, so it keeps its author and date. */
  author: { GIT_AUTHOR_NAME: string; GIT_AUTHOR_EMAIL: string; GIT_AUTHOR_DATE: string };
  message: string;
}

const REPLAYED_FORMAT = ['%H', '%P', '%T', '%an', '%ae', '%ad', '%B'].join('%x00');
const REPLAYED_FIELDS = 7;

/**
 * The commits a rebase of `head` onto `onto` replays, oldest first, picked as
 * `git rebase` picks them: no merge commits, and none whose change `onto`
 * already has (a cherry-pick of it).
 */
async function commitsToReplay(cwd: string, onto: string, head: string): Promise<Replayed[]> {
  const { stdout } = await exec(
    'git',
    [
      'log',
      '--reverse',
      '--topo-order',
      '--no-merges',
      '--right-only',
      '--cherry-pick',
      '--no-show-signature',
      '-z',
      '--date=raw',
      `--format=${REPLAYED_FORMAT}`,
      `${onto}...${head}`,
      '--',
    ],
    { cwd, maxBuffer: MAX_OUTPUT },
  );
  // Fields end in NUL, and so does each commit's last.
  const fields = stdout.split('\0');
  const commits: Replayed[] = [];
  for (let i = 0; i + REPLAYED_FIELDS < fields.length; i += REPLAYED_FIELDS) {
    const [id, parent, tree, name, email, date, message] = fields.slice(i, i + REPLAYED_FIELDS);
    if (!parent) throw new Error(`Cannot rebase ${id}: it has no parent commit to replay it from`);
    commits.push({
      id,
      parent,
      tree,
      author: { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: `@${date}` },
      message,
    });
  }
  return commits;
}

async function treeOf(cwd: string, commit: string): Promise<string> {
  const { stdout } = await exec(
    'git',
    ['rev-parse', '--verify', '--end-of-options', `${commit}^{tree}`],
    { cwd },
  );
  return stdout.trim();
}

async function commitTree(cwd: string, args: string[], env: Record<string, string>) {
  const { stdout } = await exec('git', ['commit-tree', ...args], {
    cwd,
    env: { ...process.env, ...env },
  });
  return stdout.trim();
}

/**
 * Replays `commit` onto `tip` as a cherry-pick would: its parent is the merge
 * base. Null when the change is already in `tip`, as for a commit that
 * becomes empty, which git drops; one that started empty is kept.
 */
async function replayCommit(
  cwd: string,
  commit: Replayed,
  tip: string,
  tipTree: string,
): Promise<{ id: string; tree: string } | null> {
  // merge-tree finds the merge base itself. A commit of the tip's files on
  // the commit's parent makes that parent the base.
  const { GIT_AUTHOR_NAME, GIT_AUTHOR_EMAIL, GIT_AUTHOR_DATE } = commit.author;
  const ours = await commitTree(
    cwd,
    [tipTree, '-p', commit.parent, '--no-gpg-sign', '-m', 'rebase'],
    {
      ...commit.author,
      GIT_COMMITTER_NAME: GIT_AUTHOR_NAME,
      GIT_COMMITTER_EMAIL: GIT_AUTHOR_EMAIL,
      GIT_COMMITTER_DATE: GIT_AUTHOR_DATE,
    },
  );
  const merged = await mergeTrees(cwd, ours, commit.id);
  if (merged.kind === 'conflicts') throw new MergeConflictsError(merged.files);
  if (merged.kind === 'unknown') throw new Error(`git merge-tree failed: ${merged.reason}`);
  if (merged.tree === tipTree && commit.tree !== (await treeOf(cwd, commit.parent))) return null;
  const id = await commitTree(cwd, [merged.tree, '-p', tip, '-m', commit.message], commit.author);
  return { id, tree: merged.tree };
}

/**
 * `git rebase onto`, for a worktree a Docker agent could write. `git rebase`
 * writes its todo list to the worktree's git dir and reads it back to run it,
 * and a sub-task's agent can write that git dir: an `exec` line it swapped in
 * would run on the host. Here each commit is replayed in memory instead, each
 * keeping its author, date and message, and the checkout then moves to the
 * result as a fast-forward moves it. Conflicts throw `MergeConflictsError`
 * and change nothing; so does any other failure before the checkout moves.
 */
export async function rebaseWithoutTodo(cwd: string, onto: string): Promise<void> {
  const [head, ontoId] = await Promise.all([resolveCommit(cwd, 'HEAD'), resolveCommit(cwd, onto)]);
  if (!head) throw new Error('HEAD is not a commit');
  if (!ontoId) throw new Error(`${onto} is not a commit`);
  if (await isAncestor(cwd, ontoId, head)) return; // Already up to date.
  let tip = ontoId;
  let tipTree = await treeOf(cwd, ontoId);
  for (const commit of await commitsToReplay(cwd, ontoId, head)) {
    const replayed = await replayCommit(cwd, commit, tip, tipTree);
    if (replayed) ({ id: tip, tree: tipTree } = replayed);
  }
  await moveHead(cwd, head, tip, `rebase onto ${onto}`);
}
