import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

// A fixed, short path: the app shows worktree paths, and a random temp name
// would end up in every screenshot. The marker proves a leftover is ours.
// Not 'pc-demo': runs from before the lock deleted that directory by pid.
export const DEMO_DIR = path.join(os.tmpdir(), 'pc-showcase');
const DEMO_MARKER = '.parallel-code-showcase';

// Held while a run owns DEMO_DIR, so concurrent runs take turns instead of
// deleting each other's repository. Liveness is the lock's mtime, not a pid:
// sandboxed agents share the temp dir but each command has its own pid
// namespace, where another run's pid reads as dead or as an unrelated process.
const DEMO_LOCK = `${DEMO_DIR}.lock`;
const HEARTBEAT_MS = 1_000;
// Well above the longest synchronous stretch (seeding a board's worktrees).
const STALE_MS = 30_000;
const POLL_MS = 500;
// A run's next scene waits this long after its last release, so a run polling
// for the directory gets its turn instead of losing every race to the release.
const YIELD_MS = POLL_MS + 100;
let releasedAt = 0;
// Half the 180s scene timeout: a busy directory fails with its own message,
// and a run that gets it late still has time for its scene.
const WAIT_MS = 90_000;

const lockAge = (): number => {
  try {
    return Date.now() - fs.statSync(DEMO_LOCK).mtimeMs;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return Number.POSITIVE_INFINITY;
    throw error;
  }
};

const tryLock = (token: string): boolean => {
  try {
    fs.writeFileSync(DEMO_LOCK, token, { flag: 'wx' });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  if (lockAge() > STALE_MS) clearStaleLock(token);
  return false;
};

// Left by a run that died without releasing it; the next poll takes it. The
// rename lets one waiter win: a second waiter that saw the same stale lock gets
// ENOENT instead of deleting the winner's fresh one.
const clearStaleLock = (token: string): void => {
  const aside = `${DEMO_LOCK}.${token}`;
  try {
    fs.renameSync(DEMO_LOCK, aside);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  fs.rmSync(aside, { force: true });
};

const readLock = (): string | undefined => {
  try {
    return fs.readFileSync(DEMO_LOCK, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
};

/** Refreshes the lock while it is still ours; false once another run took it. */
const touchLock = (token: string): boolean => {
  try {
    if (readLock() !== token) return false;
    const now = new Date();
    fs.utimesSync(DEMO_LOCK, now, now);
  } catch (error) {
    // A throw here would crash the test worker; the next tick tries again.
    console.warn(`Could not refresh ${DEMO_LOCK}:`, error);
  }
  return true;
};

type DemoLock = { owned: () => boolean; release: () => void };

/** Waits for the demo lock and keeps it fresh until released or lost. */
const acquireLock = async (): Promise<DemoLock> => {
  const token = randomUUID();
  const deadline = Date.now() + WAIT_MS;
  const sinceRelease = Date.now() - releasedAt;
  if (sinceRelease < YIELD_MS) await sleep(YIELD_MS - sinceRelease);
  while (!tryLock(token)) {
    if (Date.now() > deadline) {
      throw new Error(
        `${DEMO_DIR} stayed in use by another showcase run for ${WAIT_MS / 1000}s; ` +
          `if none is running, delete ${DEMO_LOCK}`,
      );
    }
    await sleep(POLL_MS);
  }
  const heartbeat = setInterval(() => {
    if (touchLock(token)) return;
    // A stall past STALE_MS let another run take over; it owns DEMO_DIR now.
    clearInterval(heartbeat);
    console.warn(`Lost ${DEMO_LOCK} to another showcase run`);
  }, HEARTBEAT_MS);
  heartbeat.unref();
  const owned = (): boolean => readLock() === token;
  return {
    owned,
    release: () => {
      clearInterval(heartbeat);
      if (!owned()) return;
      fs.rmSync(DEMO_LOCK, { force: true });
      releasedAt = Date.now();
    },
  };
};

const resetDemoDir = (): void => {
  if (fs.existsSync(DEMO_DIR)) {
    if (!fs.existsSync(path.join(DEMO_DIR, DEMO_MARKER))) {
      throw new Error(`${DEMO_DIR} exists and is not a showcase run's; move it away first`);
    }
    // Left behind by a run that crashed before cleaning up; the lock says none is using it.
    fs.rmSync(DEMO_DIR, { recursive: true, force: true });
  }
  fs.mkdirSync(DEMO_DIR);
  fs.writeFileSync(path.join(DEMO_DIR, DEMO_MARKER), '');
};

/**
 * Claims a fresh, empty DEMO_DIR, waiting while another showcase run holds it.
 * `remove` deletes the directory and lets the next run have it.
 */
export const claimDemoDir = async (): Promise<{ dir: string; remove: () => void }> => {
  const lock = await acquireLock();
  try {
    resetDemoDir();
  } catch (error) {
    lock.release();
    throw error;
  }
  return {
    dir: DEMO_DIR,
    // Only while the lock is ours: a second call, or one after losing the lock,
    // would delete the repository another run is using.
    remove: () => {
      if (!lock.owned()) return;
      try {
        fs.rmSync(DEMO_DIR, { recursive: true, force: true });
      } finally {
        lock.release();
      }
    },
  };
};
