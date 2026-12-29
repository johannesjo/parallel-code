import { spawn } from 'child_process';
import { spawnTask } from '../task-resources/controller.js';
import { trackOwnedProcess } from './process-owners.js';
import { existsSync } from 'fs';
import { resolveUserShell } from '../user-shell.js';
import { buildScriptInvocation } from './worktree-scripts.js';
import { utf8Text } from './utf8-text.js';
import { hasOwnChanges } from './git.js';
import { exec } from './git-exec.js';
import { stripAnsi } from '../shared/prompt-detect.js';
import { HELD_RUN_MESSAGE, pendingVerificationRun } from '../shared/verification-run.js';
import type { VerificationRun, VerificationRunStatus } from './shared-types.js';

/** Enough for a heavy test suite, which the CPU limit for one task can make twice as slow. */
export const VERIFY_TIMEOUT_MS = 20 * 60_000;
/** Ten tasks must not run ten test suites at once; extra runs wait in FIFO order. */
export const VERIFY_MAX_CONCURRENT = 2;
export const VERIFY_OUTPUT_TAIL_CHARS = 32 * 1024;
export const VERIFY_COMMAND_MAX_LENGTH = 4096;
const KILL_GRACE_MS = 3_000;
/** How long output may still arrive after the command's shell exits. */
const EXIT_DRAIN_MS = 500;
/** Niceness added to background runs; everything the shell forks inherits it. */
export const VERIFY_LOW_PRIORITY = 10;

export interface VerifyRequest {
  /** Cancel handle and "one run per task" key: starting a run with a key that
   *  is already running cancels the older run first. */
  key: string;
  /** The task the run counts toward in the Resources panel. */
  taskId: string;
  worktreePath: string;
  command: string;
  /** Automatic suite checks require this HEAD and a clean tree at execution time. */
  expectedHeadSha?: string;
  /** Extra variables visible to the command (task id, branch, …). */
  env?: Record<string, string>;
  /** Background runs yield the CPU to the agents and the app. */
  lowPriority?: boolean;
  /** Run inside this running Docker container, which mounts the worktree at the
   *  same path, instead of on the host. A cancelled or timed-out run stops the
   *  local `docker exec` client; the container goes when its agent does. */
  container?: string;
  timeoutMs?: number;
  onOutput?: (chunk: string) => void;
  /** Called once when the run gets its slot, with the `startedAt` its result will
   *  carry. Never called for a run cancelled while it was queued. */
  onStart?: (startedAt: string) => void;
}

export interface VerifyRunnerDeps {
  spawnImpl?: typeof spawn;
  shell?: string;
  maxConcurrent?: number;
  platform?: NodeJS.Platform;
}

export interface VerificationRunner {
  start(request: VerifyRequest): Promise<VerificationRun>;
  cancel(key: string): boolean;
  /** Stops every run whose key starts with `prefix`, e.g. all of a task's suite checks. */
  cancelPrefix(prefix: string): boolean;
  /** Stops every running and queued run, e.g. when the app quits. */
  cancelAll(): void;
  isRunning(key: string): boolean;
}

interface GitSnapshot {
  headSha: string | null;
  dirty: boolean;
}

/** How the command ended; merged with the git snapshot into the final run. */
interface RunOutcome {
  status: VerificationRunStatus;
  exitCode: number | null;
  outputTail: string;
  message?: string;
}

type EndReason = Pick<RunOutcome, 'status' | 'message'>;
type SpawnDeps = Required<Pick<VerifyRunnerDeps, 'spawnImpl' | 'shell' | 'platform'>>;
type Child = ReturnType<typeof spawn>;

/** Variables a verify command can use to namespace shared resources such as a
 *  database name or a port, so parallel worktrees don't collide. */
export function buildVerifyEnv(args: {
  taskId: string;
  branchName?: string;
  worktreePath: string;
}): Record<string, string> {
  return {
    PARALLEL_CODE_TASK_ID: args.taskId,
    PARALLEL_CODE_BRANCH: args.branchName ?? '',
    PARALLEL_CODE_WORKTREE: args.worktreePath,
  };
}

