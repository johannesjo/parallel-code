import path from 'path';
import { getMainBranch } from './git.js';
import { exec, MAX_BUFFER } from './git-exec.js';
import { listRemotes } from './git-remotes.js';
import { findNestedRepos } from './nested-repos.js';
import {
  fetchPrHead,
  isGhAuthError,
  isGhMissingError,
  isPrUrl,
  listOpenPrUrlsForBranch,
} from './pr-checks.js';
import type { BranchPrDetectionResult, NestedRepo, TaskExtraPr } from './shared-types.js';

/** `failedRepos` entry for the task's own repository. */
const OWN_REPO = '.';

/**
 * Open PRs of a task: the first PR of its branch is the primary one, the rest
 * and the PRs of its nested repositories' checked-out branches are extras.
 * A missing or logged-out `gh` propagates so callers can disable detection;
 * any other failure only loses that repository's PRs and lists it in `failedRepos`.
 * A branch without PRs falls back to the PRs of the names it was pushed under,
 * then to `task.printedPrUrl`, a PR link the task's agent printed, if it belongs to the task
 * and is open or merged.
 */
export async function detectTaskPrs(
  worktreePath: string,
  branchName: string,
  { printedPrUrl, baseBranch }: TaskPrHints = {},
): Promise<Omit<BranchPrDetectionResult, 'unavailable'>> {
  const [own, nested] = await Promise.all([
    listOpenPrUrlsForBranch(worktreePath, branchName).catch((err: unknown) => {
      if (isGhUnavailable(err)) throw err;
      console.warn('Failed to detect PRs of the task repository:', err);
      return null;
    }),
    findNestedRepos(worktreePath).then((repos) =>
      Promise.all(repos.map((repo) => nestedRepoPrs(worktreePath, repo))),
    ),
  ]);
  let ownUrls =
    own?.length === 0 ? await prsUnderPushedNames(worktreePath, branchName, baseBranch) : own;
  // Also after a failed pushed-name lookup: the printed link may still prove the PR.
  if (own?.length === 0 && !ownUrls?.length && printedPrUrl) {
    const printedUrls = await printedPrOfTask(worktreePath, branchName, {
      url: printedPrUrl,
      baseBranch,
    });
    ownUrls = printedUrls?.length ? printedUrls : ownUrls && printedUrls;
  }
  const [url = null, ...otherUrls] = ownUrls ?? [];
  const extras: TaskExtraPr[] = [
    ...otherUrls.map((extraUrl) => ({ url: extraUrl })),
    ...nested.flatMap((n) => n.prs ?? []),
  ];
  const failedRepos = [
    ...(ownUrls ? [] : [OWN_REPO]),
    ...nested.flatMap((n) => (n.prs ? [] : [n.name])),
  ];
  return failedRepos.length > 0 ? { url, extras, failedRepos } : { url, extras };
}

/** What the app knows of the task beyond its branch. */
export interface TaskPrHints {
  /** A PR link the task's agent printed. */
  printedPrUrl?: string;
  /** The branch the task is based on. */
  baseBranch?: string;
}

/** A PR link the task's agent printed, and the branch the task is based on. */
interface PrintedPr {
  url: string;
  baseBranch?: string;
}

/**
 * The printed PR as the task's only PR if it is open or merged and its head
 * commit is the task's own. That catches a PR pushed under another branch name,
 * which `--head` cannot match, also once it merged, maybe before any probe saw
 * it open. Null when GitHub could not be asked, so it is retried.
 */
