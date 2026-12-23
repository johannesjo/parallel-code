import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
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
import { warn } from '../log.js';
import { atomicWriteFileSync } from '../mcp/atomic.js';
import type { TaskCpuLimitStatus } from '../ipc/shared-types.js';
import type { TaskCpuBackend, TaskCpuCommand } from './types.js';

type Preference = Pick<TaskCpuLimitStatus, 'enabled' | 'percent'>;
type LoadBackend = (onError: (message: string) => void) => Promise<TaskCpuBackend>;

function parsePreference(value: unknown): Preference {
  if (
    !value ||
    typeof value !== 'object' ||
    !('enabled' in value) ||
    typeof value.enabled !== 'boolean' ||
    !('percent' in value) ||
    typeof value.percent !== 'number' ||
    !Number.isInteger(value.percent) ||
    value.percent < 1 ||
    value.percent > 100
  ) {
    throw new Error('Choose a whole CPU percentage from 1 to 100.');
  }
  return { enabled: value.enabled, percent: value.percent };
}

/** Work outside any task shares the CPU as if it were one task. */
const NO_TASK = 'no-task';

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The main process owns the setting so the budget survives hidden/reloaded windows. */
export class TaskCpuController {
  onFailure?: (status: TaskCpuLimitStatus) => void;
  private readonly roots = new Map<number, { cpuGroup: string }>();
  private backend?: TaskCpuBackend;
  private sharing = false;
  /** Why there is no backend any more. */
  private stopReason?: string;
  private startingToShare?: Promise<void>;
  private state: TaskCpuLimitStatus = { enabled: false, percent: 50 };
  private queue: Promise<void> = Promise.resolve();
  private file?: string;
  private closed = false;

  constructor(private readonly loadBackend: LoadBackend) {}

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  restore(directory: string): Promise<void> {
    this.file = join(directory, 'task-cpu-limit.json');
    const file = this.file;
    return this.enqueue(async () => {
      if (!existsSync(file)) return;
      try {
        const saved = parsePreference(JSON.parse(readFileSync(file, 'utf8')));
        this.state.percent = saved.percent;
        await this.apply(saved, false);
      } catch (error) {
        this.reportError(messageOf(error));
      }
    });
  }

  async get(): Promise<TaskCpuLimitStatus> {
    await this.queue;
    return this.status();
  }

  private status(): TaskCpuLimitStatus {
    const sharingError = this.sharing && !this.backend && this.stopReason;
    return { ...this.state, ...(sharingError && { sharingError }) };
  }

  /** Restore can fail before the desktop window is listening. */
  notifyCurrentFailure(): void {
    if (!this.state.enabled && this.state.error) this.onFailure?.(this.status());
  }

  set(input: unknown): Promise<TaskCpuLimitStatus> {
    const next = parsePreference(input);
    return this.enqueue(() => this.apply(next, true));
  }

  /**
   * Splits the CPU evenly between busy tasks, with or without a limit, and lets
   * everything else go first. Only the Linux backend can do this. The first
   * try can time out on a busy computer, so the next task tries again.
   */
  share(): Promise<void> {
    this.sharing = true;
    this.startingToShare ??= this.enqueue(() => this.startSharing()).finally(() => {
      this.startingToShare = undefined;
    });
    return this.startingToShare;
  }

  private async startSharing(): Promise<void> {
    if (this.closed || this.backend) return;
    try {
      await (await this.openBackend()).setPercent(null);
    } catch (error) {
      const reason = messageOf(error);
      // Where the system cannot do it, every task would repeat the same line.
      if (reason !== this.stopReason)
        warn('task-cpu', `Tasks run without equal CPU shares. ${reason}`);
      this.releaseBackend(reason);
    }
  }

  private reportError(message: string): void {
    this.state = { ...this.state, error: message };
    warn('task-cpu', message);
  }

