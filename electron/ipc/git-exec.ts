// Traced child-process runners shared by the backend modules that run git.
// Run git only through these (git-exec.test.ts checks): in a worktree a Docker
// agent could write, they add the options that keep git from running anything
// the agent planted, give git the git dirs the worktree had before the agent
// ran, and refuse when the worktree no longer leads to them (see
// sandboxed-worktrees.ts). gh, which runs git there itself, gets the same git
// dirs and settings through its environment.

import { AsyncLocalStorage } from 'async_hooks';
import {
  execFile,
  execFileSync as _execFileSync,
  spawn,
  spawnSync,
  type ChildProcess,
  type SpawnOptions,
} from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { promisify } from 'util';
import { debug as logDebug, warn as logWarn } from '../log.js';
import { stripAnsi } from '../shared/prompt-detect.js';
import { trackTaskChild } from '../task-resources/controller.js';
import {
  gitFileTarget,
  sandboxedGitRun,
  sandboxedToolEnv,
  sandboxedWorktreeOf,
} from './sandboxed-worktrees.js';
import { utf8Text } from './utf8-text.js';

const _exec = promisify(execFile);

function cwdOf(options: unknown): string | undefined {
  if (typeof options !== 'object' || options === null || !('cwd' in options)) return undefined;
  const { cwd } = options;
  if (typeof cwd === 'string') return cwd;
  return cwd instanceof URL ? fileURLToPath(cwd) : undefined;
}

/** The environment `options` set, or the app's when they set none. */
function envOf(options: unknown): NodeJS.ProcessEnv {
  const given: { env?: unknown } = typeof options === 'object' && options !== null ? options : {};
  return typeof given.env === 'object' && given.env !== null
    ? (given.env as NodeJS.ProcessEnv)
    : process.env;
}

/** `options` with `env` added to its environment, or to the app's when it sets none. */
function withEnv(options: unknown, env: Record<string, string>): object {
  const given = typeof options === 'object' && options !== null ? options : {};
  return { ...given, env: { ...envOf(options), ...env } };
}

/**
 * The arguments and options to run `cmd` with. A git command is traced (a
 * `debug` entry under category `git`, so verbose logs can reconstruct the
 * command stream) and hardened when it runs in a sandboxed worktree, as is the
 * git gh runs there; that may throw.
 */
function prepare<O>(cmd: string, args: string[], options: O): [string[], O | object] {
  if (cmd === 'gh') {
    const env = sandboxedToolEnv(cwdOf(options) ?? process.cwd(), envOf(options));
    return [args, env ? withEnv(options, env) : options];
  }
  if (cmd !== 'git') return [args, options];
  logDebug('git', args.join(' '));
  const run = sandboxedGitRun(args, cwdOf(options));
  return [run.args, run.env ? withEnv(options, run.env) : options];
}

/** Git commands that run the project's hooks, which can be as heavy as its whole test suite. */
const RUNS_HOOKS = /^(checkout|commit|merge|push|rebase|worktree add)( |$)/;

/**
 * As part of the app, hooks would go ahead of every task and could use all the memory. Those
 * of each checkout get the limits of a task, so that hooks in several don't share them.
 */
function trackHooks(args: string[], cwd: string | undefined, child?: ChildProcess): void {
  // A document's commit sets options before the command: `-c user.name=… commit`.
  const command = args.findIndex((arg, i) => !arg.startsWith('-') && args[i - 1] !== '-c');
  if (child && RUNS_HOOKS.test(args.slice(command).join(' ')))
    trackTaskChild(child, cwd && path.basename(cwd));
}

/** Run a command (git or any other `execFile` invocation); see `prepare`. */
export const exec: typeof _exec = ((cmd: string, args: string[], options?: unknown) => {
  let prepared: [string[], unknown];
  try {
    prepared = prepare(cmd, args, options);
  } catch (err) {
    // A rejection, not a throw: callers attach .catch() to the returned promise.
    return Promise.reject(err);
  }
  const running = (_exec as unknown as (...a: unknown[]) => { child?: ChildProcess })(
    cmd,
    ...prepared,
  );
  if (cmd === 'git') trackHooks(args, cwdOf(options), running.child);
  return running;
}) as typeof _exec;

