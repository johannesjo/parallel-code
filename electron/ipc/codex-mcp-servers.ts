/**
 * Keeps the user's own MCP servers out of a `codex exec` that only answers a question:
 * their tools run outside its sandbox, so they could change things. Codex has no flag for
 * that, so each server is switched off by its name, for the one run.
 */
import { errMessage } from '../log.js';
import { asRecord, requestFromCodex } from './codex-app-server.js';
import { codexExecHasFlags } from './codex-cli-flags.js';

/** Codex waits up to 20 s for the rules of a company's workspace, and then says so itself. */
const LIST_TIMEOUT_MS = 30_000;
/** What Codex answers when it does not know the request. */
const UNKNOWN_REQUEST = 'unknown variant `config/read`';

interface CodexRun {
  cwd: string;
  env: NodeJS.ProcessEnv;
}

/**
 * The MCP servers configured for a run, by name: the user's, and those of a project they
 * trust. Codex reads them from its files, without starting or contacting one. Undefined
 * from a Codex that does not know the request.
 */
async function configuredServers(
  command: string,
  { cwd, env }: CodexRun,
): Promise<Record<string, unknown> | undefined> {
  // Off as in the run itself, so that this short-lived server does not fetch them.
  const args = ['-c', 'features.plugins=false', '-c', 'features.apps=false'];
  const launch = { command, args, cwd, env, timeoutMs: LIST_TIMEOUT_MS };
  try {
    const reply = await requestFromCodex(launch, 'config/read', { includeLayers: false, cwd });
    const { config } = asRecord(reply);
    if (!config) throw new Error('Codex did not answer with its configuration');
    return asRecord(asRecord(config).mcp_servers);
  } catch (err) {
    if (errMessage(err).includes(UNKNOWN_REQUEST)) return undefined;
    throw err;
  }
}

/**
 * The value for `mcp_servers` that switches these off. Codex merges it into the user's
 * table, or up to 0.66 puts it in its place, so each entry is complete: it also names a
 * transport, of the kind the server has, which is never used.
 */
function switchedOff(servers: Record<string, unknown>): string {
  const entries = Object.entries(servers).map(([name, server]) => {
    const byUrl = typeof asRecord(server).url === 'string';
    const transport = byUrl ? 'url="http://localhost"' : 'command="true"';
    // A TOML basic string takes the escapes JSON writes.
    return `${JSON.stringify(name)}={${transport},enabled=false}`;
  });
  return `mcp_servers={${entries.join(',')}}`;
}

export interface CodexQuestionLaunch {
  /** Whether `codex exec` has flags for its settings (`codexExecHasFlags`). */
  hasFlags: boolean;
  /** The arguments that keep MCP servers out: configured ones, plugins' and ChatGPT's apps. */
  noMcpServers: string[];
}

/**
 * What the app has to know about the installed Codex before that answers a question.
 * Rejects when Codex does not say which servers there are, as it would then start them.
 */
export async function codexForQuestion(
  command: string,
  run: CodexRun,
): Promise<CodexQuestionLaunch> {
  try {
    const [hasFlags, servers] = await Promise.all([
      codexExecHasFlags(command, run.cwd),
      configuredServers(command, run),
    ]);
    // Before 0.64 Codex does not know the request, and an empty table is enough for it.
    if (!servers && hasFlags) throw new Error('this version of Codex does not list them');
    const noMcpServers = hasFlags
      ? ['--disable', 'plugins', '--disable', 'apps']
      : ['-c', 'features.plugins=false', '-c', 'features.apps=false'];
    noMcpServers.push('-c', switchedOff(servers ?? {}));
    return { hasFlags, noMcpServers };
  } catch (err) {
    const reason = errMessage(err).trim().replace(/\s+/g, ' ');
    throw new Error(
      `Codex was not started, because its MCP servers could not be switched off: ${reason}`,
    );
  }
}
