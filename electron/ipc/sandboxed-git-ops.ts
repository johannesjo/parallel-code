// Git operations whose porcelain runs git inside submodules, done another way
// in a worktree a Docker agent could write (see sandboxed-worktrees.ts, which
// refuses that porcelain there). A submodule's git dir sits in the worktree,
// so the agent writes its config, and git run inside it runs what that config
// names.

import { isUtf8 } from 'buffer';
import { errMessage, warn as logWarn } from '../log.js';
import { keepsCommitTimes } from './commit-times.js';
import { exec, type GitStep, runGit } from './git-exec.js';
import {
  mergeCommits,
  type MergeStep,
  type MergeTreeResult,
  resolveCommit,
} from './git-merge-tree.js';
import { sandboxedWorktreeOf } from './sandboxed-worktrees.js';

const MAX_OUTPUT = 16 * 1024 * 1024;
const OID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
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
  { signal }: GitStep = {},
): Promise<void> {
  const tail = pathspecs.length ? ['--', ...pathspecs] : [];
  if (!sandboxedWorktreeOf(worktreePath)) {
    await runGit(['add', '-A', ...tail], { cwd: worktreePath, signal });
    return;
  }
  const { stdout } = await runGit(
    [
      'status',
      '--porcelain=v1',
      '-z',
      '--untracked-files=all',
      '--no-renames',
      '--ignore-submodules=dirty',
      ...tail,
    ],
    { cwd: worktreePath, maxBuffer: MAX_OUTPUT, signal },
  );
  // `XY path` entries; an untracked repository is listed as `path/`.
  const paths = stdout
    .split('\0')
    .filter((entry) => entry.length > 3 && !entry.endsWith('/'))
    .map((entry) => entry.slice(3));
  for (let i = 0; i < paths.length; i += PATHS_PER_CALL) {
    await runGit(
      ['update-index', '--add', '--remove', '--', ...paths.slice(i, i + PATHS_PER_CALL)],
      { cwd: worktreePath, signal },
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

export async function isAncestor(cwd: string, ancestor: string, commit: string): Promise<boolean> {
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
 * Whether git signs the commits it writes here: `commit.gpgSign` has
 * `git commit`, `git merge` and `git rebase` sign theirs, though not
 * `git commit-tree`.
 */
async function signsCommits(cwd: string): Promise<boolean> {
  const { stdout } = await exec('git', ['config', '--type=bool', '--get', 'commit.gpgSign'], {
    cwd,
  }).catch(() => ({ stdout: '' }));
  return stdout.trim() === 'true';
}

/**
 * `git commit-tree`, with the message on stdin. Given as an argument, an empty
 * one would have git wait for one on stdin, one without a final newline would
 * get one, and a long one would not fit. The commit is written in UTF-8, the
 * encoding the message arrives in, whatever `i18n.commitEncoding` says. Signing
 * can wait for a passphrase, so `step` can stop it.
 */
async function commitTree(
  cwd: string,
  tree: string,
  parents: readonly string[],
  message: string | Buffer,
  { sign, env, ...step }: { sign: boolean; env?: NodeJS.ProcessEnv } & GitStep,
): Promise<string> {
  const { stdout } = await runGit(
    [
      '-c',
      'i18n.commitEncoding=UTF-8',
      'commit-tree',
      ...parents.flatMap((parent) => ['-p', parent]),
      sign ? '-S' : '--no-gpg-sign',
      '-F',
      '-',
      tree,
    ],
    { cwd, input: message, ...(env ? { env: { ...process.env, ...env } } : {}), ...step },
  );
  return stdout.trim();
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
  /** `env` is for the merge commit, such as the dates to give it. */
  { env, ...step }: { env?: NodeJS.ProcessEnv } & GitStep = {},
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
    const merged = await mergeCommits(cwd, head, theirsId, step);
    if (merged.kind === 'conflicts') throw new MergeConflictsError(merged.files);
    if (merged.kind === 'unknown') throw new Error(`git merge-tree failed: ${merged.reason}`);
    if (mode === 'squash') {
      await updateCheckout(cwd, head, merged.tree, step);
      return;
    }
    const [branch, sign] = await Promise.all([currentBranch(cwd), signsCommits(cwd)]);
    const message = `Merge branch '${theirs}'${branch ? ` into ${branch}` : ''}\n`;
    const options = { sign, env, ...step };
    target = await commitTree(cwd, merged.tree, [head, theirsId], message, options);
  }
  await moveHead(cwd, head, target, `merge ${theirs}`, step);
}

/**
 * Moves the index and files from commit `from` to `to`, as a fast-forward
 * moves them: uncommitted changes to files the move leaves alone stay, and git
 * changes nothing when it would touch one.
 */
async function updateCheckout(
  cwd: string,
  from: string,
  to: string,
  { signal }: GitStep = {},
): Promise<void> {
  // As git does first: a file whose timestamp changed but not its content
  // would read as changed, and stop the move.
  await runGit(['update-index', '-q', '--ignore-submodules', '--refresh'], { cwd, signal }).catch(
    () => undefined,
  );
  await runGit(['read-tree', '-m', '-u', from, to], { cwd, signal });
}

/**
 * Moves HEAD from `head` to `target` and the checkout with it (see
 * `updateCheckout`), and records `head` in ORIG_HEAD for undoing the move, as
 * `git merge` and `git rebase` do.
 */
async function moveHead(
  cwd: string,
  head: string,
  target: string,
  reflog: string,
  step: GitStep,
): Promise<void> {
  await updateCheckout(cwd, head, target, step);
  try {
    await exec('git', ['update-ref', '-m', reflog, 'HEAD', target, head], { cwd });
  } catch (err) {
    // HEAD moved meanwhile, or its branch is locked: put the files back where
    // HEAD is now.
    const now = (await resolveCommit(cwd, 'HEAD')) ?? head;
    await updateCheckout(cwd, target, now).catch((undo: unknown) =>
      logWarn('git', 'Could not put the files back after HEAD did not move', {
        error: errMessage(undo),
      }),
    );
    throw err;
  }
  // Replacing ORIG_HEAD, not a ref it links to: the agent can write it.
  await exec('git', ['update-ref', '--no-deref', 'ORIG_HEAD', head], { cwd }).catch(
    (err: unknown) => logWarn('git', 'Could not record ORIG_HEAD', { error: errMessage(err) }),
  );
}

interface Replayed {
  id: string;
  parent: string;
  tree: string;
  /** `onto` has its change already, as a cherry-pick of it. */
  picked: boolean;
  /** GIT_AUTHOR_* for the replayed commit, so it keeps its author and date. */
  author: { GIT_AUTHOR_NAME: string; GIT_AUTHOR_EMAIL: string; GIT_AUTHOR_DATE: string };
  /** As stored, but in UTF-8 when the commit names another encoding. */
  message: Buffer;
}

const REPLAYED_FORMAT = ['%m', '%H', '%P', '%T', '%an', '%ae', '%ad', '%B'].join('%x00');
const REPLAYED_FIELDS = 8;

/**
 * A header field of a commit as text. `--encoding=UTF-8` converts a commit
 * that names its encoding; one that names none git takes as UTF-8, though old
 * tools wrote Latin-1 there, which `git rebase` copies byte for byte. Such a
 * name is written back in UTF-8 rather than as replacement characters.
 */
function headerText(field: Buffer): string {
  return isUtf8(field) ? field.toString('utf8') : field.toString('latin1');
}

function splitAtNul(output: Buffer): Buffer[] {
  const fields: Buffer[] = [];
  let start = 0;
  for (let end = output.indexOf(0); end !== -1; end = output.indexOf(0, start)) {
    fields.push(output.subarray(start, end));
    start = end + 1;
  }
  fields.push(output.subarray(start));
  return fields;
}

/**
 * The commits a rebase of `head` onto `onto` looks at, oldest first, chosen as
 * `git rebase` chooses them: no merge commits, and those whose change `onto`
 * already has (a cherry-pick of it) marked. Text comes in UTF-8, whatever the
 * commits or the config name; a message as bytes, so that one in no valid
 * encoding is replayed as it was.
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
      '--cherry-mark',
      '--no-show-signature',
      '--encoding=UTF-8',
      '-z',
      '--date=raw',
      `--format=${REPLAYED_FORMAT}`,
      `${onto}...${head}`,
      '--',
    ],
    { cwd, maxBuffer: MAX_OUTPUT, encoding: 'buffer' },
  );
  // Fields end in NUL, and so does each commit's last.
  const fields = splitAtNul(stdout);
  const commits: Replayed[] = [];
  for (let i = 0; i + REPLAYED_FIELDS < fields.length; i += REPLAYED_FIELDS) {
    const [mark, id, parent, tree, name, email, date] = fields
      .slice(i, i + REPLAYED_FIELDS - 1)
      .map(headerText);
    // A NUL in a message would shift every field after it.
    if (!OID.test(id) || !OID.test(tree) || (parent !== '' && !OID.test(parent))) {
      throw new Error('Unexpected output from git log');
    }
    if (!parent) throw new Error(`Cannot rebase ${id}: it has no parent commit to replay it from`);
    commits.push({
      id,
      parent,
      tree,
      picked: mark === '=',
      author: { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: `@${date}` },
      message: fields[i + REPLAYED_FIELDS - 1],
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

/** Writes the commit `replayOnto` merges from, which nothing keeps: any identity will do. */
const SCRATCH_IDENTITY = {
  GIT_AUTHOR_NAME: 'Parallel Code',
  GIT_AUTHOR_EMAIL: 'rebase@parallel-code.invalid',
  GIT_AUTHOR_DATE: '@0 +0000',
  GIT_COMMITTER_NAME: 'Parallel Code',
  GIT_COMMITTER_EMAIL: 'rebase@parallel-code.invalid',
  GIT_COMMITTER_DATE: '@0 +0000',
};

/**
 * Replays the commit `id` onto the files of `tipTree` in memory, as a
 * cherry-pick replays it: merged with the commit's parent as the base.
 */
export async function replayOnto(
  cwd: string,
  { id, parent }: { id: string; parent: string },
  tipTree: string,
  step: MergeStep,
): Promise<MergeTreeResult> {
  // merge-tree finds the merge base itself, and takes one only since Git 2.40.
  // A commit of the tip's files on the commit's parent makes that parent the base.
  const ours = await commitTree(cwd, tipTree, [parent], 'rebase\n', {
    sign: false,
    env: SCRATCH_IDENTITY,
    ...step,
  });
  return mergeCommits(cwd, ours, id, step);
}

/** The files `replayOnto` makes. Conflicts throw `MergeConflictsError`. */
async function replayTree(
  cwd: string,
  commit: Replayed,
  tipTree: string,
  step: GitStep,
): Promise<string> {
  const merged = await replayOnto(cwd, commit, tipTree, step);
  if (merged.kind === 'conflicts') throw new MergeConflictsError(merged.files);
  if (merged.kind === 'unknown') throw new Error(`git merge-tree failed: ${merged.reason}`);
  return merged.tree;
}

/**
 * `git rebase onto`, for a worktree a Docker agent could write. `git rebase`
 * writes its todo list to the worktree's git dir and reads it back to run it,
 * and a sub-task's agent can write that git dir: an `exec` line it swapped in
 * would run on the host. Here each commit is replayed in memory instead, each
 * keeping its author, date and message, signed when `commit.gpgSign` says to,
 * and the checkout then moves to the result as a fast-forward moves it.
 * Conflicts throw `MergeConflictsError` and change nothing; so does any other
 * failure before the checkout moves.
 *
 * Where it differs from `git rebase`: commits come out in UTF-8, though a
 * message keeps its text; and the author goes through git's checks again, so
 * one with an empty name fails, quotes and some other punctuation at either
 * end of a name or email are dropped, and a `-0000` time zone becomes `+0000`.
 */
export async function rebaseWithoutTodo(
  cwd: string,
  onto: string,
  step: GitStep = {},
): Promise<void> {
  const [head, ontoId] = await Promise.all([resolveCommit(cwd, 'HEAD'), resolveCommit(cwd, onto)]);
  if (!head) throw new Error('HEAD is not a commit');
  if (!ontoId) throw new Error(`${onto} is not a commit`);
  if (await isAncestor(cwd, ontoId, head)) return; // Already up to date.
  const [commits, sign, ontoTree, keepTimes] = await Promise.all([
    commitsToReplay(cwd, ontoId, head),
    signsCommits(cwd),
    treeOf(cwd, ontoId),
    keepsCommitTimes(),
  ]);
  // Most parents are among the commits replayed, so their trees are known.
  const trees = new Map(commits.map((commit) => [commit.id, commit.tree]));
  const startedEmpty = async (commit: Replayed): Promise<boolean> => {
    let parentTree = trees.get(commit.parent);
    if (parentTree === undefined) {
      parentTree = await treeOf(cwd, commit.parent);
      trees.set(commit.parent, parentTree);
    }
    return commit.tree === parentTree;
  };
  let tip = ontoId;
  let tipTree = ontoTree;
  for (const commit of commits) {
    // Already in `onto`, or in the tip once replayed: git drops the commit,
    // unless it changed nothing to begin with.
    if (commit.picked && !(await startedEmpty(commit))) continue;
    const tree = await replayTree(cwd, commit, tipTree, step);
    if (tree === tipTree && !(await startedEmpty(commit))) continue;
    const { author, message } = commit;
    const env = keepTimes ? { ...author, GIT_COMMITTER_DATE: author.GIT_AUTHOR_DATE } : author;
    tip = await commitTree(cwd, tree, [tip], message, { sign, env, ...step });
    tipTree = tree;
  }
  await moveHead(cwd, head, tip, `rebase onto ${onto}`, step);
}