export const execFileSync: typeof _execFileSync = ((
  cmd: string,
  args: string[],
  options?: unknown,
) => {
  return (_execFileSync as unknown as (...a: unknown[]) => unknown)(
    cmd,
    ...prepare(cmd, args, options),
  );
}) as typeof _execFileSync;

/** Spawn git with streamed output, such as a push reporting its progress. */
export function spawnGit(args: string[], options: SpawnOptions): ChildProcess {
  const [finalArgs, finalOptions] = prepare('git', args, options);
  const child = spawn('git', finalArgs, finalOptions);
  trackHooks(args, cwdOf(options), child);
  return child;
}

export const MAX_BUFFER = 10 * 1024 * 1024; // 10MB

/** Options that keep git from running the repository's hooks. */
export const NO_HOOKS: readonly string[] = ['-c', `core.hooksPath=${os.devNull}`];

/** Longer than a commit hook should take, but one that hangs must not hold up a repository for good. */
const GIT_TIMEOUT_MS = 20 * 60_000;
const KILL_GRACE_MS = 3_000;
const GONE_POLL_MS = 25;
/** How long a git that runs may hold a lock it has not written to yet. */
const LOCK_HELD_MS = 1_000;
/** How far file times may be behind the clock. */
const FILE_TIME_SLACK_MS = 2_000;
/** How long output may still arrive once git has exited. */
const EXIT_DRAIN_MS = 500;
/** Kept of stderr, which carries what a hook prints and is only read for the end of it. */
const STDERR_TAIL_CHARS = 64 * 1024;

/**
 * Git was stopped before it finished: the user cancelled, it took too long, or
 * something other than the app killed it.
 * Its name stays `Error`, which is what the renderer takes off an IPC error.
 */
export class GitStoppedError extends Error {
  constructor(
    readonly reason: 'cancelled' | 'timed out' | 'killed',
    message = 'Cancelled.',
  ) {
    super(message);
  }
}

function lastOutput(stderr: string): string {
  const last = stripAnsi(stderr).trim().split('\n').pop()?.trim().slice(-200);
  return last ? ` The last output was: ${last}` : '';
}

function timedOutError(timeoutMs: number, stderr: string): GitStoppedError {
  const limit =
    timeoutMs >= 60_000 ? `${Math.round(timeoutMs / 60_000)} min` : `${timeoutMs / 1000} s`;
  return new GitStoppedError(
    'timed out',
    `Git did not finish within ${limit} and was stopped. A hook of this repository, or commit ` +
      `signing, may be waiting for something.${lastOutput(stderr)}`,
  );
}

function killedError(killedBy: NodeJS.Signals, stderr: string): GitStoppedError {
  const why = killedBy === 'SIGKILL' ? ' The system does that when memory runs out.' : '';
  return new GitStoppedError(
    'killed',
    `Git ended unexpectedly (${killedBy}).${why}${lastOutput(stderr)}`,
  );
}

/** What has Windows' taskkill end a process and what it started. */
const taskkillArgs = (pid: number) => ['/pid', String(pid), '/T', '/F'];

/**
 * `stopProcessGroup` on Windows for when the app quits. That ends the processes the app
 * started, so a taskkill nobody waits for could be gone before it has stopped anything.
 */
export function stopProcessTreeSync(pid: number): void {
  const options = { stdio: 'ignore', windowsHide: true, timeout: KILL_GRACE_MS } as const;
  spawnSync('taskkill', taskkillArgs(pid), options);
}

/**
 * Stops a process group, or on Windows a process and what it started, and
 * resolves once none of it runs any more.
 */
export async function stopProcessGroup(pid: number): Promise<void> {
  if (process.platform === 'win32') {
    await new Promise<void>((resolve) => {
      spawn('taskkill', taskkillArgs(pid), { stdio: 'ignore', windowsHide: true })
        .on('error', () => resolve())
        .on('close', () => resolve());
    });
    return;
  }
  /** Whether the group still has a process to take the signal. */
  const signal = (name: NodeJS.Signals | 0): boolean => {
    try {
      return process.kill(-pid, name);
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === 'EPERM';
    }
  };
  signal('SIGTERM');
  const started = Date.now();
  let killed = false;
  while (signal(0)) {
    const waited = Date.now() - started;
    if (waited > 2 * KILL_GRACE_MS) break; // Not even SIGKILL ends it, so waiting would not either.
    if (waited > KILL_GRACE_MS && !killed) killed = signal('SIGKILL');
    await new Promise((resolve) => setTimeout(resolve, GONE_POLL_MS));
  }
}

