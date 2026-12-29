import { mkdirSync, readFileSync, watch, writeFileSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { availableParallelism, freemem, totalmem } from 'node:os';
import { basename, dirname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { DEFAULT_AGENTS } from '../ipc/agents.js';
import { parseProcStat } from '../ipc/process-stats.js';
import { errMessage, warn } from '../log.js';

/**
 * Parts of the computer's cores. The rest stays free for the app and other programs. Where
 * busy cores slow each other down, as in laptops, all of them also run faster for it.
 */
const ALL_TASKS_CPU = 0.75;
/** So that one task leaves room for the others as well. */
const ONE_TASK_CPU = 0.25;
/** Cores, because a quarter of a small computer is too little for a build or a test run. */
const ONE_TASK_LEAST_CORES = 4;
/**
 * Microseconds. What has used up its part of a period pauses until the next one starts, so
 * short periods keep the pauses short. The kernel gives each core 5 ms of that part at a
 * time, so in shorter ones it could run out for a program that hardly uses its many threads.
 */
const CPU_PERIOD = 20_000;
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
/**
 * Tells a browser or an Electron app that is a task's work from the user's own, which a task
 * may have opened for them: by what tools start one with for tests and screenshots, and by
 * where projects and tools keep theirs. Chromium puts spaces between its arguments.
 */
const TASK_APP =
  /[\0 ]--(headless|remote-debugging-|user-data-dir=)|^[^\0 ]*(node_modules|\.cache)\//;
const AGENT_PROGRAMS = new Set(DEFAULT_AGENTS.map(({ command }) => command));
/** Milliseconds. Enough to load a large program from a slow disk; most take less than one. */
const PROGRAM_START = 200;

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

/**
 * The program and its arguments, each followed by a zero byte. Not the sync version: the read
 * waits for a process that is getting memory, which takes a while at its task's limit.
 */
async function commandLine(pid: number): Promise<string> {
  try {
    return await readFile(`/proc/${pid}/cmdline`, 'utf8');
  } catch (error) {
    if (!vanished(error)) throw error;
    return '';
  }
}

function pidsIn(file: string): number[] {
  return (whileAlive(() => readFileSync(file, 'utf8'))?.match(/\d+/g) ?? []).map(Number);
}

export function members(group: string): number[] {
  return pidsIn(`${group}/cgroup.procs`);
}

/** False where the group has no such file, as without swap accounting in the kernel. */
function configure(group: string, file: string, value: string): boolean {
  const written = whileAlive(() => {
    writeFileSync(`${group}/${file}`, value, { flag: 'r+' });
    return true;
  });
  return written ?? false;
}

/** False where systemd does not pass the CPU controller on to users. */
function limitCores(group: string, cores: number): boolean {
  return configure(group, 'cpu.max', `${cores * CPU_PERIOD} ${CPU_PERIOD}`);
}

/** False where the kernel runs without memory groups. */
function limitMemory(
  group: string,
  part: typeof ALL_TASKS,
  memory = totalmem() * part.memory,
): boolean {
  configure(group, 'memory.swap.max', String(Math.floor(totalmem() * part.swap)));
  return configure(group, 'memory.max', String(Math.floor(memory)));
}

function outOfMemoryKills(group: string): number {
  const events = whileAlive(() => readFileSync(`${group}/memory.events`, 'utf8'));
  return Number(events?.match(/^oom_kill (\d+)$/m)?.[1] ?? 0);
}

/** The app starts a task's agents and terminals. What those start in turn is its work. */
const partsOf = (task: string) => [`${task}/agents`, `${task}/work`] as const;

/**
 * Creates each task's cgroups on first use, keeps its limits and its processes in place,
 * and reports the tasks that lose a process. A task's agents and its work each have the
 * CPU limit for one task to themselves, so that work at that limit doesn't pause the agent.
 * Only the limit for all tasks still can, for a moment in each period.
 */
export function createTaskCgroups(tasks: string, onOutOfMemory: (taskGroup: string) => void) {
  // shortcut: a finished task leaves empty cgroups (some KB per core) until the
  // app quits; remove them with the task's last process if that ever adds up.
  const kills = new Map<string, number>();
  const pathOf = (taskGroup: string) => `${tasks}/task-${taskGroup.replace(/[^\w-]/g, '_')}`;
  const cores = availableParallelism();
  const allCores = cores * ALL_TASKS_CPU;
  const taskCores = Math.min(allCores, Math.max(ONE_TASK_LEAST_CORES, cores * ONE_TASK_CPU));
  let taskLimit = totalmem() * ONE_TASK.memory;
  let seen: ReadonlyMap<number, string> = new Map();
  let strayScopes: ReadonlyMap<string, string> = new Map();
  /** Returns the group for the task's agents and terminals. */
  function ensure(taskGroup: string): string {
    const task = pathOf(taskGroup);
    const parts = partsOf(task);
    if (!kills.has(taskGroup)) {
      for (const part of parts) mkdirSync(part, { recursive: true });
      if (limitsCpu) {
        writeFileSync(`${task}/cgroup.subtree_control`, '+cpu');
        for (const part of parts) limitCores(part, taskCores);
      }
      limitMemory(task, ONE_TASK, taskLimit);
      kills.set(taskGroup, 0);
    }
    return parts[0];
  }
  function reportKills() {
    for (const [taskGroup, before] of kills) {
      const now = outOfMemoryKills(pathOf(taskGroup));
      kills.set(taskGroup, now);
      if (now > before) onOutOfMemory(taskGroup);
    }
  }
  /**
   * The tasks' own limits go first, so that where the limit falls the heaviest task
   * reaches its own limit and loses a process of its own.
   */
  async function followFreeMemory() {
    const limit = await memoryForTasks(tasks);
    taskLimit = Math.floor(limit * TASK_PART);
    for (const taskGroup of kills.keys()) await setTaskLimit(pathOf(taskGroup), taskLimit);
    // Not the sync version: the kernel frees memory first if the tasks use more than this.
    await writeFile(`${tasks}/memory.max`, String(limit), { flag: 'r+' });
  }
  async function keepInPlace() {
    const processes = new Map<number, string>();
    for (const taskGroup of kills.keys())
      for (const group of partsOf(pathOf(taskGroup)))
        for (const pid of members(group)) processes.set(pid, group);
    // Until its own program runs, a process looks like the one that started it.
    await sleep(PROGRAM_START, undefined, { ref: false });
    const workers: [pid: number, group: string][] = [];
    for (const [pid, group] of processes) {
      // Only the new ones: tasks can hold over a thousand processes, and reading each one
      // every second holds up the app's typing and output.
      if (seen.has(pid) || !(await isWorker(pid))) continue;
      // Before the new limits, so that a kill they cause takes a worker as well.
      exposeWorker(pid);
      workers.push([pid, group]);
    }
    if (limitsMemory) await followFreeMemory();
    // Last, because the kernel can take a while for each move.
    const workOf = (group: string) => partsOf(dirname(group))[1];
    for (const [pid, group] of workers)
      if (group !== workOf(group)) await moveTo(workOf(group), pid);
    strayScopes = await findStrayScopes(dirname(dirname(tasks)), processes, strayScopes);
    for (const [scope, group] of strayScopes)
      for (const pid of members(scope)) await moveTo(workOf(group), pid);
    // Only now, so that after a failure the next look includes them again.
    seen = processes;
  }
  const limitsCpu = limitCores(tasks, allCores);
  if (!limitsCpu)
    warn(
      'task-resources',
      'Tasks have no CPU limit and do not share it equally: systemd does not allow it.',
    );
  const limitsMemory = limitMemory(tasks, ALL_TASKS);
  if (!limitsMemory)
    warn('task-resources', 'Tasks run without a memory limit: the kernel has no memory groups.');
  const stops = [eachSecond(keepInPlace)];
  if (limitsMemory) stops.push(watchKills(tasks, reportKills));
  return { ensure, close: () => stops.forEach((stop) => stop()) };
}

/** Goes on after a failure. Returns a function to stop. */
function eachSecond(action: () => Promise<void>): () => void {
  let stopped = false;
  let warned = false;
  async function run() {
    while (!stopped) {
      try {
        await action();
      } catch (error) {
        // Once, because it can come back each second.
        if (!warned && !vanished(error)) {
          warned = true;
          warn('task-resources', `Failed to keep the tasks' limits in place. ${errMessage(error)}`);
        }
      }
      await sleep(1_000, undefined, { ref: false });
    }
  }
  void run();
  return () => {
    stopped = true;
  };
}

/**
 * The limit for all tasks. Without this, tasks next to a large browser would push it out
 * to disk long before they reach a fixed limit, and it would stall.
 */
async function memoryForTasks(tasks: string): Promise<number> {
  const used = Number(await readFile(`${tasks}/memory.current`, 'utf8'));
  // shortcut: ZFS's cache counts as used here, so on ZFS the limit gets tight too early;
  // add its size from /proc/spl/kstat/zfs/arcstats if that stops programs there.
  const room = used + freemem() - totalmem() * KEPT_FREE;
  const [lowest, highest] = [LOWEST_LIMIT, ALL_TASKS.memory].map((part) => totalmem() * part);
  return Math.floor(Math.min(highest, Math.max(lowest, room)));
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
 * As in linux.ts, the app's own children are the roots of a task: its agents and terminals.
 * So is an agent behind a script, which is how npm installs Copilot and OpenCode. The latter
 * runs as `.opencode`.
 */
async function isWorker(pid: number): Promise<boolean> {
  const row = identity(pid);
  if (!row || row.ppid === process.pid) return false;
  // shortcut: an agent that the user added counts as work behind a script; pass its command
  // on to here if one is ever slow.
  const program = basename((await commandLine(pid)).split('\0')[0]);
  return !AGENT_PROGRAMS.has(program.replace(/^\./, ''));
}

function exposeWorker(pid: number) {
  // shortcut: a program that refuses the score at this look, or lowers it later, keeps
  // the lower one; look again now and then if an agent is ever stopped before a worker.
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

/**
 * Chromium and Electron ask systemd for a scope of their own when they start, which takes
 * them out of the task and past its limits. Finds the scopes of those that tasks run, each
 * with a group of its task. `known` are those found before: their first process may be back
 * in its task, but not yet what it started meanwhile.
 *
 * shortcut: snaps, such as Ubuntu's Chromium, stay out because their scope also keeps them
 * from devices, and so does what runs in tmux, whose scopes don't name a process. If heavy
 * ones matter, set the limits on a snap's scope, and look up the first process in tmux's.
 */
async function findStrayScopes(
  slice: string,
  processes: ReadonlyMap<number, string>,
  known: ReadonlyMap<string, string>,
) {
  const scopes = new Map<string, string>();
  for (const name of await readdir(slice)) {
    const scope = `${slice}/${name}`;
    const group = known.get(scope) ?? (await groupOfTask(scope, processes));
    if (group) scopes.set(scope, group);
  }
  return scopes;
}

async function groupOfTask(scope: string, processes: ReadonlyMap<number, string>) {
  const first = Number(/\/app-.+-(\d+)\.scope$/.exec(scope)?.[1]);
  // The app runs from its project in development, and the tasks' agents are its children.
  if (!first || first === process.pid || !TASK_APP.test(await commandLine(first))) return;
  // Otherwise the program has ended, and another one got its pid.
  if (!members(scope).includes(first)) return;
  // What started it may have ended, but the helpers it starts before it asks stay in the task.
  const starter = identity(first)?.ppid ?? 0;
  const helpers = pidsIn(`/proc/${first}/task/${first}/children`);
  return [starter, ...helpers].map((pid) => processes.get(pid)).find(Boolean);
}

async function moveTo(group: string, pid: number) {
  try {
    await writeFile(`${group}/cgroup.procs`, String(pid));
  } catch (error) {
    // The process ended meanwhile, or runs in real time, which the kernel keeps out.
    if (!vanished(error) && (error as NodeJS.ErrnoException).code !== 'EINVAL') throw error;
  }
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
