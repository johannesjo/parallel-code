/**
 * How the installed Codex takes its settings. Since 0.175.0 it calls `-c key=value`
 * deprecated, and some settings now have another way in. docs/codex-config-flag.md
 * says which, what was tried for the rest, and why those stay on `-c`.
 */
import { execFile } from 'child_process';
import { promisify, stripVTControlCharacters } from 'util';
import { errMessage } from '../log.js';

const HELP_TIMEOUT_MS = 5_000;
/** Codex 0.144 waits 40 s for an HTTP server that never answers, other versions less. */
const MCP_LIST_TIMEOUT_MS = 60_000;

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

/** Off: the MCP servers that plugins bring, and the one behind the apps of a ChatGPT login. */
const NO_PLUGINS_OR_APPS = ['-c', 'features.plugins=false', '-c', 'features.apps=false'];

/** The `codex exec` run that Codex is asked about, as its config files depend on both. */
interface CodexRun {
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Stops asking, for a run that is cancelled before it starts. */
  signal?: AbortSignal;
}

/**
 * The flags that keep all of the user's MCP servers out of a `codex exec` run with this `cwd`
 * and `env`. Codex has no switch for those in its config files, so each is turned off by name.
 * Rejects if Codex can't list them, since the run would then start them.
 */
export async function codexWithoutMcpServers(command: string, run: CodexRun): Promise<string[]> {
  try {
    const servers = await listMcpServers(command, run);
    return [...NO_PLUGINS_OR_APPS, '-c', serversTurnedOff([CHATGPT_APPS, ...servers])];
  } catch (err) {
    throw new Error(
      `Codex was not started, because its MCP servers could not be turned off: ${listFailure(err)}`,
    );
  }
}

/** A server in what `codex mcp list --json` prints, as far as it matters here. */
interface McpServer {
  name: string;
  transport?: { type?: string };
}

/**
 * The server Codex adds for the apps of a ChatGPT login, and doesn't list. An organization can
 * require `features.apps`, which outranks the switch above, but not this.
 */
const CHATGPT_APPS: McpServer = { name: 'codex_apps' };

/**
 * The servers in all config files that count in this folder. Listing starts none of them. Nor
 * does it touch the user's files, as asking `codex app-server` would: up to 0.144, that one can
 * add a line to `config.toml`.
 */
async function listMcpServers(command: string, run: CodexRun): Promise<McpServer[]> {
  const { cwd, env } = run;
  const timeout = AbortSignal.timeout(MCP_LIST_TIMEOUT_MS);
  const signal = run.signal ? AbortSignal.any([run.signal, timeout]) : timeout;
  const list = (config: string[]) => {
    const args = [...NO_PLUGINS_OR_APPS, ...config, 'mcp', 'list', '--json'];
    return promisify(execFile)(command, args, { cwd, env, signal, windowsHide: true });
  };
  // Keeps Codex from asking each HTTP server whether it wants a login. Refused before 0.176.0.
  const noLoginLookup = ['-c', 'mcp_oauth_credentials_store="disabled"'];
  const { stdout } = await list(noLoginLookup).catch((err: unknown) => {
    if (signal.aborted) throw err;
    return list([]);
  });
  const servers: unknown = JSON.parse(stdout);
  if (!Array.isArray(servers) || !servers.every((server) => typeof server?.name === 'string')) {
    throw new Error('Codex did not list them');
  }
  return servers;
}

/** Why listing failed, on one line: a consult that fails shows only the last one. */
function listFailure(err: unknown): string {
  if (!(err instanceof Error)) return errMessage(err);
  if (err.name === 'AbortError') return 'Codex did not answer in time';
  const stderr = 'stderr' in err ? stripVTControlCharacters(String(err.stderr)) : '';
  const said = /(?:^|\n)error: ([^]*)/i.exec(stderr)?.[1];
  if (!said) return err.message.split('\n')[0];
  // Without what follows the first cause: for a broken file, that quotes the line, keys and all.
  return said
    .split(/\n\s+(?:1: |\|)/)[0]
    .replace(/\s+Caused by:\s+(0: )?/, ': ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * One table for all servers: a dotted `-c` key can't name one with a dot in its name, and of
 * several tables Codex keeps the last. An entry has to state a transport of the server's own
 * kind, because some versions (0.66, 0.100) check it without the user's entry.
 */
function serversTurnedOff(servers: McpServer[]): string {
  // A map, since Codex refuses a table with a name twice, and users can have a `codex_apps` too.
  const entries = new Map(
    servers.map(({ name, transport }) => {
      const ofItsKind = transport?.type === 'stdio' ? 'command="off"' : 'url="http://localhost"';
      // A TOML basic string takes the escapes JSON writes.
      return [JSON.stringify(name), `{${ofItsKind},enabled=false}`];
    }),
  );
  return `mcp_servers={${[...entries].map((entry) => entry.join('=')).join(',')}}`;
}
