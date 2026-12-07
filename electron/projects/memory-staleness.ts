// Whether an active memory entry still matches the code it cites, judged by
// the app for every agent: cited files are looked up on the base branch and
// compared with the commit at which the user accepted the entry. A failing
// check marks the entry unknown and keeps serving it, so a broken git call
// never empties memory.

import { exec } from '../ipc/git-exec.js';
import { resolveCommit } from '../ipc/git-merge-tree.js';
import type { MemoryEntry, MemoryStaleness } from '../shared/memory.js';

const CACHE_LIMIT = 500;
const cache = new Map<string, MemoryStaleness>();

function remember(key: string, value: MemoryStaleness): MemoryStaleness {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  return value;
}

/**
 * Citations are paths, never patterns: without this a cited `*` or `:(glob)…`
 * would match other files, and a deleted file could read as present.
 */
const gitEnv = { ...process.env, LC_ALL: 'C', GIT_LITERAL_PATHSPECS: '1' };

/** Which of `paths` exist at `commit`; a cited folder counts as present. */
async function present(root: string, commit: string, paths: string[]): Promise<Set<string>> {
  const { stdout } = await exec('git', ['ls-tree', '--name-only', '-z', commit, '--', ...paths], {
    cwd: root,
    env: gitEnv,
  });
  return new Set(stdout.split('\0').filter(Boolean));
}

async function changedSince(root: string, from: string, to: string, paths: string[]) {
  try {
    await exec('git', ['diff', '--quiet', '--no-ext-diff', from, to, '--', ...paths], {
      cwd: root,
      env: gitEnv,
    });
    return false;
  } catch (err) {
    if ((err as { code?: unknown }).code === 1) return true;
    throw err;
  }
}

async function check(root: string, head: string, entry: MemoryEntry): Promise<MemoryStaleness> {
  const paths = entry.citations ?? [];
  const onBase = await present(root, head, paths);
  const missing = paths.filter((p) => !onBase.has(p));
  const accepted = entry.acceptedAtCommit
    ? await resolveCommit(root, entry.acceptedAtCommit)
    : null;
  if (missing.length) {
    // Present at acceptance and gone now: removed. Never on the base: not merged yet.
    const then = accepted ? await present(root, accepted, missing) : new Set<string>();
    const removed = missing.filter((p) => then.has(p));
    return removed.length
      ? { state: 'removed', files: removed }
      : { state: 'unmerged', files: missing };
  }
  if (!entry.acceptedAtCommit) return { state: 'current' };
  if (!accepted) return { state: 'unknown', reason: 'the commit it was accepted at is gone' };
  const changed: string[] = [];
  for (const p of paths) if (await changedSince(root, accepted, head, [p])) changed.push(p);
  return changed.length ? { state: 'changed', files: changed } : { state: 'current' };
}

/**
 * Staleness of each active entry against `base` in `root`. Results are cached
 * per base head, so starting several tasks repeats no git calls.
 */
export async function memoryStaleness(
  root: string,
  base: string,
  entries: readonly MemoryEntry[],
): Promise<Record<string, MemoryStaleness>> {
  const result: Record<string, MemoryStaleness> = {};
  const active = entries.filter((e) => e.status === 'active');
  const cited = active.filter((e) => e.citations?.length);
  for (const entry of active) if (!entry.citations?.length) result[entry.id] = { state: 'current' };
  if (!cited.length) return result;
  const head = await resolveCommit(root, base).catch(() => null);
  for (const entry of cited) {
    if (!head) {
      result[entry.id] = { state: 'unknown', reason: `${base} could not be read` };
      continue;
    }
    const key = [root, head, entry.acceptedAtCommit ?? '', ...(entry.citations ?? [])].join('\0');
    const known = cache.get(key);
    if (known) {
      result[entry.id] = remember(key, known);
      continue;
    }
    try {
      result[entry.id] = remember(key, await check(root, head, entry));
    } catch (err) {
      // Not cached: the next read tries again.
      result[entry.id] = {
        state: 'unknown',
        reason: err instanceof Error ? err.message.split('\n')[0] : String(err),
      };
    }
  }
  return result;
}
