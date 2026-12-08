// Which other open tasks merging this one would newly break: each candidate's
// conflicts against the base with this task merged in, minus the conflicts it
// already has against the base. Everything runs in the project root on refs;
// no worktree is touched.

import { exec } from './git-exec.js';
import { mergeTrees, resolveCommit } from './git-merge-tree.js';
import type { MergeImpact, MergeImpactResult } from './shared-types.js';

export interface MergeImpactCandidate {
  taskId: string;
  branch: string;
  /** The candidate's worktree, for uncommitted changes; absent when it has none. */
  worktreePath?: string;
  /** Why the candidate cannot be checked, such as a branch name refused as input. */
  unusable?: string;
}

export interface MergeImpactRequest {
  projectRoot: string;
  /** The branch about to merge. */
  branch: string;
  /** Where it lands. */
  base: string;
  /** A merge through a pull request lands on origin's copy of the base. */
  viaPullRequest?: boolean;
  candidates: MergeImpactCandidate[];
}

const SYNTHETIC_COMMIT_ENV = {
  ...process.env,
  LC_ALL: 'C',
  GIT_AUTHOR_NAME: 'Parallel Code',
  GIT_AUTHOR_EMAIL: 'parallel-code@localhost',
  GIT_AUTHOR_DATE: '@0 +0000',
  GIT_COMMITTER_NAME: 'Parallel Code',
  GIT_COMMITTER_EMAIL: 'parallel-code@localhost',
  GIT_COMMITTER_DATE: '@0 +0000',
};
const MAX_BUFFER = 8 * 1024 * 1024;

async function lines(cwd: string, args: string[]): Promise<string[]> {
  const { stdout } = await exec('git', args, { cwd, maxBuffer: MAX_BUFFER });
  return stdout.split('\0').filter(Boolean);
}

/** Files `head` changed since it left `base`. */
function changedSince(cwd: string, base: string, head: string): Promise<string[]> {
  return lines(cwd, ['diff', '--name-only', '--no-renames', '-z', `${base}...${head}`, '--']);
}

/**
 * Paths with uncommitted changes in a worktree, untracked files included.
 * `status -z` puts a rename's original path in an extra field after the new one.
 */
async function uncommittedFiles(worktreePath: string): Promise<string[]> {
  // No optional locks: another task's agent may be committing in that worktree.
  const fields = await lines(worktreePath, [
    '--no-optional-locks',
    'status',
    '--porcelain=v1',
    '-z',
    '-uall',
  ]);
  const files: string[] = [];
  for (let i = 0; i < fields.length; i++) {
    const entry = fields[i];
    files.push(entry.slice(3));
    if (entry[0] === 'R' || entry[0] === 'C') i++;
  }
  return files;
}

async function landingBase(root: string, base: string, viaPullRequest?: boolean): Promise<string> {
  if (viaPullRequest) {
    const remote = await resolveCommit(root, `refs/remotes/origin/${base}`);
    if (remote) return remote;
  }
  return base;
}