/** Files git locks in a git dir: the index, its config, and refs that are not in a folder. */
const LOCK = /^(?:index|config|packed-refs|[A-Z_]+)\.lock$/;

/**
 * Locks a stopped git may have left in a checkout and on `refs`, with what tells
 * one from the next. Not those of another checkout: in the common git dir are
 * the main checkout's, where someone may be committing.
 */
async function locksIn(cwd: string, refs: readonly string[]): Promise<Map<string, number>> {
  const { stdout } = await exec('git', ['rev-parse', '--git-dir', '--git-common-dir'], { cwd });
  const [gitDir, commonDir] = stdout.split('\n').map((dir) => path.resolve(cwd, dir));
  const names = (await fs.promises.readdir(gitDir)).filter((name) => LOCK.test(name));
  const files = [
    ...names.map((name) => path.join(gitDir, name)),
    // All checkouts share this one.
    path.join(commonDir, 'packed-refs.lock'),
    ...refs.map((ref) => path.join(commonDir, `${ref}.lock`)),
  ];
  const locks = new Map<string, number>();
  for (const file of files) {
    const stat = await fs.promises.lstat(file).catch(() => null);
    // `git commit -a` keeps the index it is about to commit in there, for as long as its hooks
    // and the editor take. A merge or a switch writes it last.
    const committing = stat && stat.size > 0 && path.basename(file) === 'index.lock';
    if (stat && !committing) locks.set(file, stat.mtimeMs);
  }
  return locks;
}

/**
 * Removes the locks that a git started after `since` left: they would keep every
 * other git from changing anything. It leaves them when it is killed outright, as
 * Windows does, or in a power cut, and now and then when it is asked to end, just
 * as it has made one. One that is in use is gone, or a new one, by the time this
 * looks again.
 */
export async function dropLeftLocks(
  cwd: string,
  since: number,
  refs: readonly string[] = [],
): Promise<void> {
  // A Docker agent could have made a folder on the way to a ref a link to anywhere.
  const named = sandboxedWorktreeOf(cwd) ? [] : refs;
  try {
    const left = [...(await locksIn(cwd, named))].filter(
      ([, made]) => made >= since - FILE_TIME_SLACK_MS,
    );
    if (left.length === 0) return;
    await new Promise((resolve) => setTimeout(resolve, LOCK_HELD_MS));
    const now = await locksIn(cwd, named);
    for (const [file, made] of left)
      if (now.get(file) === made) await fs.promises.rm(file, { force: true });
  } catch (err) {
    logWarn('git', 'could not remove locks left behind', { cwd, err: gitErrorText(err) });
  }
}

/** The refs outside the git dir's top folder that a git in this checkout may have locked. */
async function refsLockedIn(cwd: string): Promise<string[]> {
  const head = ['--symbolic-full-name', 'HEAD', '--git-path', 'rebase-merge/head-name'];
  const { stdout } = await exec('git', ['rev-parse', ...head], { cwd }).catch(() => ({
    stdout: '',
  }));
  const [checkedOut = '', replayed = ''] = stdout.split('\n');
  const file = path.resolve(cwd, replayed);
  const branch = await fs.promises.readFile(file, 'utf8').catch(() => checkedOut);
  return ['refs/stash', ...(branch.startsWith('refs/heads/') ? [branch.trim()] : [])];
}

/** Copies of a file that git makes for a merge driver of the repository, in the checkout's top folder. */
const DRIVER_FILE = /^\.merge_file_\w{6}$/;

/** Removes those that a git started after `since` left, which it does even when it is asked to end. */
export async function dropDriverFiles(cwd: string, since: number): Promise<void> {
  try {
    const { stdout } = await exec('git', ['rev-parse', '--show-toplevel'], { cwd });
    const top = path.resolve(cwd, stdout.trim());
    for (const name of (await fs.promises.readdir(top)).filter((name) => DRIVER_FILE.test(name))) {
      const file = path.join(top, name);
      const stat = await fs.promises.lstat(file).catch(() => null);
      if (stat && stat.mtimeMs >= since - FILE_TIME_SLACK_MS)
        await fs.promises.rm(file, { force: true });
    }
  } catch (err) {
    logWarn('git', 'could not remove the files of a merge driver', { cwd, err: gitErrorText(err) });
  }
}

