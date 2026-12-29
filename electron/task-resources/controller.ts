import {
  spawn,
  type ChildProcess,
  type ChildProcessByStdio,
  type ChildProcessWithoutNullStreams,
  type SpawnOptions,
  type SpawnOptionsWithoutStdio,
  type SpawnOptionsWithStdioTuple,
  type StdioNull,
  type StdioPipe,
} from 'node:child_process';
import { constants, setPriority } from 'node:os';
import type { Readable } from 'node:stream';
import { errMessage, warn } from '../log.js';
import { openLinuxTaskGroups, type TaskGroupEvents, type TaskGroups } from './linux.js';

type OpenGroups = (events: TaskGroupEvents) => Promise<TaskGroups>;

/** Work outside any task shares the computer as if it were one task. */
const NO_TASK = 'no-task';

/**
 * macOS and Windows have no task groups, so a task runs at this lower priority there
 * (nice 10, or below normal on Windows): it still gets every idle core, but the app
 * and the user's other programs go first. What a process starts later inherits it.
 */
const TASK_PRIORITY = constants.priority.PRIORITY_BELOW_NORMAL;

const lowersPriority = () => process.platform === 'darwin' || process.platform === 'win32';

function lowerPriority(pid: number): void {
  try {
    setPriority(pid, TASK_PRIORITY);
  } catch {
    // It has ended already, or runs lower than this already.
  }
}

/** How to start a command so that it runs at task priority from the start. */
interface TaskLaunch {
  command: string;
  args: string[];
  /** It starts at task priority already, so `track` leaves it as it is. */
  lowered: boolean;
}

/**
 * A shell given a command line can fork before a priority set after spawn reaches
 * it, so on macOS it starts under `nice`. Windows has nothing like it: there `track`
 * lowers the process as soon as it is spawned. On Linux, task groups take in what
 * it forked as well.
 */
export function launchAtTaskPriority(command: string, args: string[]): TaskLaunch {
  if (process.platform !== 'darwin') return { command, args, lowered: false };
  return {
    command: '/usr/bin/nice',
    args: ['-n', String(TASK_PRIORITY), command, ...args],
    lowered: true,
  };
}

/**
 * Splits the CPU evenly between busy tasks and bounds the CPU and memory they use on
 * Linux, and lowers their priority on macOS and Windows. Either way, everything else on
 * the computer goes first.
 */
export class TaskResources {
  onOutOfMemory?: (taskGroup: string) => void;
  /** Kept from the start, because a task can start before its group can exist. */
  private readonly roots = new Map<number, { taskGroup: string }>();
  private groups?: TaskGroups;
  private opening?: Promise<void>;
  private started = false;
  private closed = false;
  private lastProblem?: string;

  constructor(private readonly openGroups: OpenGroups) {}

  /** The first try can time out on a busy computer, so the next task tries again. */
  start(): Promise<void> {
    this.started = true;
    this.opening ??= this.open().finally(() => {
      this.opening = undefined;
    });
    return this.opening;
  }

  private async open(): Promise<void> {
    if (this.closed || this.groups) return;
    try {
      const groups = await this.openGroups({
        onStop: (reason) => this.stop(reason),
        onOutOfMemory: (taskGroup) => this.onOutOfMemory?.(taskGroup),
      });
      if (this.closed) return groups.dispose();
      this.groups = groups;
      this.adopt(new Map(Array.from(this.roots, ([pid, { taskGroup }]) => [pid, taskGroup])));
    } catch (error) {
      this.stop(errMessage(error));
    }
  }

  private adopt(roots: ReadonlyMap<number, string>): void {
    try {
      this.groups?.adopt(roots);
    } catch (error) {
      this.stop(errMessage(error));
    }
  }

  private stop(reason: string): void {
    if (this.closed) return;
    // Where the system cannot do it, every task would repeat the same line.
    if (reason !== this.lastProblem)
      warn('task-resources', `One heavy task can slow down everything else. ${reason}`);
    this.lastProblem = reason;
    // shortcut: what runs in the old groups keeps its limits there but goes unreported,
    // and new groups get the full limits again; keep the old ones open if that ever matters.
    this.groups?.dispose();
    this.groups = undefined;
  }

  /**
   * Returns a function to call when the process has exited. `lowered`: it started
   * at task priority, as `launchAtTaskPriority` has it start.
   */
  track(pid: number | undefined, taskGroup = NO_TASK, lowered = false): () => void {
    if (!pid || pid <= 1 || pid === process.pid || this.closed) return () => {};
    if (!lowered && lowersPriority()) lowerPriority(pid);
    const root = { taskGroup };
    this.roots.set(pid, root);
    if (this.groups) this.adopt(new Map([[pid, taskGroup]]));
    else if (this.started) void this.start();
    return () => {
      if (this.roots.get(pid) === root) this.roots.delete(pid);
    };
  }

  dispose(): void {
    this.closed = true;
    this.groups?.dispose();
    this.groups = undefined;
    this.roots.clear();
  }
}

export const taskResources = new TaskResources(openLinuxTaskGroups);

export function trackTaskChild(child: ChildProcess, taskGroup?: string, lowered = false): void {
  if (child.pid) child.once('exit', taskResources.track(child.pid, taskGroup, lowered));
}

/**
 * `taskGroup` is the id of the task the process works for, whose share it uses.
 * `forksAtOnce`: the command can start others at once, as a shell given a command
 * line does, so it starts as `launchAtTaskPriority` has it.
 */
type TaskSpawnOptions<T> = T & { taskGroup?: string; forksAtOnce?: boolean };

/** `spawn` for the work of a task. The overloads keep the caller's stdio types. */
export function spawnTask(
  command: string,
  args: string[],
  options: TaskSpawnOptions<
    SpawnOptionsWithoutStdio | SpawnOptionsWithStdioTuple<StdioPipe, StdioPipe, StdioPipe>
  >,
): ChildProcessWithoutNullStreams;
export function spawnTask(
  command: string,
  args: string[],
  options: TaskSpawnOptions<SpawnOptionsWithStdioTuple<StdioNull, StdioPipe, StdioPipe>>,
): ChildProcessByStdio<null, Readable, Readable>;
export function spawnTask(
  command: string,
  args: string[],
  options: TaskSpawnOptions<SpawnOptions>,
  launch?: typeof spawn,
): ChildProcess;
export function spawnTask(
  command: string,
  args: string[],
  { taskGroup, forksAtOnce, ...options }: TaskSpawnOptions<SpawnOptions>,
  launch = spawn,
): ChildProcess {
  const start = forksAtOnce
    ? launchAtTaskPriority(command, args)
    : { command, args, lowered: false };
  const child = launch(start.command, start.args, options);
  trackTaskChild(child, taskGroup, start.lowered);
  return child;
}
