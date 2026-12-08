// Traced child-process runners shared by the git IPC modules.

import { execFile, execFileSync as _execFileSync } from 'child_process';
import { promisify } from 'util';
import { debug as logDebug } from '../log.js';

const _exec = promisify(execFile);

/**
 * Trace + run a git command (or any execFile invocation).
 * Emits a `debug` entry under category `git` with the args before
 * execution so verbose logs can reconstruct the command stream.
 */
export const exec: typeof _exec = ((cmd: string, args: string[], options?: unknown) => {
  if (cmd === 'git') logDebug('git', args.join(' '));
  return (_exec as unknown as (...a: unknown[]) => unknown)(cmd, args, options);
}) as typeof _exec;

export const execFileSync: typeof _execFileSync = ((
  cmd: string,
  args: string[],
  options?: unknown,
) => {
  if (cmd === 'git') logDebug('git', args.join(' '));
  return (_execFileSync as unknown as (...a: unknown[]) => unknown)(cmd, args, options);
}) as typeof _execFileSync;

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