async function printedPrOfTask(
  worktreePath: string,
  branchName: string,
  { url: prUrl, baseBranch }: PrintedPr,
): Promise<string[] | null> {
  if (!isPrUrl(prUrl)) return notOwn('not a PR link', { prUrl });
  let pr: Awaited<ReturnType<typeof fetchPrHead>>;
  try {
    pr = await fetchPrHead(prUrl);
  } catch (err) {
    // Retrying cannot fix a PR gh cannot see, or a host it is not logged into.
    if (isGhAuthError(err) || isGhNotFoundError(err))
      return notOwn('gh cannot see it', { prUrl, err });
    console.warn('[pr-checks] printed PR lookup failed:', prUrl, err);
    return null;
  }
  // A PR closed unmerged is abandoned work.
  if ((pr.state !== 'OPEN' && pr.state !== 'MERGED') || !pr.headRefOid)
    return notOwn('neither open nor merged', { prUrl, state: pr.state });
  // The base branch's PR, such as a coordinator's, holds no commit of the task's own.
  if (pr.headRefName === baseBranch) return notOwn('PR of the base branch', { prUrl, baseBranch });
  const refs = await refsContaining(worktreePath, pr.headRefOid);
  const ownRef = `refs/heads/${branchName}`;
  const names = new Set([branchName, pr.headRefName]);
  // A local or pushed copy of the task branch or the PR head; any other ref
  // holding the commit, such as a coordinator's branch or main, makes it shared work.
  const isCopy = (ref: string) =>
    ref.startsWith('refs/heads/')
      ? names.has(ref.slice('refs/heads/'.length))
      : names.has(ref.split('/').slice(3).join('/'));
  const others = refs.filter((ref) => !isCopy(ref));
  if (
    refs.includes(ownRef) &&
    (others.length === 0 || (await heldByMergeOnly(worktreePath, ownRef, pr, others)))
  ) {
    try {
      if (await madeByBranch(worktreePath, ownRef, pr.headRefOid)) return [prUrl];
    } catch (err) {
      console.warn('[pr-checks] could not read the task branch reflog:', err);
      return null;
    }
    return notOwn('the task branch did not make its head', { prUrl, branchName });
  }
  return notOwn('other branches hold its head', {
    prUrl,
    branchName,
    headRefName: pr.headRefName,
    refs,
  });
}

/**
 * Whether `others` hold a merged PR's head only through its merge commit, as
 * the base branch does once that commit is fetched, while the task branch holds
 * the head by its own commits. Not when the task branch got it from the base
 * branch too, as one created after the merge does, nor when the base branch
 * held it before the merge or got it by a push (merge commit = head).
 */
async function heldByMergeOnly(
  worktreePath: string,
  ownRef: string,
  pr: { state: string; headRefOid: string; mergeCommitOid: string },
  others: string[],
): Promise<boolean> {
  const merge = pr.mergeCommitOid;
  if (pr.state !== 'MERGED' || !merge || merge === pr.headRefOid) return false;
  if (!(await isOnOwnLine(worktreePath, ownRef, pr.headRefOid, `${merge}^1`))) return false;
  const merged = new Set(await refsContaining(worktreePath, merge));
  return others.every((ref) => merged.has(ref));
}

/**
 * Whether `sha` is on the branch's first-parent line and not on `base`: a
 * commit the branch itself pointed at, which stays on that line when the
 * branch merges another one in. What a merge brought in is off it, so a branch
 * created from the base branch after `sha` was merged there lacks it. False
 * when `base` is missing, as for a merge commit that was not fetched.
 */
async function isOnOwnLine(
  worktreePath: string,
  ownRef: string,
  sha: string,
  base: string,
): Promise<boolean> {
  try {
    return (
      await gitLines(worktreePath, ['rev-list', '--first-parent', ownRef, `^${base}`])
    ).includes(sha);
  } catch {
    return false;
  }
}

/**
 * Open PRs of the task branch pushed under another name, as in
 * `git push origin HEAD:2026-12-02-fix-login` for repositories that dictate branch names.
 * Found locally from the remote branches at the task's tip, so it costs GitHub
 * nothing when there are none. Null when they could not be listed, so it is retried.
 */
