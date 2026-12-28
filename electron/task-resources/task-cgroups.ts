import { existsSync, mkdirSync, readFileSync, watch, writeFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { freemem, totalmem } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseProcStat } from '../ipc/process-stats.js';
import { errMessage, warn } from '../log.js';

/**
 * Parts of the computer's memory. At the limit the kernel stops the largest process
 * inside, usually a test worker or a build. Without one, the whole computer slows to
 * a crawl first. The small swap allowance keeps a runaway task from filling the disk
 * for minutes, but still lets idle agents move out of memory.
 */
const ALL_TASKS = { memory: 0.8, swap: 0.2 };
/**
 * Lower than for all, so that a runaway task loses its own process, not another task's.
 * The memory part applies while other programs use little. When the limit for all falls,
 * each task's falls with it, so that the heaviest task still reaches its own first.
 */
const ONE_TASK = { memory: 0.5, swap: 0.1 };
/** What one task may use of the limit for all. */
const TASK_PART = ONE_TASK.memory / ALL_TASKS.memory;
/** Kept free by lowering the limit for all tasks when other programs use a lot. */
const KEPT_FREE = 0.1;
/** The limit never goes lower, so that other programs don't cost the agents their own processes. */
const LOWEST_LIMIT = 0.25;
/**
 * The out-of-memory score for each process that a task's agents and terminals started,
 * so that at a limit the largest of those goes before an agent. The agents and terminals
 * keep their own. The highest there is, which weighs as much as all the memory the limit
 * allows: an agent in a long session can hold most of its task's memory.
 */
const WORKER_SCORE = 1000;

export function vanished(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'ESRCH' || code === 'ENODEV';
}

/** Undefined if the process or cgroup is gone. */
export function whileAlive<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch (error) {
    if (!vanished(error)) throw error;
  }
}

export function identity(pid: number) {
  return whileAlive(() => parseProcStat(readFileSync(`/proc/${pid}/stat`, 'utf8')));
}

export function members(group: string): number[] {
  return (whileAlive(() => readFileSync(`${group}/cgroup.procs`, 'utf8'))?.match(/\d+/g) ?? []).map(
    Number,
  );
}

/** False where the kernel runs without memory groups. */
function limitMemory(
  group: string,
  part: typeof ALL_TASKS,
  memory = totalmem() * part.memory,
): boolean {
  const limit = (file: string, bytes: number) =>
    // Opened without creating it: a kernel without swap accounting has no swap limit.
    whileAlive(() => {
      writeFileSync(`${group}/${file}`, String(Math.floor(bytes)), { flag: 'r+' });
      return true;
    }) ?? false;
  limit('memory.swap.max', totalmem() * part.swap);
  return limit('memory.max', memory);
}

function outOfMemoryKills(group: string): number {
  const events = whileAlive(() => readFileSync(`${group}/memory.events`, 'utf8'));
  return Number(events?.match(/^oom_kill (\d+)$/m)?.[1] ?? 0);
}

/**
 * Creates each task's cgroup on first use, keeps its limit in step with the one for
 * all, and reports the tasks that lose a process.
 */
export function createTaskCgroups(tasks: string, onOutOfMemory: (taskGroup: string) => void) {
  // shortcut: a finished task leaves an empty cgroup (some KB per core) until the
  // app quits; remove it with the task's last process if that ever adds up.
  const kills = new Map<string, number>();
  const pathOf = (taskGroup: string) => `${tasks}/task-${taskGroup.replace(/[^\w-]/g, '_')}`;
  let taskLimit = totalmem() * ONE_TASK.memory;
  let seen: ReadonlySet<number> = new Set();
  function ensure(taskGroup: string): string {
    const path = pathOf(taskGroup);
    if (!kills.has(taskGroup)) {
      mkdirSync(path, { recursive: true });
      limitMemory(path, ONE_TASK, taskLimit);
      kills.set(taskGroup, 0);
    }
    return path;
  }
  function reportKills() {
    for (const [taskGroup, before] of kills) {
      const now = outOfMemoryKills(pathOf(taskGroup));
      kills.set(taskGroup, now);
      if (now > before) onOutOfMemory(taskGroup);
    }
  }
  /** Runs each second, before the limit for all becomes `limit`. */
  async function beforeLimit(limit: number) {
    const groups = Array.from(kills.keys(), pathOf);
    // First, so that a kill the new limits cause takes a worker as well.
    seen = new Set(groups.flatMap((group) => exposeWorkers(group, seen)));
    taskLimit = Math.floor(limit * TASK_PART);
    for (const group of groups) await setTaskLimit(group, taskLimit);
  }
  if (!existsSync(`${tasks}/cpu.weight`))
    warn('task-resources', 'Tasks do not share the CPU equally: systemd does not allow it.');
  if (limitMemory(tasks, ALL_TASKS)) {
    const stops = [watchKills(tasks, reportKills), followFreeMemory(tasks, beforeLimit)];
    return { ensure, close: () => stops.forEach((stop) => stop()) };
  }
  warn('task-resources', 'Tasks run without a memory limit: the kernel has no memory groups.');
  return { ensure, close: () => {} };
}