export function validateVerifyCommand(command: unknown): asserts command is string {
  if (typeof command !== 'string' || !command.trim()) {
    throw new Error('verify command must be a non-empty string');
  }
  if (command.length > VERIFY_COMMAND_MAX_LENGTH) {
    throw new Error(`verify command too long (max ${VERIFY_COMMAND_MAX_LENGTH} chars)`);
  }
}

async function snapshotGitState(worktreePath: string): Promise<GitSnapshot> {
  // No HEAD means no checkout (gitIsolation 'none') or no git: the run still
  // happens, it just can't be pinned. A status failure on its own (index.lock
  // while the agent commits) keeps the pin and counts as dirty, not clean.
  const [headSha, dirty] = await Promise.all([
    exec('git', ['rev-parse', 'HEAD'], { cwd: worktreePath }).then(
      ({ stdout }) => stdout.trim() || null,
      () => null,
    ),
    hasOwnChanges(worktreePath).catch(() => null),
  ]);
  return { headSha, dirty: dirty ?? headSha !== null };
}

function appendTail(tail: string, chunk: string): string {
  const next = tail + chunk;
  return next.length > VERIFY_OUTPUT_TAIL_CHARS ? next.slice(-VERIFY_OUTPUT_TAIL_CHARS) : next;
}

function killProcessTree(
  child: Child,
  deps: SpawnDeps,
  opts: { waitForClose?: boolean } = {},
): void {
  const pid = child.pid;
  const signalGroup = (signal: NodeJS.Signals) => {
    try {
      if (!pid) child.kill(signal);
      else if (deps.platform === 'win32')
        // child.kill() would stop the shell alone and leave `npm test` running.
        deps
          .spawnImpl('taskkill', ['/pid', String(pid), '/T', '/F'], {
            stdio: 'ignore',
            windowsHide: true,
          })
          .on('error', () => undefined);
      else process.kill(-pid, signal);
    } catch {
      /* already gone */
    }
  };
  signalGroup('SIGTERM');
  const hardKill = setTimeout(() => signalGroup('SIGKILL'), KILL_GRACE_MS);
  hardKill.unref?.();
  // 'close' means the group is gone, unless the pipes were closed by hand
  // while what the command left behind still runs.
  if (opts.waitForClose !== false) child.once('close', () => clearTimeout(hardKill));
}

function formatTimeout(ms: number): string {
  return ms >= 60_000 ? `${Math.round(ms / 60_000)} min` : `${Math.round(ms / 1000)} s`;
}

function exitOutcome(code: number | null, signal: NodeJS.Signals | null): EndReason {
  if (code === 0) return { status: 'passed' };
  return { status: 'failed', ...(signal ? { message: `Killed by ${signal}.` } : {}) };
}

function spawnCommand(request: VerifyRequest, deps: SpawnDeps): Child {
  if (request.container) {
    // The container keeps its own environment; only the run's variables cross over.
    const env = { ...request.env, NO_COLOR: '1', FORCE_COLOR: '0' };
    return deps.spawnImpl(
      'docker',
      [
        'exec',
        '-w',
        request.worktreePath,
        ...Object.entries(env).flatMap(([name, value]) => ['-e', `${name}=${value}`]),
        request.container,
        'sh',
        '-c',
        request.command,
      ],
      {
        cwd: request.worktreePath,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
      },
    );
  }
  const env = { ...process.env, ...request.env, NO_COLOR: '1', FORCE_COLOR: '0' };
  if (deps.platform === 'win32') {
    // cmd.exe takes `/c`, not `-c`: handed `-c`, it reads commands from the closed
    // stdin and exits 0 without running the check. Each shell gets its own form.
    const invocation = buildScriptInvocation(request.command, {
      platform: deps.platform,
      shell: deps.shell,
    });
    return spawnTask(
      invocation.file,
      invocation.args,
      {
        cwd: request.worktreePath,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsVerbatimArguments: invocation.windowsVerbatimArguments,
        taskGroup: request.taskId,
      },
      deps.spawnImpl,
    );
  }
  const shellArgs = [deps.shell, '-c', request.command];
  // Started under `nice` rather than reniced after spawn, so nothing the shell
  // forks early runs at full priority. Both desktop targets ship `nice`.
  const [file, ...args] =
    request.lowPriority && process.platform !== 'win32'
      ? ['nice', '-n', String(VERIFY_LOW_PRIORITY), ...shellArgs]
      : shellArgs;
  return spawnTask(
    file,
    args,
    {
      cwd: request.worktreePath,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      // Own process group so `npm test` and every child it forks die together.
      detached: process.platform !== 'win32',
      taskGroup: request.taskId,
      forksAtOnce: true,
    },
    deps.spawnImpl,
  );
}