async function prsUnderPushedNames(
  worktreePath: string,
  branchName: string,
  baseBranch: string | undefined,
): Promise<string[] | null> {
  let names: string[];
  try {
    names = await pushedNames(worktreePath, branchName, baseBranch);
  } catch (err) {
    console.warn('[pr-checks] could not list the names the task branch was pushed under:', err);
    return null;
  }
  const listed = await Promise.all(
    // Fork owners and the head name are still checked per name.
    names.map((name) =>
      listOpenPrUrlsForBranch(worktreePath, name).catch((err: unknown) => {
        if (isGhUnavailable(err)) throw err;
        console.warn('[pr-checks] PR lookup of a pushed name failed:', name, err);
        return null;
      }),
    ),
  );
  if (listed.includes(null)) return null;
  return [...new Set(listed.flatMap((urls) => urls ?? []))];
}

/**
 * Names of remote branches at the task's tip other than its own, base and main.
 * None unless only copies of the task branch hold the tip: a task without
 * commits of its own shares it with its base and must not take another branch's PR.
 * shortcut: sub-task branches built on the tip block it too, so such a task's PR
 * is missed — telling them apart needs the base's tip compared with the task's.
 */
async function pushedNames(
  worktreePath: string,
  branchName: string,
  baseBranch: string | undefined,
): Promise<string[]> {
  // Without remotes nothing was pushed, and no name would list a PR.
  if (!(await listRemotes(worktreePath)).trim()) return [];
  const ownRef = `refs/heads/${branchName}`;
  // No line, not an error, when the task branch is gone. The pattern also
  // matches refs below it, hence the exact name.
  const tip = (
    await gitLines(worktreePath, ['for-each-ref', '--format=%(refname) %(objectname)', ownRef])
  )
    .find((line) => line.startsWith(`${ownRef} `))
    ?.slice(ownRef.length + 1);
  if (!tip) return [];
  const remoteRefs = await gitLines(worktreePath, [
    'for-each-ref',
    '--points-at',
    tip,
    '--format=%(refname)',
    'refs/remotes',
  ]);
  const others = (skip: (string | undefined)[]) =>
    new Set(remoteRefs.map(remoteBranchName).filter((name) => !skip.includes(name)));
  if (others([branchName, 'HEAD']).size === 0) return [];
  // A base given as a remote branch such as `origin/release` is `release` on every remote.
  const remotes = new Set(remoteRefs.map((ref) => ref.split('/')[2]));
  const baseRemote = baseBranch?.split('/')[0];
  const baseName =
    baseRemote && remotes.has(baseRemote) ? baseBranch?.slice(baseRemote.length + 1) : undefined;
  const names = others([
    branchName,
    'HEAD',
    baseBranch,
    baseName,
    await getMainBranch(worktreePath),
  ]);
  if (names.size === 0) return [];
  const holders = await gitLines(worktreePath, [
    'for-each-ref',
    '--contains',
    tip,
    '--format=%(refname)',
    'refs/heads',
    'refs/remotes',
  ]);
  // Other local branches never count: a coordinator's branch would pass as a copy
  // of a child without commits whenever the child's base is unknown.
  const isCopy = (ref: string) =>
    ref === ownRef ||
    (ref.startsWith('refs/remotes/') &&
      (names.has(remoteBranchName(ref)) || remoteBranchName(ref) === branchName));
  if (!holders.every(isCopy)) return [];
  return (await madeByBranch(worktreePath, ownRef, tip)) ? [...names] : [];
}

/**
 * Whether the branch made `sha` itself, as its reflog shows: by a commit, an
 * amend, a merge it made or a rebase of its own commits. Not by its creation,
 * a reset, a fast-forward or a local push or fetch, which leave a task without
 * commits of its own on a shared branch that only copies may hold when no local
 * branch of that name exists.
 * shortcut: fails closed when the branch's reflog lacks the entry – expired (90 days
 * by default), reflogs off, or the branch re-created from its pushed copy; a
 * merge-base check against the remote branches would not depend on the reflog.
 */
