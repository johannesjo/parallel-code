import { existsSync, mkdirSync, readFileSync, watch, writeFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { freemem, totalmem } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { errMessage, warn } from '../log.js';

/**
 * Parts of the computer's memory. At the limit the kernel stops the largest process
 * inside, usually a test worker or a build. Without one, the whole computer slows to
 * a crawl first. The small swap allowance keeps a runaway task from filling the disk
 * for minutes, but still lets idle agents move out of memory.
 */
const ALL_TASKS = { memory: 0.8, swap: 0.2 };
/** Lower than for all, so that a runaway task loses its own process, not another task's. */
const ONE_TASK = { memory: 0.5, swap: 0.1 };
/** Kept free by lowering the limit for all tasks when other programs use a lot. */
const KEPT_FREE = 0.1;
/** The limit never goes lower, so that other programs don't cost the agents their own processes. */
const LOWEST_LIMIT = 0.25;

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

/** False where the kernel runs without memory groups. */
function limitMemory(group: string, part: typeof ALL_TASKS): boolean {
  const limit = (file: string, share: number) =>
    // Opened without creating it: a kernel without swap accounting has no swap limit.
    whileAlive(() => {
      writeFileSync(`${group}/${file}`, String(Math.floor(totalmem() * share)), { flag: 'r+' });
      return true;
    }) ?? false;
  limit('memory.swap.max', part.swap);
  return limit('memory.max', part.memory);
}

function outOfMemoryKills(group: string): number {
  const events = whileAlive(() => readFileSync(`${group}/memory.events`, 'utf8'));
  return Number(events?.match(/^oom_kill (\d+)$/m)?.[1] ?? 0);
}

/** Creates each task's cgroup on first use and reports the ones that lose a process. */
export function createTaskCgroups(tasks: string, onOutOfMemory: (taskGroup: string) => void) {
  // shortcut: a finished task leaves an empty cgroup (some KB per core) until the
  // app quits; remove it with the task's last process if that ever adds up.
  const kills = new Map<string, number>();
  const pathOf = (taskGroup: string) => `${tasks}/task-${taskGroup.replace(/[^\w-]/g, '_')}`;
  function ensure(taskGroup: string): string {
    const path = pathOf(taskGroup);
    if (!kills.has(taskGroup)) {
      mkdirSync(path, { recursive: true });
      limitMemory(path, ONE_TASK);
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
  if (!existsSync(`${tasks}/cpu.weight`))
    warn('task-resources', 'Tasks do not share the CPU equally: systemd does not allow it.');
  if (limitMemory(tasks, ALL_TASKS)) {
    const stops = [watchKills(tasks, reportKills), followFreeMemory(tasks)];
    return { ensure, close: () => stops.forEach((stop) => stop()) };
  }
  warn('task-resources', 'Tasks run without a memory limit: the kernel has no memory groups.');
  return { ensure, close: () => {} };
}

/**
 * Without this, tasks next to a large browser would push it out to disk long before
 * they reach a fixed limit, and it would stall. Returns a function to stop.
 */
function followFreeMemory(tasks: string): () => void {
  let stopped = false;
  async function follow() {
    while (!stopped) {
      const used = Number(await readFile(`${tasks}/memory.current`, 'utf8'));
      // shortcut: ZFS's cache counts as used here, so on ZFS the limit gets tight too early;
      // add its size from /proc/spl/kstat/zfs/arcstats if that stops programs there.
      const room = used + freemem() - totalmem() * KEPT_FREE;
      const [lowest, highest] = [LOWEST_LIMIT, ALL_TASKS.memory].map((part) => totalmem() * part);
      const limit = Math.floor(Math.min(highest, Math.max(lowest, room)));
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