const CANCELLED: EndReason = { status: 'cancelled', message: 'Cancelled.' };

/** Streams output and settles once the child exits, is cancelled, or times out. */
function watchCommand(
  child: Child,
  request: VerifyRequest,
  signal: AbortSignal,
  deps: SpawnDeps,
): Promise<RunOutcome> {
  return new Promise((resolve) => {
    let outputTail = '';
    let settled = false;
    // Recorded before the kill so the close handler can name the reason.
    let killed: EndReason | null = null;
    const kill = (reason: EndReason) => {
      killed = reason;
      killProcessTree(child, deps);
    };
    const timeoutMs = request.timeoutMs ?? VERIFY_TIMEOUT_MS;
    const timeout = setTimeout(
      () => kill({ status: 'timed_out', message: `Timed out after ${formatTimeout(timeoutMs)}.` }),
      timeoutMs,
    );
    const onAbort = () => kill(CANCELLED);
    const finish = (exitCode: number | null, reason: EndReason) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      signal.removeEventListener('abort', onAbort);
      resolve({ ...reason, exitCode, outputTail });
    };
    const onChunk = (chunk: string) => {
      const text = stripAnsi(chunk);
      outputTail = appendTail(outputTail, text);
      request.onOutput?.(text);
    };
    child.stdout?.on('data', utf8Text(onChunk));
    child.stderr?.on('data', utf8Text(onChunk));
    signal.addEventListener('abort', onAbort, { once: true });
    child.on('error', (err) => finish(null, { status: 'error', message: err.message }));
    child.on('close', (code, sig) => finish(code, killed ?? exitOutcome(code, sig)));
    // 'close' also waits for a server the command left running in the
    // background, which holds the pipes: the run would hang until the timeout
    // and report "Timed out". Settle soon after the shell exits instead, and
    // stop what it left behind, as the timeout would have.
    child.on('exit', (code, sig) => {
      setTimeout(() => {
        if (settled) return;
        finish(code, killed ?? exitOutcome(code, sig));
        child.stdout?.destroy();
        child.stderr?.destroy();
        // On Windows nothing names what the shell left once it is gone, and its
        // pid may already belong to another program.
        if (deps.platform !== 'win32') killProcessTree(child, deps, { waitForClose: false });
      }, EXIT_DRAIN_MS).unref?.();
    });
  });
}

function failedToStart(message: string): RunOutcome {
  return { status: 'error', exitCode: null, outputTail: '', message };
}

function runCommand(
  request: VerifyRequest,
  signal: AbortSignal,
  deps: SpawnDeps,
): Promise<RunOutcome> {
  // Cancelled while git was read. The worktree may be going away.
  if (signal.aborted) return Promise.resolve({ ...CANCELLED, exitCode: null, outputTail: '' });
  // Spawning in a missing cwd reports ENOENT for the shell, which misleads.
  if (!existsSync(request.worktreePath)) {
    return Promise.resolve(failedToStart(`Worktree directory is missing: ${request.worktreePath}`));
  }
  let child: Child;
  try {
    child = trackOwnedProcess(spawnCommand(request, deps), {
      kind: 'task',
      taskId: request.taskId,
    });
  } catch (err) {
    // Node throws synchronously for e.g. ENOTDIR or E2BIG; the rest arrive as
    // 'error' events and are handled in watchCommand.
    return Promise.resolve(failedToStart(err instanceof Error ? err.message : String(err)));
  }
  return watchCommand(child, request, signal, deps);
}