/**
 * Without this, tasks next to a large browser would push it out to disk long before
 * they reach a fixed limit, and it would stall. `beforeLimit` hears each new limit for
 * all before it applies: the tasks' own limits go first, so that where the limit falls
 * the heaviest task reaches its own limit and loses a process of its own. Returns a
 * function to stop.
 */
function followFreeMemory(
  tasks: string,
  beforeLimit: (limit: number) => Promise<void>,
): () => void {
  let stopped = false;
  async function follow() {
    while (!stopped) {
      const used = Number(await readFile(`${tasks}/memory.current`, 'utf8'));
      // shortcut: ZFS's cache counts as used here, so on ZFS the limit gets tight too early;
      // add its size from /proc/spl/kstat/zfs/arcstats if that stops programs there.
      const room = used + freemem() - totalmem() * KEPT_FREE;
      const [lowest, highest] = [LOWEST_LIMIT, ALL_TASKS.memory].map((part) => totalmem() * part);
      const limit = Math.floor(Math.min(highest, Math.max(lowest, room)));
      await beforeLimit(limit);
      // Not the sync version: the kernel frees memory first if the tasks use more than this.
      await writeFile(`${tasks}/memory.max`, String(limit), { flag: 'r+' });
      await sleep(1_000, undefined, { ref: false });
    }
  }
  follow().catch((error: unknown) => {
    if (!vanished(error))
      warn('task-resources', `The tasks' memory limit no longer adapts. ${errMessage(error)}`);
  });
  return () => {
    stopped = true;
  };
}

/**
 * Async for the same reason as the limit for all, and where the task uses more, the
 * kernel stops a process of that task. A group that is gone has no limit to keep.
 */
async function setTaskLimit(group: string, bytes: number) {
  try {
    await writeFile(`${group}/memory.max`, String(bytes), { flag: 'r+' });
  } catch (error) {
    if (!vanished(error)) throw error;
  }
}

/**
 * Raises the score of each process in the group that the app did not start itself. As
 * in linux.ts, the app's own children are the roots of a task: its agents and terminals.
 * Skips those in `seen` and returns all in the group: tasks can hold over a thousand
 * processes, and reading each one every second holds up the app's typing and output.
 */
function exposeWorkers(group: string, seen: ReadonlySet<number>): number[] {
  const pids = members(group);
  for (const pid of pids) {
    // shortcut: a program that refuses the score at this look, or lowers it later, keeps
    // the lower one; look again now and then if an agent is ever stopped before a worker.
    if (seen.has(pid)) continue;
    const row = identity(pid);
    if (!row || row.ppid === process.pid) continue;
    const score = `/proc/${pid}/oom_score_adj`;
    try {
      if (Number(readFileSync(score, 'utf8')) < WORKER_SCORE)
        writeFileSync(score, String(WORKER_SCORE));
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      // The process ended meanwhile, or runs as another user, as sudo does.
      if (!vanished(error) && code !== 'EACCES' && code !== 'EPERM') throw error;
    }
  }
  return pids;
}

/** Returns a function to stop watching. */
function watchKills(tasks: string, onKill: () => void): () => void {
  try {
    // The kernel counts what happens in the tasks' cgroups here too.
    const watcher = watch(`${tasks}/memory.events`, onKill);
    watcher.on('error', () => watcher.close());
    return () => watcher.close();
  } catch (error) {
    // Other programs can use up the system's file watchers. The limits work without one.
    warn('task-resources', `Can't tell when a task runs out of memory. ${errMessage(error)}`);
    return () => {};
  }
}
