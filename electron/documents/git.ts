/** The `git` invocation every document-workspace module shares. */
import { debug as logDebug } from '../log.js';
import { exec } from '../ipc/git-exec.js';

/** A document's history can be large; `git log -p` on it must not be truncated. */
const MAX_BUFFER = 20 * 1024 * 1024;
/**
 * Generous enough for slow commit hooks and signing, but one hung git (a hook
 * waiting for input, a stalled network drive) must not hold the repository's
 * lock, and with it every save, forever.
 */
const TIMEOUT_MS = 5 * 60_000;

export async function git(cwd: string, args: string[]): Promise<string> {
  logDebug('git', args.join(' '));
  const { stdout } = await exec('git', args, {
    cwd,
    maxBuffer: MAX_BUFFER,
    timeout: TIMEOUT_MS,
  });
  return stdout;
}

/**
 * A pathspec that matches `file` and nothing else. Git reads a plain path
 * after `--` as a pattern: `notes [2024].md` also matches `notes 2.md`, and a
 * name that starts with `:!` selects every file but itself. Not
 * `--literal-pathspecs`: git hands that to the hooks a commit or checkout runs,
 * and it would turn off the patterns in the user's own hooks.
 */
export function literalPathspec(file: string): string {
  return `:(literal)${file}`;
}

/** `git` for commands whose failure is an answer rather than an error. */
export async function gitOk(cwd: string, args: string[]): Promise<boolean> {
  try {
    await git(cwd, args);
    return true;
  } catch {
    return false;
  }
}

/** Who document commits are attributed to when Git knows no one at all. */
const FALLBACK_IDENTITY: ReadonlyArray<readonly [string, string]> = [
  ['user.name', 'Parallel Code'],
  ['user.email', 'parallel-code@localhost'],
];

/** `git var` fails exactly where `git commit` would for want of an identity. */
async function identityResolves(cwd: string, extra: string[]): Promise<boolean> {
  return (
    (await gitOk(cwd, [...extra, 'var', 'GIT_AUTHOR_IDENT'])) &&
    (await gitOk(cwd, [...extra, 'var', 'GIT_COMMITTER_IDENT']))
  );
}

async function configured(cwd: string, key: string): Promise<boolean> {
  try {
    return (await git(cwd, ['config', '--get', key])).trim() !== '';
  } catch {
    return false; // `git config --get` exits 1 for an unset key
  }
}

/**
 * `-c` options that let a commit succeed on a machine with no Git identity.
 * Whatever identity Git can already find (config, `EMAIL`, `GIT_AUTHOR_*`)
 * gets nothing; a key set in config is never replaced; and one key is tried
 * on its own before both, so a half Git can detect (the OS user name, an
 * `EMAIL` address) survives the other half being filled in.
 */
async function fallbackIdentityArgs(cwd: string): Promise<string[]> {
  if (await identityResolves(cwd, [])) return [];
  const options: string[][] = [];
  for (const [key, value] of FALLBACK_IDENTITY) {
    if (!(await configured(cwd, key))) options.push(['-c', `${key}=${value}`]);
  }
  for (const single of options) if (await identityResolves(cwd, single)) return single;
  return options.flat();
}

/** `git commit <args>`, with a stand-in identity only when Git has none. */
export async function gitCommit(cwd: string, args: string[]): Promise<string> {
  return git(cwd, [...(await fallbackIdentityArgs(cwd)), 'commit', ...args]);
}
