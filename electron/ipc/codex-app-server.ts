/**
 * One request to Codex's app server. Over stdio, without a model or a session, it says
 * what Codex knows about itself: the hooks it would run, or its configuration.
 */
import { spawn, type ChildProcessByStdio } from 'child_process';
import readline from 'readline';
import type { Readable, Writable } from 'stream';
import { errorMessageLine, errorReason } from '../shared/cli-error.js';

export interface CodexServerLaunch {
  command: string;
  /** What goes before `app-server`. */
  args: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
}

/** For reading a reply field by field; what is not an object has none. */
export function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function parseJsonLine(line: string): Record<string, unknown> {
  try {
    return asRecord(JSON.parse(line));
  } catch {
    // Not a protocol message, e.g. a log line; the reply is still to come.
    return {};
  }
}

type AppServer = ChildProcessByStdio<Writable, Readable, Readable>;

/** The app server's handshake and then the one request, resolving with its result. */
function exchange(child: AppServer, method: string, params: object): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const send = (message: object): void => {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    };
    const stderr: string[] = [];
    readline.createInterface({ input: child.stderr }).on('line', (line) => stderr.push(line));
    child.on('error', reject);
    child.on('close', () => {
      const reason = errorReason(stderr.join('\n'));
      reject(new Error(`Codex exited before answering${reason && `: ${reason}`}`));
    });
    // A Codex that exits early closes the pipe, and an unheard write error would throw.
    // Its exit, reported above, says more.
    child.stdin.on('error', () => {});
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      const message = parseJsonLine(line);
      if (message.id === 1) {
        send({ method: 'initialized' });
        send({ id: 2, method, params });
      }
      if (message.id !== 2) return;
      if (message.error)
        reject(new Error(errorMessageLine(String(asRecord(message.error).message))));
      else resolve(message.result);
    });
    const clientInfo = { name: 'parallel-code', version: '1' };
    send({ id: 1, method: 'initialize', params: { clientInfo } });
  });
}

/** Starts an app server, asks it one thing and stops it again. Rejects with Codex's own reason. */
export async function requestFromCodex(
  { command, args, cwd, env, timeoutMs }: CodexServerLaunch,
  method: string,
  params: object,
): Promise<unknown> {
  const stdio: ['pipe', 'pipe', 'pipe'] = ['pipe', 'pipe', 'pipe'];
  const child = spawn(command, [...args, 'app-server'], { cwd, env, stdio, windowsHide: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Codex did not answer in time')), timeoutMs);
  });
  try {
    return await Promise.race([exchange(child, method, params), timeout]);
  } finally {
    clearTimeout(timer);
    child.kill();
  }
}