/**
 * Whether a git may be writing files in the checkout `cwd`. It has the index locked for as long as
 * that takes, and writes that last.
 */
function isWritingFiles(cwd: string): boolean {
  try {
    const dotGit = path.join(cwd, '.git');
    const gitDir = fs.statSync(dotGit).isDirectory() ? dotGit : gitFileTarget(dotGit);
    if (gitDir === null) return true;
    return fs.statSync(path.join(gitDir, 'index.lock'), { throwIfNoEntry: false })?.size === 0;
  } catch {
    // It is not the top folder of one, so there is no telling.
    return true;
  }
}

/** What git says about a file that it could not write to the end. */
const WRITTEN_IN_PART = 'unable to write file';

/**
 * The time that a file git was writing when it failed, or was stopped, cannot be older than, unless
 * it was not writing any; `err` is what `runGit` rejected with.
 */
export function writingSince(err: unknown): number | undefined {
  const { endedAt } = (err ?? {}) as { endedAt?: unknown };
  return typeof endedAt === 'number' ? endedAt - FILE_TIME_SLACK_MS : undefined;
}

/** What lets the user stop a git command. */
export interface GitStep {
  /** Stops the command, with any hook it runs. */
  signal?: AbortSignal;
}

interface RunGitOptions extends GitStep {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  maxBuffer?: number;
  /** Written to stdin, which is closed without it. */
  input?: string | Buffer;
  /** Takes what git prints, which is then not collected. */
  onOutput?: (chunk: Buffer) => void;
}

const operationId = new AsyncLocalStorage<string>();

/** Names the operation a git process belongs to; git itself does not know the setting. */
export const operationSetting = (id: string) => `parallel-code.operation=${id}`;

/**
 * Has every `runGit` that `work` leads to show `id` in its command line, by
 * which the app finds it again after a crash; see `stopLeftBehind`.
 */
export function inOperation<T>(id: string, work: () => T): T {
  return operationId.run(id, work);
}

/**
 * Runs git for a step that can wait for something outside it: a hook, a signing
 * prompt, a filter. `exec` would wait forever, and its `timeout` stops only git:
 * the hook goes on, and keeps the promise pending. Here git has a process group
 * of its own, stopped as a whole when `signal` aborts, when the time is up, or
 * when something else killed git, and the promise settles once nothing in it runs.
 * What a hook that finished left in the background is neither waited for nor stopped.
 */