  private async openBackend(): Promise<TaskCpuBackend> {
    const backend = await this.loadBackend((message) => {
      void this.enqueue(async () => {
        if (this.closed || this.backend !== backend) return;
        this.releaseBackend(message);
        // Without a limit there is no setting to correct; the next task restores sharing.
        if (!this.state.enabled) return warn('task-cpu', message);
        this.state.enabled = false;
        this.reportError(message);
        this.notifyCurrentFailure();
      });
    });
    if (this.closed) {
      backend.dispose();
      throw new Error('Parallel Code is closing.');
    }
    this.backend = backend;
    this.syncRoots();
    return backend;
  }

  private syncRoots(): void {
    this.backend?.setRoots(
      new Map(Array.from(this.roots, ([pid, { cpuGroup }]) => [pid, cpuGroup])),
    );
  }

  private async apply(next: Preference, persist: boolean): Promise<TaskCpuLimitStatus> {
    if (this.closed) throw new Error('Parallel Code is closing.');
    const previous = this.state;
    try {
      if (next.enabled && !this.backend) await this.openBackend();
      await this.backend?.setPercent(next.enabled ? next.percent : null);
      if (this.closed) throw new Error('Parallel Code is closing.');
      if (persist && this.file) {
        mkdirSync(dirname(this.file), { recursive: true });
        atomicWriteFileSync(this.file, JSON.stringify(next));
      }
      this.state = { ...next };
    } catch (error) {
      // Persistence and the OS update form one user action. Put the running
      // workload back on its previous budget if either part failed.
      if (!previous.enabled && !this.sharing) this.releaseBackend(messageOf(error));
      else if (!this.closed) {
        try {
          await this.backend?.setPercent(previous.enabled ? previous.percent : null);
        } catch {
          this.releaseBackend(messageOf(error));
          this.state.enabled = false;
        }
      }
      this.reportError(messageOf(error));
    }
    return this.status();
  }

  private releaseBackend(reason: string): void {
    this.stopReason = reason;
    const backend = this.backend;
    this.backend = undefined;
    backend?.dispose();
  }

  command(command: string, args: string[]): TaskCpuCommand {
    return this.backend?.wrapCommand?.(command, args) ?? { command, args };
  }

  /** SDK-managed processes use their own spawn function. */
  waitForLaunch(): Promise<void> | undefined {
    return this.backend?.waitForLaunch?.();
  }

  /** Keep birth/exit registrations even while off so enabling includes live tasks. */
  track(pid: number | undefined, cpuGroup = NO_TASK): () => void {
    if (!pid || pid <= 1 || pid === process.pid || this.closed) return () => {};
    const root = { cpuGroup };
    this.roots.set(pid, root);
    this.syncRoots();
    if (this.sharing && !this.backend) void this.share();
    return () => {
      if (this.roots.get(pid) !== root) return;
      this.roots.delete(pid);
      this.syncRoots();
    };
  }

  dispose(): void {
    this.closed = true;
    this.releaseBackend('Parallel Code is closing.');
    this.roots.clear();
  }
}

export const taskCpuLimit = new TaskCpuController(async (onError) => {
  if (process.platform === 'linux') {
    const { createLinuxTaskCpuBackend } = await import('./linux.js');
    return createLinuxTaskCpuBackend(onError);
  }
  if (process.platform === 'darwin') {
    const { createMacTaskCpuBackend } = await import('./mac.js');
    return createMacTaskCpuBackend(onError);
  }
  throw new Error('The task CPU target is available on macOS and Linux.');
});

export function trackTaskChild(child: ChildProcess, cpuGroup?: string): void {
  if (child.pid) child.once('exit', taskCpuLimit.track(child.pid, cpuGroup));
}

/** `cpuGroup` is the id of the task the process works for, whose share of the CPU it uses. */
type TaskSpawnOptions<T> = T & { cpuGroup?: string };

/** Preserve the caller's stdio types and process-group options across the OS wrapper. */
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
  { cpuGroup, ...options }: TaskSpawnOptions<SpawnOptions>,
  launch = spawn,
): ChildProcess {
  const spec = taskCpuLimit.command(command, args);
  const child = launch(spec.command, spec.args, options);
  trackTaskChild(child, cpuGroup);
  return child;
}
