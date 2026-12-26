import { spawn } from 'child_process';
import { spawnTask } from '../task-resources/controller.js';
import { trackOwnedProcess } from './process-owners.js';
import fs from 'fs';
import path from 'path';
import { resolveUserShell } from '../user-shell.js';
import { stripAnsi } from '../shared/prompt-detect.js';
import { utf8Text } from './utf8-text.js';
import { exec } from './git-exec.js';

/**
 * Per-project worktree scripts: setup, teardown, suspend and resume.
 *
 * All live in app state, never in a repo file, for the same reason as the
 * verify command: opening a hostile clone must not run commands on the host.
 * Setup runs in a visible task terminal (the PTY path in `pty.ts`); the others
 * run here, headless: teardown while the task shows its closing state, suspend
 * and resume in the background when a task is minimized and restored.
 */

export const WORKTREE_SCRIPT_MAX_LENGTH = 16 * 1024;
export const WORKTREE_SCRIPT_TIMEOUT_MS = 2 * 60_000;
export const WORKTREE_SCRIPT_OUTPUT_TAIL_CHARS = 8 * 1024;
/** Lines of output quoted in the failure notice; the rest is in the log tail. */
const FAILURE_EXCERPT_LINES = 6;
const KILL_GRACE_MS = 3_000;
/** How long output may keep arriving after the script exits. */
const EXIT_DRAIN_MS = 500;

/** Shells that understand `-e -c <script>` with POSIX semantics. */

const POSIX_SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'mksh', 'ash']);

export function validateWorktreeScript(script: unknown, label: string): asserts script is string {
  if (typeof script !== 'string' || !script.trim()) {
    throw new Error(`${label} must be a non-empty string`);
  }
  if (script.length > WORKTREE_SCRIPT_MAX_LENGTH) {
    throw new Error(`${label} too long (max ${WORKTREE_SCRIPT_MAX_LENGTH} chars)`);
  }
  if (script.includes('\0')) throw new Error(`${label} must not contain NUL characters`);
}

/** Normalised script text, or undefined when the value means "no script". */
export function optionalWorktreeScript(script: unknown, label: string): string | undefined {
  if (script === undefined || script === null) return undefined;
  if (typeof script === 'string' && !script.trim()) return undefined;
  validateWorktreeScript(script, label);
  return script;
}

export interface ScriptInvocation {
  file: string;
  args: string[];
  /** cmd.exe parses its own command line: pass `args` through unquoted. */
  windowsVerbatimArguments?: boolean;
}

interface InvocationOptions {
  platform?: NodeJS.Platform;
  /** The user's shell; resolved when omitted. */
  shell?: string;
  /** Docker tasks run inside the container, where only `/bin/sh` is certain. */
  docker?: boolean;
}

function shellKind(shell: string): 'posix' | 'cmd' | 'powershell' | 'other' {
  const base = path
    .basename(shell.replace(/\\/g, '/'))
    .toLowerCase()
    .replace(/\.exe$/, '');
  if (POSIX_SHELLS.has(base)) return 'posix';
  if (base === 'cmd') return 'cmd';
  if (base === 'powershell' || base === 'pwsh') return 'powershell';
  return 'other';
}

function scriptLines(script: string): string[] {
  return script
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/**
 * How to run a multi-line script so it stops at the first failing command,
 * whatever shell the user has. POSIX shells get `-e`; a non-POSIX login
 * shell (fish, nu, …) falls back to `/bin/sh`, so the script's syntax does
 * not depend on the login shell. On Windows, cmd.exe chains the lines with
 * `&&` and PowerShell stops on errors, including native exit codes.
 */
export function buildScriptInvocation(
  script: string,
  options: InvocationOptions = {},
): ScriptInvocation {
  const platform = options.platform ?? process.platform;
  if (options.docker) return { file: '/bin/sh', args: ['-e', '-c', script] };
  const shell = options.shell ?? resolveUserShell({ platform });
  const kind = shellKind(shell);

  if (platform !== 'win32') {
    return { file: kind === 'posix' ? shell : '/bin/sh', args: ['-e', '-c', script] };
  }
  if (kind === 'posix') return { file: shell, args: ['-e', '-c', script] };
  if (kind === 'powershell') {
    const prelude =
      "$ErrorActionPreference = 'Stop'; $PSNativeCommandUseErrorActionPreference = $true";
    return {
      file: shell,
      args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `${prelude}\n${script}`],
    };
  }
  // cmd.exe (also the fallback for anything else on Windows): one command line,
  // `/s` strips exactly the outer quotes so inner quotes survive.
  return {
    file: kind === 'cmd' ? shell : 'cmd.exe',
    args: ['/d', '/s', '/c', `"${scriptLines(script).join(' && ')}"`],
    windowsVerbatimArguments: true,
  };
}

/**
 * Variables worktree scripts can use, e.g. to copy from the main
 * checkout. No task id: `PARALLEL_CODE_TASK_ID` is the agent-hook identity,
 * which the PTY layer strips and child processes must not inherit.
 */
