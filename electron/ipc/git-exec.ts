// Traced child-process runners shared by the backend modules that run git.
// Run git only through these (git-exec.test.ts checks): in a worktree a Docker
// agent could write, they add the options that keep git from running anything
// the agent planted, give git the git dirs the worktree had before the agent
// ran, and refuse when the worktree no longer leads to them (see
// sandboxed-worktrees.ts). gh, which runs git there itself, gets the same git
// dirs and settings through its environment.

import {
  execFile,
  execFileSync as _execFileSync,
  spawn,
  type ChildProcess,
  type SpawnOptions,
} from 'child_process';
import { fileURLToPath } from 'url';
import { promisify } from 'util';
import { debug as logDebug } from '../log.js';
import { trackTaskChild } from '../task-cpu/controller.js';
import { sandboxedGitRun, sandboxedToolEnv } from './sandboxed-worktrees.js';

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
const RUNS_HOOKS = new Set(['commit', 'merge', 'push', 'rebase']);

/**
 * Hooks share the CPU like a task's work; as part of the app they would go ahead
 * of every task. Without shares (macOS), tracking would only slow the app's git down.
 */
function shareCpu(cmd: string, args: string[], child: ChildProcess | undefined): void {
  if (!child || cmd !== 'git' || process.platform !== 'linux') return;
  // A document's commit sets options before the command: `-c user.name=… commit`.
  const command = args.find((arg, i) => !arg.startsWith('-') && args[i - 1] !== '-c');
  if (command && RUNS_HOOKS.has(command)) trackTaskChild(child);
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
  shareCpu(cmd, args, running.child);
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
  shareCpu('git', args, child);
  return child;
}

export const MAX_BUFFER = 10 * 1024 * 1024; // 10MB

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
