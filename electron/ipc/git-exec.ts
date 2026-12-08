// Traced child-process runners shared by the backend modules that run git.
// Run git only through these (git-exec.test.ts checks): in a worktree a Docker
// agent could write, they add the options that keep git from running anything
// the agent planted, and refuse when git there would read a git dir it made
// (see sandboxed-worktrees.ts).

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
import { sandboxedGitArgs } from './sandboxed-worktrees.js';

const _exec = promisify(execFile);

function cwdOf(options: unknown): string | undefined {
  if (typeof options !== 'object' || options === null || !('cwd' in options)) return undefined;
  const { cwd } = options;
  if (typeof cwd === 'string') return cwd;
  return cwd instanceof URL ? fileURLToPath(cwd) : undefined;
}

/**
 * The arguments to run `cmd` with. A git command is traced (a `debug` entry
 * under category `git`, so verbose logs can reconstruct the command stream)
 * and hardened when it runs in a sandboxed worktree; that may throw.
 */
function argsFor(cmd: string, args: string[], options: unknown): string[] {
  if (cmd !== 'git') return args;
  logDebug('git', args.join(' '));
  return sandboxedGitArgs(args, cwdOf(options));
}

/** Run a command (git or any other `execFile` invocation); see `argsFor`. */
export const exec: typeof _exec = ((cmd: string, args: string[], options?: unknown) => {
  let finalArgs: string[];
  try {
    finalArgs = argsFor(cmd, args, options);
  } catch (err) {
    // A rejection, not a throw: callers attach .catch() to the returned promise.
    return Promise.reject(err);
  }
  return (_exec as unknown as (...a: unknown[]) => unknown)(cmd, finalArgs, options);
}) as typeof _exec;

export const execFileSync: typeof _execFileSync = ((
  cmd: string,
  args: string[],
  options?: unknown,
) => {
  return (_execFileSync as unknown as (...a: unknown[]) => unknown)(
    cmd,
    argsFor(cmd, args, options),
    options,
  );
}) as typeof _execFileSync;

/** Spawn git with streamed output, such as a push reporting its progress. */
export function spawnGit(args: string[], options: SpawnOptions): ChildProcess {
  return spawn('git', argsFor('git', args, options), options);
}

export const MAX_BUFFER = 10 * 1024 * 1024; // 10MB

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