async function execute(
  request: VerifyRequest,
  signal: AbortSignal,
  deps: SpawnDeps,
): Promise<VerificationRun> {
  const startedAt = new Date().toISOString();
  request.onStart?.(startedAt);
  const snapshot = await snapshotGitState(request.worktreePath);
  if (
    request.expectedHeadSha !== undefined &&
    (snapshot.headSha !== request.expectedHeadSha || snapshot.dirty)
  ) {
    return {
      command: request.command,
      ...snapshot,
      headShaAfter: snapshot.headSha,
      dirtyAfter: snapshot.dirty,
      startedAt,
      finishedAt: new Date().toISOString(),
      status: 'cancelled',
      exitCode: null,
      outputTail: '',
      message: HELD_RUN_MESSAGE,
    };
  }
  const outcome = await runCommand(request, signal, deps);
  const after = await snapshotGitState(request.worktreePath);
  return {
    command: request.command,
    ...snapshot,
    headShaAfter: after.headSha,
    dirtyAfter: after.dirty,
    startedAt,
    ...outcome,
    finishedAt: new Date().toISOString(),
  };
}

export function createVerificationRunner(deps: VerifyRunnerDeps = {}): VerificationRunner {
  const spawnImpl = deps.spawnImpl ?? spawn;
  const maxConcurrent = deps.maxConcurrent ?? VERIFY_MAX_CONCURRENT;
  const active = new Map<string, AbortController>();
  const waiting: Array<() => void> = [];
  let inFlight = 0;

  const acquireSlot = (signal: AbortSignal): Promise<void> =>
    new Promise((resolve, reject) => {
      const onAbort = () => reject(new Error('cancelled'));
      if (signal.aborted) {
        onAbort();
        return;
      }
      if (inFlight < maxConcurrent) {
        inFlight += 1;
        resolve();
        return;
      }
      // Settle at once on cancel rather than when a slot frees up, which can
      // be a full timeout away; the stale waiter is skipped when its turn comes.
      signal.addEventListener('abort', onAbort, { once: true });
      waiting.push(() => {
        signal.removeEventListener('abort', onAbort);
        if (signal.aborted) return;
        inFlight += 1;
        resolve();
      });
    });

  const releaseSlot = (): void => {
    inFlight -= 1;
    while (waiting.length > 0 && inFlight < maxConcurrent) waiting.shift()?.();
  };

  const cancel = (key: string): boolean => {
    const controller = active.get(key);
    if (!controller) return false;
    active.delete(key);
    controller.abort();
    return true;
  };

  const start = async (request: VerifyRequest): Promise<VerificationRun> => {
    cancel(request.key);
    const controller = new AbortController();
    active.set(request.key, controller);
    const shell = deps.shell ?? resolveUserShell();
    const pending = pendingVerificationRun(request.command);
    try {
      await acquireSlot(controller.signal);
    } catch {
      return {
        ...pending,
        status: 'cancelled',
        finishedAt: new Date().toISOString(),
        message: 'Cancelled before it started.',
      };
    }
    try {
      return await execute(request, controller.signal, {
        spawnImpl,
        shell,
        platform: deps.platform ?? process.platform,
      });
    } finally {
      releaseSlot();
      if (active.get(request.key) === controller) active.delete(request.key);
    }
  };

  const cancelPrefix = (prefix: string): boolean => {
    const keys = [...active.keys()].filter((key) => key.startsWith(prefix));
    for (const key of keys) cancel(key);
    return keys.length > 0;
  };

  const cancelAll = (): void => {
    cancelPrefix('');
  };

  return { start, cancel, cancelPrefix, cancelAll, isRunning: (key) => active.has(key) };
}

export const verificationRunner = createVerificationRunner();