export function buildWorktreeScriptEnv(args: {
  projectRoot: string;
  worktreePath: string;
  branchName?: string;
}): Record<string, string> {
  return {
    PARALLEL_CODE_ROOT_PATH: args.projectRoot,
    PARALLEL_CODE_WORKTREE: args.worktreePath,
    PARALLEL_CODE_BRANCH: args.branchName ?? '',
  };
}

/** Linked worktrees of a repository (the main checkout excluded), as real paths. */
export async function listLinkedWorktrees(projectRoot: string): Promise<string[]> {
  const { stdout } = await exec('git', ['worktree', 'list', '--porcelain'], {
    cwd: projectRoot,
    maxBuffer: 8 * 1024 * 1024,
  });
  const paths = String(stdout)
    .split(/\r?\n/)
    .filter((line) => line.startsWith('worktree '))
    .map((line) => realpathOrResolve(line.slice('worktree '.length)));
  // The first entry is always the main working tree.
  return paths.slice(1);
}

export type WorktreeScriptLabel = 'Teardown' | 'Suspend' | 'Resume';

export type WorktreeScriptStatus = 'passed' | 'failed' | 'timed_out' | 'error' | 'skipped';

export interface WorktreeScriptResult {
  status: WorktreeScriptStatus;
  exitCode: number | null;
  outputTail: string;
  message?: string;
}

export interface WorktreeScriptRequest {
  worktreePath: string;
  /** Main checkout. No script runs there, even if a caller mixes them up. */
  projectRoot: string;
  script: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  /** The task the script counts toward in the Resources panel, when known. */
  taskId?: string;
}

export interface WorktreeScriptDeps {
  spawnImpl?: typeof spawn;
  platform?: NodeJS.Platform;
  shell?: string;
  /** Defaults to `git worktree list`; scripts only run in a listed worktree. */
  listWorktrees?: (projectRoot: string) => Promise<string[]>;
}

/**
 * Canonical form for comparing paths. The native realpath expands Windows
 * 8.3 short names (`RUNNER~1`), which git never prints and the JS realpath
 * keeps; Windows paths also compare without regard to case.
 */