export function runGit(
  args: string[],
  options: RunGitOptions,
): Promise<{ stdout: string; stderr: string }> {
  const { cwd, env, signal, input, onOutput } = options;
  const { timeoutMs = GIT_TIMEOUT_MS, maxBuffer = MAX_BUFFER } = options;
  const operation = operationId.getStore();
  if (signal?.aborted) return Promise.reject(new GitStoppedError('cancelled'));
  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    const child = spawnGit([...(operation ? ['-c', operationSetting(operation)] : []), ...args], {
      cwd,
      env,
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let exited = false;
    let stopping = false;
    let endedAt: number | undefined;
    /** Whether git may have been writing files by then. */
    let wasWriting = false;
    let drain: ReturnType<typeof setTimeout> | undefined;
    const settle = (finish: () => void) => {
      clearTimeout(limit);
      clearTimeout(drain);
      signal?.removeEventListener('abort', onAbort);
      // Not closed: that would end what a hook left in the background at its next output.
      for (const stream of [child.stdout, child.stderr])
        stream?.removeAllListeners('data').resume();
      finish();
    };
    const fail = (error: Error) => reject(Object.assign(error, wasWriting && { endedAt }));
    const stop = (why: () => Error, isKilled = false) => {
      if (exited || stopping || child.pid === undefined) return;
      stopping = true;
      endedAt ??= Date.now();
      // Killed by something else, git may have removed its lock already.
      wasWriting = isKilled || isWritingFiles(cwd);
      void stopProcessGroup(child.pid)
        .then(async () => {
          await dropLeftLocks(cwd, startedAt, await refsLockedIn(cwd));
          await dropDriverFiles(cwd, startedAt);
        })
        .then(() => settle(() => fail(why())));
    };
    const onAbort = () => stop(() => new GitStoppedError('cancelled'));
    const limit = setTimeout(() => stop(() => timedOutError(timeoutMs, stderr)), timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout?.on(
      'data',
      onOutput ??
        utf8Text((text) => {
          stdout += text;
          if (stdout.length > maxBuffer)
            stop(() => new Error(`git ${args[0]} printed more than ${maxBuffer} characters`));
        }),
    );
    child.stderr?.on(
      'data',
      utf8Text((text) => {
        stderr = (stderr + text).slice(-STDERR_TAIL_CHARS);
      }),
    );
    const finished = (code: number | null, killedBy: NodeJS.Signals | null) => {
      if (stopping) return;
      settle(() => {
        if (code === 0) return resolve({ stdout, stderr });
        // As `exec` rejects, for the callers that read these.
        const error = new Error(`Command failed: git ${args.join(' ')}\n${stderr}`);
        wasWriting = stderr.includes(WRITTEN_IN_PART);
        fail(Object.assign(error, { code, signal: killedBy, stdout, stderr }));
      });
    };
    child.on('error', (err) => settle(() => reject(err)));
    child.on('close', finished);
    // `close` also waits for whoever still holds the pipes.
    child.on('exit', (code, killedBy) => {
      endedAt ??= Date.now();
      // What it ran goes on without it, unless it was the app that stopped both.
      if (killedBy) stop(() => killedError(killedBy, stderr), true);
      exited = true;
      // On Linux `exit` can come before what git had printed was read, and a timer fires before
      // the next read when the app was busy: one more turn of the loop reads that first.
      drain = setTimeout(() => setImmediate(finished, code, killedBy), EXIT_DRAIN_MS);
    });
    if (input !== undefined) {
      // git can exit before reading; its exit then reports the failure.
      child.stdin?.on('error', () => undefined);
      child.stdin?.end(input);
    }
  });
}

/** Git's own explanation of a failed command, without Node's "Command failed: …" preamble. */
export function gitErrorText(e: unknown): string {
  const stderr = typeof e === 'object' && e !== null ? (e as { stderr?: unknown }).stderr : null;
  if (typeof stderr === 'string' && stderr.trim()) return stderr.trim();
  return e instanceof Error ? e.message : String(e);
}

/** The same with a full stop, for where more may follow. */
export const gitErrorSentence = (e: unknown): string => gitErrorText(e).replace(/\.?$/, '.');

/**
 * All that a failed command printed, without Node's "Command failed: …". A hook writes to
 * stderr; `git commit` says on stdout that it found nothing to commit.
 */
export function failedOutput(err: unknown): string {
  const { stderr, stdout } = err as { stderr?: unknown; stdout?: unknown };
  return [stderr, stdout]
    .map((out) => String(out ?? '').trim())
    .filter(Boolean)
    .join('\n');
}

/**
 * Environment additions for a git command that may reach a remote: the app
 * has no terminal to answer a prompt in, so the command fails instead of
 * hanging or popping a credential dialog. SSH_ASKPASS_REQUIRE stops ssh
 * popping a passphrase dialog without overriding the user's own ssh command
 * or config.
 */
export const NON_INTERACTIVE_ENV = {
  GIT_TERMINAL_PROMPT: '0',
  GCM_INTERACTIVE: 'never',
  SSH_ASKPASS_REQUIRE: 'never',
};

/**
 * `git diff` options for the plain unified patch the diff parsers read,
 * whatever the user's Git config says: `diff.noprefix` and
 * `diff.mnemonicPrefix` change the `a/` and `b/` path prefixes,
 * `color.ui = always` adds escape codes, `diff.external` (difftastic, for
 * one) replaces the patch altogether, and `diff.submodule` turns a submodule's
 * patch into a summary line or its files' own diffs. `pathPrefix` shows every
 * path under that directory, for a repo nested in a task's worktree.
 * (`diff.suppressBlankEmpty`, which has no option, is left to the parser.)
 */
export function plainPatchArgs(pathPrefix = ''): string[] {
  return [
    '--no-color',
    '--no-ext-diff',
    '--submodule=short',
    `--src-prefix=a/${pathPrefix}`,
    `--dst-prefix=b/${pathPrefix}`,
  ];
}