async function madeByBranch(worktreePath: string, ownRef: string, sha: string): Promise<boolean> {
  const entries = await gitLines(worktreePath, ['reflog', 'show', '--format=%H%x00%gs', ownRef]);
  return entries.some((entry) => {
    const [entrySha, subject = ''] = entry.split('\0');
    return entrySha === sha && makesCommit(subject, sha);
  });
}

/** Whether a reflog entry moving a branch to `sha` made that commit. */
function makesCommit(subject: string, sha: string): boolean {
  // `branch: Created from …`, `branch: Reset to …`, `reset: moving to …`.
  if (!subject || /^branch:/i.test(subject) || subject.startsWith('reset:')) return false;
  // `push` for `git push . origin/develop:task/x`, `fetch . …: storing ref`.
  if (/^(push|fetch)\b/.test(subject)) return false;
  // `pull: Fast-forward`, `merge origin/develop: Fast-forward`, `cherry-pick: fast-forward`.
  if (/: fast-forward$/i.test(subject)) return false;
  // A rebase with no commits of its own lands on the commit it rebased onto.
  return /\bonto ([0-9a-f]+)$/.exec(subject)?.[1] !== sha;
}

/** `name` of `refs/remotes/<remote>/<name>`. */
function remoteBranchName(ref: string): string {
  return ref.split('/').slice(3).join('/');
}

async function gitLines(worktreePath: string, args: string[]): Promise<string[]> {
  const { stdout } = await exec('git', args, { cwd: worktreePath, maxBuffer: MAX_BUFFER });
  return stdout.split('\n').filter(Boolean);
}

/** No PR for the task; logged so a PR that still goes undetected shows why. */
function notOwn(reason: string, details: Record<string, unknown>): string[] {
  console.warn(`[pr-checks] printed PR is not the task’s own (${reason}):`, details);
  return [];
}

function isGhNotFoundError(err: unknown): boolean {
  const stderr = (err as { stderr?: unknown })?.stderr;
  return typeof stderr === 'string' && /could not resolve to a/i.test(stderr);
}

/** Local and remote branches holding `sha`; none when the repository lacks it. */
async function refsContaining(worktreePath: string, sha: string): Promise<string[]> {
  try {
    const { stdout } = await exec(
      'git',
      ['for-each-ref', '--contains', sha, '--format=%(refname)', 'refs/heads', 'refs/remotes'],
      { cwd: worktreePath, maxBuffer: MAX_BUFFER },
    );
    return stdout.split('\n').filter(Boolean);
  } catch (err) {
    // Expected for a fork's or another repository's PR, whose commits were never fetched.
    console.warn('[pr-checks] could not list branches holding a printed PR head:', sha, err);
    return [];
  }
}

function isGhUnavailable(err: unknown): boolean {
  return (err as { code?: unknown })?.code === 'ENOENT' || isGhAuthError(err);
}

/** A nested repository's PRs; `prs` is null when they could not be listed. */
async function nestedRepoPrs(
  worktreePath: string,
  repo: NestedRepo,
): Promise<{ name: string; prs: TaskExtraPr[] | null }> {
  const repoPath = path.join(worktreePath, repo.name);
  try {
    // A PR's head is never the repo's main branch; querying it would match
    // fork PRs from contributors' own main branches.
    if (repo.branch === 'HEAD' || repo.branch === (await getMainBranch(repoPath))) {
      return { name: repo.name, prs: [] };
    }
    const urls = await listOpenPrUrlsForBranch(repoPath, repo.branch);
    return { name: repo.name, prs: urls.map((url) => ({ url, repo: repo.name })) };
  } catch (err) {
    // A missing gh disables detection. gh logs in per host, so an auth error here
    // only fails this repo; the task's own repo decides whether gh is logged out.
    if (isGhMissingError(err)) throw err;
    console.warn(`Failed to detect PRs of nested repository '${repo.name}':`, err);
    return { name: repo.name, prs: null };
  }
}