export function realpathOrResolve(p: string): string {
  let resolved: string;
  try {
    resolved = fs.realpathSync.native(p);
  } catch {
    resolved = path.resolve(p);
  }
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function appendTail(tail: string, chunk: string): string {
  const next = tail + chunk;
  return next.length > WORKTREE_SCRIPT_OUTPUT_TAIL_CHARS
    ? next.slice(-WORKTREE_SCRIPT_OUTPUT_TAIL_CHARS)
    : next;
}

// Scripts on one worktree run one at a time, in the order they were asked for:
// a resume sent while the suspend is still stopping services waits for it, and
// so do the teardown and the removal of a task closed right after it was
// minimized.
const worktreeQueues = new Map<string, Promise<unknown>>();

function inWorktreeQueue<T>(key: string, run: () => Promise<T>): Promise<T> {
  const next = (worktreeQueues.get(key) ?? Promise.resolve()).then(run, run);
  const tail = next.catch(() => undefined);
  worktreeQueues.set(key, tail);
  void tail.then(() => {
    if (worktreeQueues.get(key) === tail) worktreeQueues.delete(key);
  });
  return next;
}

/**
 * Resolves once every script already asked for in the worktree has ended.
 * Removing a worktree waits for it, so a task closed or merged right after it
 * was minimized is not removed under its running suspend script. Scripts time
 * out, so the wait is bounded.
 */
export function waitForWorktreeScripts(worktreePath: string): Promise<void> {
  return inWorktreeQueue(realpathOrResolve(worktreePath), async () => undefined);
}

/** Runs a worktree script (teardown, suspend or resume) in the worktree, after
 *  any other script still running there, and reports how it ended. Never throws. */
export function runWorktreeScript(
  request: WorktreeScriptRequest,
  deps: WorktreeScriptDeps = {},
): Promise<WorktreeScriptResult> {
  return inWorktreeQueue(realpathOrResolve(request.worktreePath), () =>
    checkAndRunWorktreeScript(request, deps),
  );
}

async function checkAndRunWorktreeScript(
  request: WorktreeScriptRequest,
  deps: WorktreeScriptDeps,
): Promise<WorktreeScriptResult> {
  const skipped = (message: string): WorktreeScriptResult => ({
    status: 'skipped',
    exitCode: null,
    outputTail: '',
    message,
  });
  if (!fs.existsSync(request.worktreePath)) return skipped('The worktree no longer exists.');
  const target = realpathOrResolve(request.worktreePath);
  if (target === realpathOrResolve(request.projectRoot)) {
    return skipped('Worktree scripts never run in the main checkout.');
  }
  // A path the renderer sent is only trusted once git confirms it is one of
  // this repository's linked worktrees, so a stale or mistaken path can never
  // run the script in an unrelated folder.
  let linked: string[];
  try {
    linked = await (deps.listWorktrees ?? listLinkedWorktrees)(request.projectRoot);
  } catch (err) {
    return {
      status: 'error',
      exitCode: null,
      outputTail: '',
      message: `could not list worktrees: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (!linked.includes(target)) {
    return {
      status: 'error',
      exitCode: null,
      outputTail: '',
      message: `${request.worktreePath} is not a worktree of this repository, so it was not run`,
    };
  }
  return spawnWorktreeScript(request, deps);
}

function spawnWorktreeScript(
  request: WorktreeScriptRequest,
  deps: WorktreeScriptDeps,
): Promise<WorktreeScriptResult> {
  const platform = deps.platform ?? process.platform;
  const invocation = buildScriptInvocation(request.script, { platform, shell: deps.shell });
  const spawnImpl = deps.spawnImpl ?? spawn;
  const timeoutMs = request.timeoutMs ?? WORKTREE_SCRIPT_TIMEOUT_MS;

  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = trackOwnedProcess(
        spawnTask(
          invocation.file,
          invocation.args,
          {
            cwd: request.worktreePath,
            env: { ...process.env, ...request.env, NO_COLOR: '1', FORCE_COLOR: '0' },
            stdio: ['ignore', 'pipe', 'pipe'],
            detached: platform !== 'win32',
            windowsHide: true,
            windowsVerbatimArguments: invocation.windowsVerbatimArguments,
            taskGroup: request.taskId,
            forksAtOnce: true,
          },
          spawnImpl,
        ),
        request.taskId ? { kind: 'task', taskId: request.taskId } : undefined,
      );
    } catch (err) {
      resolve({
        status: 'error',
        exitCode: null,
        outputTail: '',
        message: err instanceof Error ? err.message : String(err),
      });
      return;
    }

    let outputTail = '';
    let settled = false;
    let timedOut = false;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const later = (ms: number, fn: () => void) => {
      const t = setTimeout(fn, ms);
      t.unref?.();
      timers.push(t);
    };
    const killTree = (signal: NodeJS.Signals) => {
      try {
        if (!child.pid) child.kill(signal);
        else if (platform === 'win32')
          // child.kill() would stop cmd.exe alone and leave e.g. docker running.
          spawnImpl('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
            stdio: 'ignore',
            windowsHide: true,
          }).on('error', () => undefined);
        else process.kill(-child.pid, signal);
      } catch {
        /* already gone */
      }
    };
    const finish = (result: WorktreeScriptResult) => {
      if (settled) return;
      settled = true;
      for (const t of timers) clearTimeout(t);
      // A grandchild may still hold the pipes; never wait on it.
      child.stdout?.destroy();
      child.stderr?.destroy();
      resolve(result);
    };
    const outcome = (code: number | null, signal: NodeJS.Signals | null): WorktreeScriptResult => {
      if (timedOut)
        return {
          status: 'timed_out',
          exitCode: code,
          outputTail,
          message: `timed out after ${Math.round(timeoutMs / 1000)} s`,
        };
      if (code === 0 && !signal) return { status: 'passed', exitCode: 0, outputTail };
      return {
        status: 'failed',
        exitCode: code,
        outputTail,
        ...(signal ? { message: `killed by ${signal}` } : {}),
      };
    };
    later(timeoutMs, () => {
      timedOut = true;
      killTree('SIGTERM');
      later(KILL_GRACE_MS, () => killTree('SIGKILL'));
      // Even if nothing ever reports an exit, the close or merge goes on.
      later(KILL_GRACE_MS * 2, () => finish(outcome(null, null)));
    });
    const onText = (text: string) => {
      outputTail = appendTail(outputTail, stripAnsi(text));
    };
    // A decoder each: a character split between chunks stays whole.
    child.stdout?.on('data', utf8Text(onText));
    child.stderr?.on('data', utf8Text(onText));
    child.on('error', (err) =>
      finish({ status: 'error', exitCode: null, outputTail, message: err.message }),
    );
    // 'close' waits for every holder of the pipes, including a backgrounded
    // grandchild; 'exit' is the script itself. Give the output a moment to
    // drain after 'exit', then settle without waiting for stragglers.
    child.on('close', (code, signal) => finish(outcome(code, signal)));
    child.on('exit', (code, signal) => later(EXIT_DRAIN_MS, () => finish(outcome(code, signal))));
  });
}

/**
 * A one-paragraph notice for a script that did not pass, quoting the last
 * lines of output, or undefined when there is nothing to report.
 */
export function describeWorktreeScriptFailure(
  label: WorktreeScriptLabel,
  result: WorktreeScriptResult,
): string | undefined {
  if (result.status === 'passed' || result.status === 'skipped') return undefined;
  const how =
    result.status === 'timed_out'
      ? (result.message ?? 'timed out')
      : result.status === 'error'
        ? `could not start: ${result.message ?? 'unknown error'}`
        : result.exitCode === null && result.message
          ? `was ${result.message}`
          : `exited with code ${result.exitCode ?? '?'}${result.message ? ` (${result.message})` : ''}`;
  const excerpt = result.outputTail
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0)
    .slice(-FAILURE_EXCERPT_LINES)
    .join('\n');
  return `${label} script ${how}.${excerpt ? `\n${excerpt}` : ''}`;
}
