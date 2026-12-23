/**
 * How the installed Codex takes its settings. Since 0.175.0 it calls `-c key=value`
 * deprecated, and some settings now have another way in. docs/codex-config-flag.md
 * says which, what was tried for the rest, and why those stay on `-c`.
 */
import { execFile } from 'child_process';
import { promisify, stripVTControlCharacters } from 'util';

const HELP_TIMEOUT_MS = 5_000;

/**
 * What `codex <subcommand> --help` prints, or nothing when it can't be read. Asked for
 * every launch rather than kept: it takes about 50 ms, and Codex may be updated while the
 * app runs. `cwd` is the launch's own, where a version manager may pick another Codex.
 */
async function codexHelp(command: string, subcommand: string, cwd: string): Promise<string> {
  try {
    const { stdout } = await promisify(execFile)(command, [subcommand, '--help'], {
      cwd,
      timeout: HELP_TIMEOUT_MS,
      killSignal: 'SIGKILL',
      windowsHide: true,
    });
    return stripVTControlCharacters(stdout);
  } catch {
    return '';
  }
}

/**
 * Whether `codex exec` has flags for the reasoning level and web search (0.180.0 on).
 * With them, it answers `-c` for the same setting with a warning on stderr.
 */
export async function codexExecHasFlags(command: string, cwd: string): Promise<boolean> {
  const help = await codexHelp(command, 'exec', cwd);
  return /^[ \t]+--effort </m.test(help) && /^[ \t]+--web-search </m.test(help);
}

/**
 * For every `codex exec`: nobody is there to approve anything, so nothing asks. Else newer
 * versions print a notice about that with each run (seen with 0.179.0 and 0.180.0), and a
 * reviewer named in the user's config can let a command out of the sandbox (seen from
 * 0.167.0 on). There is no flag for it.
 */
export const CODEX_NEVER_ASK = ['-c', 'approval_policy="never"'];

/** The reasoning level for `codex exec`; `hasFlags` is `codexExecHasFlags`. */
export function codexExecEffort(effort: string, hasFlags: boolean): string[] {
  // `-c` takes a TOML value.
  return hasFlags ? ['--effort', effort] : ['-c', `model_reasoning_effort="${effort}"`];
}

/**
 * Whether `codex app-server` calls `-c` deprecated (0.175.0 on) or no longer lists it.
 * A help that can't be read says neither, and every version so far takes `-c`.
 */
export async function codexServerDeprecatesConfigFlag(
  command: string,
  cwd: string,
): Promise<boolean> {
  const help = await codexHelp(command, 'app-server', cwd);
  return help !== '' && !/--config <[^>]*>\s+(?!Deprecated)\S/.test(help);
}
