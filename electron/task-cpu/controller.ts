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

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The main process owns the setting so the budget survives hidden/reloaded windows. */
export class TaskCpuController {
  onFailure?: (status: TaskCpuLimitStatus) => void;
  private readonly roots = new Map<number, () => void>();
  private backend?: TaskCpuBackend;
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
    return { ...this.state };
  }

  /** Restore can fail before the desktop window is listening. */
  notifyCurrentFailure(): void {
    if (!this.state.enabled && this.state.error) this.onFailure?.({ ...this.state });
  }

  set(input: unknown): Promise<TaskCpuLimitStatus> {
    const next = parsePreference(input);
    return this.enqueue(() => this.apply(next, true));
  }

  private reportError(message: string): void {
    this.state = { ...this.state, error: message };
    warn('task-cpu', message);
  }

  private async apply(next: Preference, persist: boolean): Promise<TaskCpuLimitStatus> {
    if (this.closed) throw new Error('Parallel Code is closing.');
    const previous = this.state;
    try {
      if (next.enabled && !this.backend) {
        const backend = await this.loadBackend((message) => {
          void this.enqueue(async () => {
            if (this.closed || this.backend !== backend) return;
            this.releaseBackend();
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
        backend.setRoots([...this.roots.keys()]);
      }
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
      if (!previous.enabled) this.releaseBackend();
      else if (!this.closed) {
        try {
          await this.backend?.setPercent(previous.percent);
        } catch {
          this.releaseBackend();
          this.state.enabled = false;
        }
      }
      this.reportError(messageOf(error));
    }
    return { ...this.state };
  }

  private releaseBackend(): void {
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
  track(pid: number | undefined): () => void {
    if (!pid || pid <= 1 || pid === process.pid || this.closed) return () => {};
    const release = () => {
      if (this.roots.get(pid) !== release) return;
      this.roots.delete(pid);
      this.backend?.setRoots([...this.roots.keys()]);
    };
    this.roots.set(pid, release);
    this.backend?.setRoots([...this.roots.keys()]);
    return release;
  }

  dispose(): void {
    this.closed = true;
    this.releaseBackend();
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

export function trackTaskChild(child: ChildProcess): void {
  if (child.pid) child.once('exit', taskCpuLimit.track(child.pid));
}

/** Preserve the caller's stdio types and process-group options across the OS wrapper. */
export function spawnTask(
  command: string,
  args: string[],
  options: SpawnOptionsWithoutStdio | SpawnOptionsWithStdioTuple<StdioPipe, StdioPipe, StdioPipe>,
): ChildProcessWithoutNullStreams;
export function spawnTask(
  command: string,
  args: string[],
  options: SpawnOptionsWithStdioTuple<StdioNull, StdioPipe, StdioPipe>,
): ChildProcessByStdio<null, Readable, Readable>;
export function spawnTask(
  command: string,
  args: string[],
  options: SpawnOptions,
  launch?: typeof spawn,
): ChildProcess;
export function spawnTask(
  command: string,
  args: string[],
  options: SpawnOptions,
  launch = spawn,
): ChildProcess {
  const spec = taskCpuLimit.command(command, args);
  const child = launch(spec.command, spec.args, options);
  trackTaskChild(child);
  return child;
}
