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
import type { Readable } from 'node:stream';
import { errMessage, warn } from '../log.js';
import { openLinuxTaskGroups, type TaskGroupEvents, type TaskGroups } from './linux.js';

type OpenGroups = (events: TaskGroupEvents) => Promise<TaskGroups>;

/** Work outside any task shares the computer as if it were one task. */
const NO_TASK = 'no-task';

/**
 * Splits the CPU evenly between busy tasks, bounds the memory they use and lets
 * everything else on the computer go first.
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

  /** Returns a function to call when the process has exited. */
  track(pid: number | undefined, taskGroup = NO_TASK): () => void {
    if (!pid || pid <= 1 || pid === process.pid || this.closed) return () => {};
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

export function trackTaskChild(child: ChildProcess, taskGroup?: string): void {
  if (child.pid) child.once('exit', taskResources.track(child.pid, taskGroup));
}

/** `taskGroup` is the id of the task the process works for, whose share it uses. */
type TaskSpawnOptions<T> = T & { taskGroup?: string };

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
  { taskGroup, ...options }: TaskSpawnOptions<SpawnOptions>,
  launch = spawn,
): ChildProcess {
  const child = launch(command, args, options);
  trackTaskChild(child, taskGroup);
  return child;
}
