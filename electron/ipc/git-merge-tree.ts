// In-memory merges with `git merge-tree --write-tree`: which files two commits
// would conflict in, without touching any worktree. A failed check reads as
// "unknown", never as "no conflicts".

import { exec, type GitStep, runGit } from './git-exec.js';

export type MergeTreeResult =
  | { kind: 'clean'; tree: string }
  | { kind: 'conflicts'; tree: string; files: string[] }
  | { kind: 'unknown'; reason: string };

const OID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
/** Untranslated messages; nothing else in the output is parsed as text. */
const gitEnv = () => ({ ...process.env, LC_ALL: 'C' });
const MAX_OUTPUT = 16 * 1024 * 1024;
/** Why a merge is "unknown" where git cannot merge in memory at all. */
export const NEEDS_NEWER_GIT = 'this needs Git 2.38 or later';

/**
 * Parses `merge-tree --write-tree --name-only -z` output: the tree's id, then
 * one NUL-terminated name per conflicted file, then an empty field before the
 * informational messages. Null when the output does not start with a tree id.
 */
export function parseMergeTreeOutput(stdout: string): { tree: string; files: string[] } | null {
  const fields = stdout.split('\0');
  const tree = fields[0]?.trim() ?? '';
  if (!OID.test(tree)) return null;
  const files: string[] = [];
  for (let i = 1; i < fields.length && fields[i] !== ''; i++) {
    if (!files.includes(fields[i])) files.push(fields[i]);
  }
  return { tree, files };
}

function failureReason(err: unknown): string {
  if (typeof err !== 'object' || err === null) return String(err);
  const { code, stderr } = err as { code?: unknown; stderr?: unknown };
  const first = typeof stderr === 'string' ? stderr.trim().split('\n')[0] : '';
  // Git before 2.38 has only the three-tree merge-tree, so it prints its usage.
  if (first.startsWith('usage: git merge-tree <base-tree>')) return NEEDS_NEWER_GIT;
  if (first) return first;
  if (code === 'ENOENT') return 'git was not found';
  if (typeof code === 'number') return `git exited with code ${code}`;
  return err instanceof Error ? err.message : String(err);
}

/** The commit `ref` names, or null when it names none. */
export async function resolveCommit(cwd: string, ref: string): Promise<string | null> {
  try {
    const { stdout } = await exec(
      'git',
      ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`],
      { cwd, env: gitEnv() },
    );
    const oid = stdout.trim();
    return OID.test(oid) ? oid : null;
  } catch {
    return null;
  }
}

/** Whether two commits have the very same files. */
export async function haveSameFiles(cwd: string, one: string, other: string): Promise<boolean> {
  const { stdout } = await exec('git', ['rev-parse', `${one}^{tree}`, `${other}^{tree}`], { cwd });
  const [ofOne, ofOther] = stdout.split('\n');
  return ofOne === ofOther;
}

/**
 * Merges two commits in memory. Both are resolved to commit ids first, so a
 * missing ref reads as "unknown" with its name rather than as git's usage
 * error. See `mergeCommits`.
 */
export async function mergeTrees(
  cwd: string,
  ours: string,
  theirs: string,
  step: MergeStep = {},
): Promise<MergeTreeResult> {
  const [oursId, theirsId] = await Promise.all([
    resolveCommit(cwd, ours),
    resolveCommit(cwd, theirs),
  ]);
  if (!oursId) return { kind: 'unknown', reason: `${ours} is not a commit` };
  if (!theirsId) return { kind: 'unknown', reason: `${theirs} is not a commit` };
  return mergeCommits(cwd, oursId, theirsId, step);
}

/** Limits a merge in memory: git runs the repository's merge drivers for it, and one may hang. */
export interface MergeStep extends GitStep {
  timeoutMs?: number;
  /** Leaves those drivers out, as no more counts than which files there are in the end. */
  namesOnly?: boolean;
}

/** For merges that the user waits for, and that the app can do without. */
export const BRIEFLY: MergeStep = { timeoutMs: 30_000 };

/** Options that have git run a command that does nothing in place of each merge driver. */
async function withoutDrivers(cwd: string): Promise<string[]> {
  const args = ['config', '-z', '--name-only', '--get-regexp', '^merge\\..*\\.driver$'];
  // It fails where there is none.
  const { stdout } = await exec('git', args, { cwd }).catch(() => ({ stdout: '' }));
  return stdout
    .split('\0')
    .filter(Boolean)
    .flatMap((name) => ['-c', `${name}=exit 0`]);
}

/**
 * Merges two commits, given by id, in memory. Exit code 1 with a parsable
 * tree means conflicts; any other failure, including git older than 2.38
 * without `--write-tree`, means "unknown".
 */
export async function mergeCommits(
  cwd: string,
  oursId: string,
  theirsId: string,
  {
    names = [oursId, theirsId],
    namesOnly = false,
    ...step
  }: {
    /** Mark the conflicts in the tree, and have to name the same commits. */
    names?: readonly [string, string];
  } & MergeStep = {},
): Promise<MergeTreeResult> {
  for (const id of [oursId, theirsId]) {
    if (!OID.test(id)) return { kind: 'unknown', reason: `${id} is not a commit id` };
  }
  const drivers = namesOnly ? await withoutDrivers(cwd) : [];
  const args = [...drivers, 'merge-tree', '--write-tree', '--name-only', '-z', ...names];
  try {
    const { stdout } = await runGit(args, {
      cwd,
      env: gitEnv(),
      maxBuffer: MAX_OUTPUT,
      ...step,
    });
    const parsed = parseMergeTreeOutput(stdout);
    if (!parsed) return { kind: 'unknown', reason: 'unexpected output from git merge-tree' };
    return { kind: 'clean', tree: parsed.tree };
  } catch (err: unknown) {
    const { code, stdout } = (typeof err === 'object' && err !== null ? err : {}) as {
      code?: unknown;
      stdout?: unknown;
    };
    if (code === 1 && typeof stdout === 'string') {
      const parsed = parseMergeTreeOutput(stdout);
      if (parsed && parsed.files.length > 0) {
        return { kind: 'conflicts', tree: parsed.tree, files: parsed.files };
      }
    }
    return { kind: 'unknown', reason: failureReason(err) };
  }
}

/**
 * Whether the commit `into` has every change of `commit` already, both given by
 * id: merging that would leave its files as they are. Undefined when git cannot
 * tell.
 */
export async function hasChangesOf(
  cwd: string,
  into: string,
  commit: string,
  step: MergeStep = {},
): Promise<boolean | undefined> {
  const merged = await mergeCommits(cwd, into, commit, step);
  if (merged.kind !== 'clean') return merged.kind === 'unknown' ? undefined : false;
  const { stdout } = await exec('git', ['rev-parse', `${into}^{tree}`], { cwd });
  return merged.tree === stdout.trim();
}
