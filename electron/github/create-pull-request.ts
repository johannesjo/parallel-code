/** Opens a pull request for a pushed task branch (`gh pr create`). */
import { listOpenPrUrlsForBranch } from '../ipc/pr-checks.js';
import {
  neutralFolder,
  neutralFolderEnv,
  sandboxedWorktreeOf,
} from '../ipc/sandboxed-worktrees.js';
import { errMessage, warn as logWarn } from '../log.js';
import { asRecord, asString, runGh, runGhJson } from './gh.js';
import { resolvePrHead } from './pr-head.js';

export interface CreatePullRequestOptions {
  worktreePath: string;
  head: string;
  base: string;
  title: string;
  body: string;
  draft: boolean;
}

export interface CreatedPullRequest {
  url: string;
  /** The branch already had an open PR; nothing was created. */
  existed: boolean;
}

const PR_URL = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/;

/**
 * Creates the PR, or returns the branch's open PR when gh refuses because one
 * exists: either way the task ends up linked to it. The body goes through
 * stdin, so it never meets argument parsing.
 */
export async function createPullRequest(
  options: CreatePullRequestOptions,
): Promise<CreatedPullRequest> {
  const { worktreePath, head, base, title, body, draft } = options;
  const prHead = await resolvePrHead(worktreePath, head);
  const place = await prCreatePlace(worktreePath);
  const args = ['pr', 'create', ...place.repo, '--head', prHead, '--base', base, '--title', title];
  args.push('--body-file', '-');
  if (draft) args.push('--draft');
  try {
    const stdout = await runGh(args, place.cwd, body, place.env);
    const url = stdout.match(PR_URL)?.[0];
    if (!url) throw new Error('GitHub CLI did not report the new pull request.');
    return { url, existed: false };
  } catch (err) {
    const existing = await findOnlyOpenPr(worktreePath, head);
    if (existing) return { url: existing, existed: true };
    throw err;
  }
}

interface PrCreatePlace {
  cwd: string;
  /** `--repo` when gh cannot find the repository in `cwd`. */
  repo: string[];
  env?: Record<string, string>;
}

/**
 * Where `gh pr create` runs. Older gh releases, 2.45 for one, count
 * uncommitted changes with a plain `git status` even when told the head
 * branch. In a folder a Docker agent writes, that asks the submodules there
 * about their files, which runs git with settings the agent chose. So there gh
 * runs in the app's empty folder and is told the repository it resolves in the
 * worktree.
 */
async function prCreatePlace(worktreePath: string): Promise<PrCreatePlace> {
  if (!sandboxedWorktreeOf(worktreePath)) return { cwd: worktreePath, repo: [] };
  const repository = await ghRepositoryOf(worktreePath);
  return { cwd: neutralFolder(), repo: [`--repo=${repository}`], env: neutralFolderEnv() };
}

/** The repository gh resolves in `cwd`, as `--repo` takes it: `HOST/OWNER/REPO`. */
async function ghRepositoryOf(cwd: string): Promise<string> {
  const repo = asRecord(await runGhJson(['repo', 'view', '--json', 'nameWithOwner,url'], cwd));
  const name = asString(repo?.nameWithOwner) ?? '';
  let url: URL | null = null;
  try {
    url = new URL(asString(repo?.url) ?? '');
  } catch {
    url = null;
  }
  const path = url?.pathname.replace(/\/+$/, '').toLowerCase();
  if (!url || !/^[\w.-]+\/[\w.-]+$/.test(name) || path !== `/${name.toLowerCase()}`) {
    throw new Error('GitHub CLI did not name the repository to open the pull request in.');
  }
  return `${url.host}/${name}`;
}

/** The branch's open PR when it has exactly one; with several, which one gh meant is unknown. */
async function findOnlyOpenPr(worktreePath: string, head: string): Promise<string | null> {
  try {
    const urls = await listOpenPrUrlsForBranch(worktreePath, head);
    return urls.length === 1 ? urls[0] : null;
  } catch (err) {
    // The create error is the one to report; this lookup only rescues "already exists".
    logWarn('github', 'Looking up the branch PR failed', { err: errMessage(err) });
    return null;
  }
}