export async function getMergeImpact(request: MergeImpactRequest): Promise<MergeImpactResult> {
  const root = request.projectRoot;
  const base = await landingBase(root, request.base, request.viaPullRequest);
  const [baseId, headId] = await Promise.all([
    resolveCommit(root, base),
    resolveCommit(root, request.branch),
  ]);
  if (!baseId) return { status: 'unknown', reason: `${request.base} is not a commit`, impacts: [] };
  if (!headId) {
    return { status: 'unknown', reason: `${request.branch} is not a commit`, impacts: [] };
  }

  const merged = await mergeTrees(root, baseId, headId);
  if (merged.kind === 'unknown') return { status: 'unknown', reason: merged.reason, impacts: [] };
  if (merged.kind === 'conflicts') {
    return {
      status: 'unknown',
      reason: `this task conflicts with ${request.base}; rebase it first`,
      impacts: [],
    };
  }
  let afterMerge: string;
  try {
    const { stdout } = await exec(
      'git',
      [
        'commit-tree',
        '--no-gpg-sign',
        '-p',
        baseId,
        '-p',
        headId,
        '-m',
        'merge impact',
        merged.tree,
      ],
      { cwd: root, env: SYNTHETIC_COMMIT_ENV },
    );
    afterMerge = stdout.trim();
  } catch (err) {
    return {
      status: 'unknown',
      reason: err instanceof Error ? err.message : String(err),
      impacts: [],
    };
  }

  let touched: Set<string>;
  try {
    touched = new Set(await changedSince(root, baseId, headId));
  } catch (err) {
    return {
      status: 'unknown',
      reason: err instanceof Error ? err.message : String(err),
      impacts: [],
    };
  }

  const impacts: MergeImpact[] = [];
  for (const candidate of request.candidates) {
    const impact = await candidateImpact(root, baseId, afterMerge, touched, candidate);
    if (impact) impacts.push(impact);
  }
  return { status: 'ok', impacts };
}

/**
 * Whether two changes can meet in a merge: the same path, or one side's file
 * where the other has a directory (`lib` beside `lib/x.txt`), which git reports
 * as a file/directory conflict.
 */
function sharesPath(files: readonly string[], touched: ReadonlySet<string>): boolean {
  const ancestors = (file: string) => {
    const dirs: string[] = [];
    for (let i = file.indexOf('/'); i > 0; i = file.indexOf('/', i + 1))
      dirs.push(file.slice(0, i));
    return dirs;
  };
  const touchedDirs = new Set([...touched].flatMap(ancestors));
  return files.some(
    (file) =>
      touched.has(file) || touchedDirs.has(file) || ancestors(file).some((dir) => touched.has(dir)),
  );
}

async function candidateImpact(
  root: string,
  baseId: string,
  afterMerge: string,
  touched: ReadonlySet<string>,
  candidate: MergeImpactCandidate,
): Promise<MergeImpact | null> {
  if (candidate.unusable !== undefined) {
    return {
      taskId: candidate.taskId,
      newConflicts: [],
      uncommittedOverlap: [],
      unknown: candidate.unusable,
    };
  }
  let uncommittedOverlap: string[] = [];
  if (candidate.worktreePath) {
    try {
      uncommittedOverlap = (await uncommittedFiles(candidate.worktreePath)).filter((file) =>
        touched.has(file),
      );
    } catch {
      /* a missing worktree has nothing uncommitted to report */
    }
  }
  const candidateId = await resolveCommit(root, candidate.branch);
  // Counted as checked by the renderer, so a branch that is gone must not read as clean.
  if (!candidateId) {
    return {
      taskId: candidate.taskId,
      newConflicts: [],
      uncommittedOverlap,
      unknown: `${candidate.branch} is not a commit`,
    };
  }
  // Cheap filter first: without a shared path, merging cannot add a conflict.
  let shared = false;
  try {
    shared = sharesPath(await changedSince(root, baseId, candidateId), touched);
  } catch {
    shared = true;
  }
  let newConflicts: string[] = [];
  let unknown: string | undefined;
  if (shared) {
    const [after, before] = await Promise.all([
      mergeTrees(root, candidateId, afterMerge),
      mergeTrees(root, candidateId, baseId),
    ]);
    if (after.kind === 'unknown') unknown = after.reason;
    else if (before.kind === 'unknown') unknown = before.reason;
    else if (after.kind === 'conflicts') {
      // Only what merging this task adds: conflicts the candidate already has stay its own.
      const existing = new Set(before.kind === 'conflicts' ? before.files : []);
      newConflicts = after.files.filter((file) => !existing.has(file));
    }
  }
  if (!newConflicts.length && !uncommittedOverlap.length && !unknown) return null;
  return {
    taskId: candidate.taskId,
    newConflicts,
    uncommittedOverlap,
    ...(unknown !== undefined && { unknown }),
  };
}
