import * as pty from 'node-pty';
import { codexResumeId, isCodexUnsavedSessionExit } from '../shared/codex-resume.js';
import {
  AGENT_INPUT_WAITING_MESSAGE,
  followTerminalDraft,
  hasTerminalUserActivity,
  type TerminalDraft,
} from '../shared/terminal-input.js';
import {
  getChatProcessRoots,
  runningAgentChatIds,
  stopAgentChat,
  stopAllAgentChats,
} from '../chat/sessions.js';
import { execFileSync, execFile, spawn as cpSpawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import type { Notify } from './notify.js';
import { RingBuffer } from '../remote/ring-buffer.js';
import { resolveUserShell } from '../user-shell.js';
import {
  detectRepoGitPaths,
  ensureClaudeSandboxFiles,
  ensureSandboxExcludesAt,
  ensureWorktreeContainerExcludeAt,
  refreshWorktreeNodeModules,
} from './git.js';
import { loadEnvFile } from './env-file.js';
import { projectAgentEnv } from './project-env.js';
import { withAddDirMemory, withoutMissingAddDirs } from './add-dir-launch.js';
import {
  createTerminalQueryResponder,
  MIRROR_SCROLLBACK_LINES,
  REMOTE_SCROLLBACK_LINES,
  type TerminalQueryResponder,
} from './terminal-query-responder.js';
import {
  getAgentActivityEvidence,
  observeAgentDialogInput,
  registerAgentLaunch,
  retireAgentLaunch,
  invalidateAgentActivity,
} from '../agent-hooks/observations.js';
import { HOOK_PTY_ENV_KEYS } from '../agent-hooks/hook-script.js';
import { isClaudeCommand, withClaudeHookSettings } from '../agent-hooks/launch-args.js';
import { withProjectChatStyle } from '../chat/project-chat-style.js';
import { hasCodexHookOverride, isCodexCommand } from '../agent-hooks/codex-hooks.js';
import { createProgramStatusReporter } from '../agent-hooks/program-status.js';
import {
  finishSessionRecording,
  recordSessionInput,
  recordSessionOutput,
  startSessionRecording,
} from '../agent-hooks/session-recorder.js';
import { debug as logDebug, warn as logWarn } from '../log.js';
import { utf8Text } from './utf8-text.js';
import { type DockerGitMounts, dockerGitMounts } from './docker-git-mounts.js';
import { markSandboxedCheckout, markSandboxedWorktree } from './sandboxed-worktrees.js';
import { launchAtTaskPriority, taskResources } from '../task-resources/controller.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface PtySession {
  proc: pty.IPty;
  launchId: string;
  command: string;
  channelId: string;
  taskId: string;
  agentId: string;
  isShell: boolean;
  /** This terminal exits with its program or run/setup script. */
  runsCommand: boolean;
  shellCommandSubmitted?: boolean;
  canvasTools?: boolean;
  flushTimer: ReturnType<typeof setTimeout> | null;
  subscribers: Set<(encoded: string) => void>;
  /** Size listeners of rendered subscribers, keyed by their output subscriber. */
  resizeSubscribers: Map<(encoded: string) => void, (cols: number, rows: number) => void>;
  scrollback: RingBuffer;
  queries: TerminalQueryResponder;
  lastInputAt: number;
  /** When someone last pressed Esc or Ctrl+C. */
  lastInterruptKeyAt: number;
  inputDraft: TerminalDraft;
  /** Present while a peer prompt and any competing input are being written. */
  peerInputQueue?: { data: string; at: number }[];
  /** Assigned container name when running in Docker mode, null otherwise. */
  containerName: string | null;
  /** The size the desktop pane asked for; restored when a phone stops overriding it. */
  desktopSize?: { cols: number; rows: number };
  /** A viewing phone's size, which the PTY takes while it is set. */
  remoteSize?: { cols: number; rows: number };
  /** Send batched output now, so subscribers have everything the mirror has parsed. */
  flushOutput?: () => void;
}

const sessions = new Map<string, PtySession>();
const pendingSpawns = new Map<string, symbol>();
// null is an explicit unsaved-session footer, distinct from an unrecognized exit.
const codexExitIds = new Map<string, string | null>();
const handingOff = new Set<string>();
const carriedScrollback = new Map<string, string>();

/**
 * Hold on to what the pane showed, so the next spawn can put it back.
 *
 * A handoff ends the CLI process and the return trip starts a new one, which
 * gets a new PTY and an empty scrollback buffer. The conversation is resumed
 * either way, but without this the user comes back to a blank terminal and the
 * whole exchange looks lost.
 */
function carryScrollback(session: PtySession): void {
  const data = session.scrollback.toBase64();
  if (data) carriedScrollback.set(session.agentId, data);
}

/**
 * Refuse a handoff while a spawn is between its first await and `sessions.set`.
 *
 * There is no session to find in that gap, and reading it as "already exited"
 * would hand the session id to the other view while a CLI is still on its way
 * to that exact id — the two-processes-on-one-conversation case this avoids.
 */
function assertNoSpawnInFlight(agentId: string): void {
  if (pendingSpawns.has(agentId))
    throw new Error('The terminal is still starting. Try switching again in a moment.');
}

/** Ask an idle Codex TUI to exit; undefined means an explicitly unsaved session. */
export async function handoffCodexTerminal(agentId: string): Promise<string | undefined> {
  if (handingOff.has(agentId)) throw new Error('A view switch is already in progress.');
  assertNoSpawnInFlight(agentId);
  const session = sessions.get(agentId);
  if (!session) {
    const id = codexExitIds.get(agentId);
    if (id !== undefined) return id ?? undefined;
    throw new Error(
      'No Codex resume ID was found. Exit Codex normally with /quit, then try Chat again.',
    );
  }
  if (session.isShell || session.containerName || path.basename(session.command) !== 'codex')
    throw new Error('This terminal does not support Codex conversation handoff.');
  handingOff.add(agentId);
  try {
    return await new Promise<string | undefined>((resolve, reject) => {
      const timer = setTimeout(() => {
        exit.dispose();
        reject(
          new Error(
            'Codex has not exited. Finish the response, clear the terminal input, then try again.',
          ),
        );
      }, 5000);
      const exit = session.proc.onExit(({ exitCode, signal }) => {
        clearTimeout(timer);
        exit.dispose();
        const id = codexExitIds.get(agentId);
        if (exitCode === 0 && !signal && id !== undefined) {
          carryScrollback(session);
          resolve(id ?? undefined);
        } else
          reject(new Error('Codex exited without a resume ID. The terminal output is preserved.'));
      });
      // Ctrl+D exits an empty Codex composer without submitting a prompt.
      try {
        session.proc.write('\x04');
      } catch (error) {
        clearTimeout(timer);
        exit.dispose();
        reject(error);
      }
    });
  } finally {
    handingOff.delete(agentId);
  }
}

/** How long Claude's "Press Ctrl-D again to exit" prompt stays armed, as seen
 *  in the CLI: the second press has to land inside it or the first is forgotten. */
const CLAUDE_EXIT_CONFIRM_MS = 300;

/**
 * Ask an idle Claude Code TUI to exit, so the chat view can resume its session.
 *
 * Claude needs Ctrl+D twice — the first press only arms "Press Ctrl-D again to
 * exit" — where Codex goes on one. No resume footer to read: the pane already
 * knows its session id, because it launched the CLI with `--session-id`.
 */
export async function handoffClaudeTerminal(agentId: string): Promise<void> {
  if (handingOff.has(agentId)) throw new Error('A view switch is already in progress.');
  assertNoSpawnInFlight(agentId);
  const session = sessions.get(agentId);
  // Already exited — the transcript is on disk and nothing is holding it open.
  if (!session) return;
  if (session.isShell || session.containerName || !isClaudeCommand(session.command))
    throw new Error('This terminal does not support Claude conversation handoff.');
  handingOff.add(agentId);
  try {
    await new Promise<void>((resolve, reject) => {
      let confirm: ReturnType<typeof setTimeout> | undefined;
      const stopWaiting = () => {
        clearTimeout(timer);
        if (confirm) clearTimeout(confirm);
        exit.dispose();
      };
      const timer = setTimeout(() => {
        stopWaiting();
        reject(
          new Error(
            'Claude has not exited. Finish the response, clear the terminal input, then try again.',
          ),
        );
      }, 5000);
      // Any exit frees the session: an abnormal one still leaves a transcript
      // that `--resume` reads, and refusing here would strand the user in a
      // terminal whose CLI is already gone.
      const exit = session.proc.onExit(() => {
        stopWaiting();
        carryScrollback(session);
        resolve();
      });
      try {
        session.proc.write('\x04');
        confirm = setTimeout(() => {
          try {
            session.proc.write('\x04');
          } catch (error) {
            // Claude quit on the first press; the exit handler above resolves.
            logDebug('pty', `claude handoff confirm write failed ${agentId}`, { error });
          }
        }, CLAUDE_EXIT_CONFIRM_MS);
      } catch (error) {
        stopWaiting();
        reject(error);
      }
    });
  } finally {
    handingOff.delete(agentId);
  }
}

/**
 * Copy terminal bytes into an exact-sized array for IPC. Small Buffers are
 * slices of Node's shared allocation pool; a copy guarantees only this view's
 * bytes cross the process boundary, never the rest of that pool.
 */
function toIpcBytes(buf: Buffer): Uint8Array {
  return new Uint8Array(buf);
}

function sendToChannel(notify: Notify, channelId: string, msg: unknown): void {
  notify(`channel:${channelId}`, msg);
}

// --- PTY event bus for spawn/exit/interrupt notifications ---

type PtyEventType = 'spawn' | 'exit' | 'list-changed' | 'interrupt' | 'prompt-submitted';
type PtyEventListener = (agentId: string, data?: unknown) => void;
const eventListeners = new Map<PtyEventType, Set<PtyEventListener>>();

/** Register a listener for PTY lifecycle events. Returns an unsubscribe function. */
export function onPtyEvent(event: PtyEventType, listener: PtyEventListener): () => void {
  let listeners = eventListeners.get(event);
  if (!listeners) {
    listeners = new Set();
    eventListeners.set(event, listeners);
  }
  listeners.add(listener);
  return () => {
    eventListeners.get(event)?.delete(listener);
  };
}

function emitPtyEvent(event: PtyEventType, agentId: string, data?: unknown): void {
  if (event === 'spawn' || event === 'exit') {
    logDebug('pty', `${event} ${agentId}`, data ? { data } : undefined);
  }
  eventListeners.get(event)?.forEach((fn) => fn(agentId, data));
}

/** Notify listeners that the agent list has changed (e.g. task deleted). */
export function notifyAgentListChanged(): void {
  emitPtyEvent('list-changed', '');
}

const BATCH_MAX = 64 * 1024;
const BATCH_INTERVAL = 8; // ms
const TAIL_CAP = 8 * 1024;
const MAX_LINES = 50;
// Vars an env source must never set: each one turns "supply a credential" into
// "run arbitrary code in every process the agent starts", or redirects the
// agent's traffic. Now that a file on disk is a first-class env source, anyone
// who can write that file would otherwise inherit the agent's privileges.
export const ENV_BLOCK_LIST = new Set([
  // Hook status is attributed by these; a task env file must not be able to
  // impersonate another agent or point the hook script at a foreign endpoint.
  ...HOOK_PTY_ENV_KEYS,
  'PATH',
  'HOME',
  'USER',
  'SHELL',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'LD_AUDIT',
  'DYLD_INSERT_LIBRARIES',
  'DYLD_LIBRARY_PATH',
  'DYLD_FRAMEWORK_PATH',
  'DYLD_FALLBACK_LIBRARY_PATH',
  'NODE_OPTIONS',
  // Node reads this for TLS trust; an attacker CA plus a *_BASE_URL override
  // would silently MITM the agent's API traffic, key included.
  'NODE_EXTRA_CA_CERTS',
  // bash sources BASH_ENV for non-interactive shells — i.e. every `bash -c`
  // an agent runs for its own tool calls. ENV is the POSIX sh equivalent.
  'BASH_ENV',
  'ENV',
  // git runs these as commands, and agents run git constantly. The config
  // overrides are supersets that can set core.sshCommand, core.pager,
  // diff.external or credential.helper directly, so blocking only the named
  // vars would leave the guard trivially routed around. GIT_CONFIG_COUNT is
  // the gate for GIT_CONFIG_KEY_n/VALUE_n — git ignores those without it.
  'GIT_SSH_COMMAND',
  'GIT_EXTERNAL_DIFF',
  'GIT_PAGER',
  'GIT_CONFIG_COUNT',
  'GIT_CONFIG_GLOBAL',
  'GIT_CONFIG_SYSTEM',
  'PERL5OPT',
  'PERL5LIB',
  'RUBYOPT',
  'RUBYLIB',
  'PYTHONSTARTUP',
  'PYTHONPATH',
  // NODE_TLS_REJECT_UNAUTHORIZED=0 plus a proxy achieves the same MITM that
  // blocking NODE_EXTRA_CA_CERTS above is meant to prevent.
  'NODE_TLS_REJECT_UNAUTHORIZED',
  'ELECTRON_RUN_AS_NODE',
  'PARALLEL_CODE_MCP_TOKEN',
  // Docker mode spawns the docker client with this env so `-e KEY` can pick up
  // values without exposing them in argv. These would redirect that client at
  // another daemon, so only the real process environment may set them.
  'DOCKER_HOST',
  'DOCKER_CONTEXT',
  'DOCKER_CONFIG',
  'DOCKER_CERT_PATH',
  'DOCKER_TLS_VERIFY',
  'DOCKER_API_VERSION',
]);

export interface SpawnAgentArgs {
  /** Set by the main process after configuring the session's canvas tools. */
  canvasTools?: boolean;
  taskId: string;
  agentId: string;
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  /** Optional path to a `KEY=VALUE` file whose contents are merged into the
   *  spawn environment. Re-read on every spawn so edits need no app restart. */
  envFile?: string;
  /** Project whose agent env vars apply; the main process holds the values. */
  projectId?: string;
  cols: number;
  rows: number;
  isShell?: boolean;
  dockerMode?: boolean;
  dockerImage?: string;
  shareDockerAgentAuth?: boolean;
  attachExisting?: boolean;
  dockerMountWorktreeParent?: boolean;
  /** Host dirs mounted read-only at the same path. Main-process only: the
   *  SpawnAgent handler derives them and never trusts a renderer value. */
  dockerReadOnlyMounts?: string[];
  /** Main-process only: set by the SpawnAgent handler for a cmd.exe setup
   *  script, never taken from the renderer. */
  windowsVerbatimArgs?: boolean;
  onOutput: { __CHANNEL_ID__: string };
}

/** Flags after which a shell takes an inline script (setup scripts, `sh -c`). */
const INLINE_SCRIPT_FLAGS = new Set(['-c', '/c', '-Command']);
const SCRIPT_SHELL_NAMES = /^(sh|bash|zsh|dash|ksh|mksh|ash|cmd|powershell|pwsh)(\.exe)?$/i;

function isInlineScriptShell(command: string, args: string[]): boolean {
  return (
    SCRIPT_SHELL_NAMES.test(path.basename(command.replace(/\\/g, '/'))) &&
    args.some((arg) => INLINE_SCRIPT_FLAGS.has(arg))
  );
}

function redactedSpawnArgs(command: string, args: string[]): string[] {
  if (isInlineScriptShell(command, args)) {
    const scriptAt = args.findIndex((arg) => INLINE_SCRIPT_FLAGS.has(arg));
    return [...args.slice(0, scriptAt + 1), '<redacted>'];
  }
  if (command === 'docker') {
    return redactDockerArgs(args);
  }
  return args.map((arg) =>
    arg.includes('PARALLEL_CODE_MCP_TOKEN') ? '<redacted MCP config>' : arg,
  );
}

function redactDockerArgs(args: string[]): string[] {
  const redacted: string[] = [];
  let redactNextEnv = false;

  for (const [index, arg] of args.entries()) {
    // After the entrypoint's `--` comes the inner command, whose flags are
    // not docker's: `sh -e -c <script>` must not read `-e` as an env flag.
    if (arg === '--' && !redactNextEnv) {
      const [inner, ...innerArgs] = args.slice(index + 1);
      if (inner !== undefined && isInlineScriptShell(inner, innerArgs)) {
        redacted.push(arg, inner, ...redactedSpawnArgs(inner, innerArgs));
        break;
      }
    }
    if (redactNextEnv) {
      redacted.push(redactEnvAssignment(arg));
      redactNextEnv = false;
      continue;
    }

    if (arg === '-e' || arg === '--env') {
      redacted.push(arg);
      redactNextEnv = true;
      continue;
    }

    if (arg.startsWith('--env=')) {
      redacted.push(`--env=${redactEnvAssignment(arg.slice('--env='.length))}`);
      continue;
    }

    redacted.push(arg.includes('PARALLEL_CODE_MCP_TOKEN') ? '<redacted MCP config>' : arg);
  }

  return redacted;
}

function redactEnvAssignment(value: string): string {
  const eqIdx = value.indexOf('=');
  // Name-only `-e KEY` carries no value to leak, and the name aids debugging.
  if (eqIdx < 0) return value;
  if (eqIdx === 0) return '<redacted>';
  return `${value.slice(0, eqIdx)}=<redacted>`;
}

// A restart brings back every agent at once, mostly with the same command,
// and each `which` blocks the main thread. One uninstalled since then fails
// at spawn instead, with a less helpful error.
const FOUND_COMMAND_TTL_MS = 10_000;
const foundCommands = new Map<string, number>();

/** Verify that a command exists in PATH. Throws a descriptive error if not found. */
export function validateCommand(command: string): void {
  if (!command || !command.trim()) {
    throw new Error('Command must not be empty.');
  }
  // Absolute paths: check directly via filesystem
  if (command.startsWith('/')) {
    try {
      fs.accessSync(command, fs.constants.X_OK);
      return;
    } catch {
      throw new Error(
        `Command '${command}' not found or not executable. Check that it is installed.`,
      );
    }
  }
  if ((foundCommands.get(command) ?? 0) > Date.now()) return;
  // Bare names: resolve via `which` (execFileSync — no shell interpolation)
  try {
    execFileSync('which', [command], { encoding: 'utf8', timeout: 3000 });
    foundCommands.set(command, Date.now() + FOUND_COMMAND_TTL_MS);
  } catch {
    throw new Error(
      `Command '${command}' not found in PATH. Make sure it is installed and available in your terminal.`,
    );
  }
}

function copyProcessEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    // Hook ownership belongs to this PTY launch, never the app's parent process.
    if (v !== undefined && !HOOK_PTY_ENV_KEYS.some((key) => key === k)) env[k] = v;
  }
  return env;
}

export function buildPtySpawnEnv(
  rendererEnv: Record<string, string> = {},
  fileEnv: Record<string, string> = {},
  projectEnv: Record<string, string> = {},
): Record<string, string> {
  const spawnEnv: Record<string, string> = {
    ...copyProcessEnv(),
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
  };

  // All override the inherited login-shell environment: per-task env wins over
  // the project's variables, which win over the agent's file, so one agent file
  // can serve every project. All stay subject to ENV_BLOCK_LIST so the main
  // process remains authoritative over PATH/HOME/SHELL and the MCP token.
  for (const [key, value] of Object.entries({ ...fileEnv, ...projectEnv, ...rendererEnv })) {
    if (!ENV_BLOCK_LIST.has(key)) spawnEnv[key] = value;
  }

  delete spawnEnv.CLAUDECODE;
  delete spawnEnv.CLAUDE_CODE_SESSION;
  delete spawnEnv.CLAUDE_CODE_ENTRYPOINT;

  return spawnEnv;
}

interface PtySpawnSpec {
  spawnCommand: string;
  spawnArgs: string[];
  /** It starts at task priority already. */
  lowered: boolean;
  cwd: string | undefined;
  env: Record<string, string>;
  containerName: string | null;
  /** A folder the container can write, to mark before it starts. */
  sandboxed: DockerGitMounts['sandboxed'];
}

/** The predictable name a Docker agent's container is stopped and cleaned up by. */
function dockerContainerName(agentId: string): string {
  return `parallel-code-${agentId.slice(0, 12)}`;
}

function buildPtySpawnSpec(
  args: SpawnAgentArgs,
  command: string,
  cwd: string,
  spawnEnv: Record<string, string>,
): PtySpawnSpec {
  const containerName = args.dockerMode ? dockerContainerName(args.agentId) : null;

  if (!args.dockerMode) {
    // A setup script can fork before its priority is lowered after spawn.
    const start = isInlineScriptShell(command, args.args)
      ? launchAtTaskPriority(command, args.args)
      : { command, args: args.args, lowered: false };
    return {
      spawnCommand: start.command,
      spawnArgs: start.args,
      lowered: start.lowered,
      cwd,
      env: spawnEnv,
      containerName,
      sandboxed: null,
    };
  }

  const name = containerName as string;
  const image = args.dockerImage || DOCKER_DEFAULT_IMAGE;
  const gitMounts = dockerGitMounts(cwd, args.dockerMountWorktreeParent === true);
  return {
    spawnCommand: 'docker',
    spawnArgs: [
      'run',
      '--rm',
      '-it',
      '--name',
      name,
      '--label',
      'parallel-code=true',
      '--network',
      'host',
      '--memory',
      '8g',
      '--pids-limit',
      '512',
      '--user',
      `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`,
      ...gitMounts.args,
      ...(args.dockerReadOnlyMounts ?? []).flatMap((dir) => ['-v', `${dir}:${dir}:ro`]),
      '-v',
      `${cwd}:${cwd}`,
      '-w',
      cwd,
      ...buildDockerEnvFlags(spawnEnv),
      '-e',
      `HOME=${DOCKER_CONTAINER_HOME}/agent-${args.agentId}`,
      ...buildDockerCredentialMounts(
        args.command,
        args.shareDockerAgentAuth === true,
        cwd,
        `${DOCKER_CONTAINER_HOME}/agent-${args.agentId}`,
      ),
      image,
      'sh',
      '-c',
      'mkdir -p "$HOME" && exec "$@"',
      '--',
      command,
      ...args.args,
    ],
    lowered: false,
    cwd: undefined,
    // The docker client needs the same env the `-e KEY` flags name, so it can
    // read those values from its own environment instead of from argv.
    env: spawnEnv,
    containerName,
    sandboxed: gitMounts.sandboxed,
  };
}

/**
 * Put the pre-handoff output back at the top of a fresh PTY, above a divider so
 * the relaunch is visible rather than looking like one continuous run. Written
 * to the new session's buffer too, so a renderer reload keeps it.
 */
function replayCarriedScrollback(notify: Notify, session: PtySession): void {
  const carried = carriedScrollback.get(session.agentId);
  if (!carried) return;
  carriedScrollback.delete(session.agentId);
  // The ring buffer drops its oldest bytes mid-escape-sequence, so terminate
  // whatever the first line started (ST) and reset the attributes before the
  // divider — otherwise a half-eaten sequence can swallow it and the first of
  // the new CLI's output.
  const divider = Buffer.from('\x1b\\\x1b[0m\r\n\x1b[2m── resumed ──\x1b[0m\r\n', 'utf8');
  const replay = Buffer.concat([Buffer.from(carried, 'base64'), divider]);
  session.scrollback.write(replay);
  session.queries.feedDisplayOnly(replay.toString('utf8'));
  sendToChannel(notify, session.channelId, { type: 'Data', data: toIpcBytes(replay) });
}

function cleanupExistingSession(agentId: string, existing: PtySession | undefined): void {
  if (!existing) return;
  if (existing.flushTimer) clearTimeout(existing.flushTimer);
  existing.subscribers.clear();
  existing.resizeSubscribers.clear();
  retireAgentLaunch(agentId, existing.launchId);
  existing.proc.kill();
  sessions.delete(agentId);
}

function attachPtyOutputHandlers(
  notify: Notify,
  session: PtySession,
  args: SpawnAgentArgs,
  command: string,
  lowered: boolean,
): void {
  let batchChunks: Buffer[] = [];
  let batchSize = 0;
  let tailChunks: Buffer[] = [];
  let tailSize = 0;
  const containerName = session.containerName;

  const send = (msg: unknown) => {
    sendToChannel(notify, session.channelId, msg);
  };

  if (args.dockerMode) {
    const image = args.dockerImage || DOCKER_DEFAULT_IMAGE;
    const innerCmd = [command, ...redactedSpawnArgs(command, args.args)].join(' ');
    const banner =
      `\x1b[2m[docker] container: ${containerName}\r\n` +
      `[docker] image: ${image}\r\n` +
      `[docker] command: ${innerCmd}\r\n` +
      `[docker] waiting for container to start…\x1b[0m\r\n\r\n`;
    console.warn(`[docker] spawning container ${containerName} — image=${image} cmd=${innerCmd}`);
    session.queries.feedDisplayOnly(banner);
    send({ type: 'Data', data: toIpcBytes(Buffer.from(banner, 'utf8')) });
  }

  let lastFlushAt = 0;

  const flush = () => {
    if (batchSize === 0) return;
    lastFlushAt = Date.now();
    const batch = Buffer.concat(batchChunks);
    // The renderer takes raw bytes; only the remote and coordinator
    // subscribers still consume base64, so encode just when one is listening.
    send({ type: 'Data', data: toIpcBytes(batch) });
    session.scrollback.write(batch);
    if (session.subscribers.size > 0) {
      const encoded = batch.toString('base64');
      for (const sub of session.subscribers) {
        sub(encoded);
      }
    }
    batchChunks = [];
    batchSize = 0;
    if (session.flushTimer) {
      clearTimeout(session.flushTimer);
      session.flushTimer = null;
    }
  };

  session.flushOutput = flush;

  session.proc.onData((data: string) => {
    session.queries.feed(data);
    recordSessionOutput(session.launchId, data);
    const chunk = Buffer.from(data, 'utf8');

    tailChunks.push(chunk);
    tailSize += chunk.length;
    // Trim only at twice the cap: compacting on every chunk past the cap would
    // copy the whole tail per chunk. Exit slices it back to TAIL_CAP.
    if (tailSize > 2 * TAIL_CAP) {
      const combined = Buffer.concat(tailChunks);
      const trimmed = combined.subarray(combined.length - TAIL_CAP);
      tailChunks = [trimmed];
      tailSize = trimmed.length;
    }

    batchChunks.push(chunk);
    batchSize += chunk.length;

    // Leading edge: output after a quiet spell (keystroke echo, a prompt) goes
    // out at once. Anything arriving within BATCH_INTERVAL of the last send is
    // coalesced — agent TUIs stream many tiny chunks, and one IPC message per
    // chunk costs far more than the few ms of delay.
    if (
      batchSize >= BATCH_MAX ||
      (!session.flushTimer && Date.now() - lastFlushAt >= BATCH_INTERVAL)
    ) {
      flush();
      return;
    }

    if (!session.flushTimer) {
      session.flushTimer = setTimeout(flush, BATCH_INTERVAL);
    }
  });

  const releaseRoot = containerName
    ? undefined
    : taskResources.track(session.proc.pid, args.taskId, lowered);
  session.proc.onExit(({ exitCode, signal }) => {
    releaseRoot?.();
    session.queries.dispose();
    retireAgentLaunch(args.agentId, session.launchId);
    finishSessionRecording(session.launchId);
    if (sessions.get(args.agentId) !== session) return;

    if (containerName) {
      console.warn(
        `[docker] container ${containerName} exited — code=${exitCode} signal=${signal ?? 'none'}`,
      );
    }

    flush();

    const tailBuf = Buffer.concat(tailChunks).subarray(-TAIL_CAP);
    const tailStr = tailBuf.toString('utf8');
    if (path.basename(command) === 'codex' && exitCode === 0 && !signal) {
      const id = codexResumeId(tailStr);
      if (id) codexExitIds.set(args.agentId, id);
      else if (isCodexUnsavedSessionExit(tailStr)) codexExitIds.set(args.agentId, null);
    }
    const lines = tailStr
      .split('\n')
      .map((l) => l.replace(/\r$/, ''))
      .filter((l) => l.length > 0)
      .slice(-MAX_LINES);

    send({
      type: 'Exit',
      data: {
        exit_code: exitCode,
        // node-pty reports signal 0 for a normal exit on Unix; only a real
        // signal number is one, or the renderer reads a clean exit as killed.
        signal: signal ? String(signal) : null,
        last_output: lines,
      },
    });

    emitPtyEvent('exit', args.agentId, { exitCode, signal });
    sessions.delete(args.agentId);
  });
}

/** What a launch needs to self-report status; null until the hook server is up. */
export interface AgentHookRuntime {
  /** The `--settings` file for a launch in `cwd`: the hooks, plus the usage
   *  status line wrapped around whatever status line the user runs there. */
  claudeSettingsPath(cwd: string, env: Record<string, string>): string;
  /** The flags that register the hooks for a Codex launch; none when this
   *  Codex cannot take them. */
  codexHookArgs(command: string, env: Record<string, string>): Promise<string[]>;
  buildPtyEnv(agentId: string, taskId: string, launchId: string): Record<string, string>;
}

let agentHookRuntime: AgentHookRuntime | null = null;

export function setAgentHookRuntime(runtime: AgentHookRuntime | null): void {
  agentHookRuntime = runtime;
}

type HookLaunchArgs = Pick<
  SpawnAgentArgs,
  'agentId' | 'taskId' | 'args' | 'isShell' | 'dockerMode'
>;

/**
 * Adds hook identity env and `--settings` so a Claude Code agent reports its
 * own status. Shells get nothing (the user runs whatever they like there),
 * Docker gets nothing because the loopback port is not reachable from inside,
 * and other agents get nothing because they could only ever forge with it.
 */
export function applyAgentHookLaunch(
  args: HookLaunchArgs,
  command: string,
  cwd: string,
  spawnEnv: Record<string, string>,
  launchId: string,
): string[] {
  if (!agentHookRuntime || args.isShell || args.dockerMode || !isClaudeCommand(command)) {
    return args.args;
  }
  Object.assign(spawnEnv, agentHookRuntime.buildPtyEnv(args.agentId, args.taskId, launchId));
  return withClaudeHookSettings(
    command,
    args.args,
    agentHookRuntime.claudeSettingsPath(cwd, spawnEnv),
  );
}

/** The hook runtime for a Codex launch that may report its own status, under
 *  the same exclusions as a Claude launch; null for every other launch. */
function codexHookRuntime(args: HookLaunchArgs, command: string): AgentHookRuntime | null {
  if (args.isShell || args.dockerMode || !isCodexCommand(command)) return null;
  return hasCodexHookOverride(args.args) ? null : agentHookRuntime;
}

/** Adds Codex's hook flags and the hook identity env, when this Codex can take them. */
async function applyCodexHookLaunch(
  runtime: AgentHookRuntime,
  args: HookLaunchArgs,
  launch: { command: string; spawnEnv: Record<string, string>; launchId: string },
): Promise<string[]> {
  const hookArgs = await runtime.codexHookArgs(launch.command, launch.spawnEnv);
  if (hookArgs.length === 0) return args.args;
  Object.assign(launch.spawnEnv, runtime.buildPtyEnv(args.agentId, args.taskId, launch.launchId));
  // First, so they stay global options whatever subcommand the launch names.
  return [...hookArgs, ...args.args];
}

/** Runs asynchronous startup work, and fails once the agent was stopped or
 *  restarted in the meantime, so a cancelled launch never reaches its spawn. */
async function whilePending<T>(agentId: string, work: () => Promise<T>): Promise<T> {
  const pending = Symbol();
  pendingSpawns.set(agentId, pending);
  try {
    const result = await work();
    if (pendingSpawns.get(agentId) !== pending) throw new Error('Agent startup cancelled');
    return result;
  } finally {
    if (pendingSpawns.get(agentId) === pending) pendingSpawns.delete(agentId);
  }
}

export async function spawnAgent(
  notify: Notify,
  args: SpawnAgentArgs,
  beforeSpawn?: () => void,
): Promise<void> {
  if (handingOff.has(args.agentId)) throw new Error('Wait for the view switch to finish.');
  const channelId = args.onOutput.__CHANNEL_ID__;
  const command = args.command || resolveUserShell();
  const cwd = args.cwd || process.env.HOME || '/';

  // Renderer reloads should reattach to still-running PTYs before validating
  // the launch command. The process already exists; a missing binary after
  // reload should not strand the live session on the old renderer channel.
  const existing = sessions.get(args.agentId);
  if (existing && args.attachExisting) {
    existing.channelId = channelId;
    existing.taskId = args.taskId;
    existing.isShell = args.isShell ?? existing.isShell;
    existing.proc.resume();
    if (args.cols > 0 && args.rows > 0) resizeDesktopView(existing, args.cols, args.rows);
    if (existing.scrollback.length > 0) {
      sendToChannel(notify, channelId, {
        type: 'Data',
        data: toIpcBytes(existing.scrollback.read()),
      });
    }
    emitPtyEvent('spawn', args.agentId, { reattached: true });
    return;
  }

  // Reject commands with shell metacharacters (node-pty uses execvp, but
  // guard against accidental misuse). Allow bare names (resolved via PATH)
  // and absolute paths.
  if (/[;&|`$(){}\n]/.test(command)) {
    throw new Error(`Command contains disallowed characters: ${command}`);
  }

  // In Docker mode, we validate `docker` exists rather than the inner command
  if (!args.dockerMode) {
    validateCommand(command);
  } else {
    validateCommand('docker');
  }

  // Load before cleanupExistingSession so a bad env file path surfaces as a
  // spawn error instead of killing the running session it was meant to replace.
  const fileEnv = args.envFile?.trim() ? loadEnvFile(args.envFile) : {};

  pendingSpawns.delete(args.agentId);
  cleanupExistingSession(args.agentId, existing);
  codexExitIds.delete(args.agentId);
  // Killing the `docker run -it` client leaves its container running, and an app
  // crash can leave one behind: either keeps the old agent working unseen and
  // holds the name a Docker launch reuses, which `docker run --name` refuses.
  const staleContainer =
    existing?.containerName ?? (args.dockerMode ? dockerContainerName(args.agentId) : null);
  if (staleContainer) {
    await whilePending(args.agentId, () => removeDockerContainer(staleContainer));
  }

  // Docker skips project variables: values such as `~/.claude-work` name host
  // paths the container does not mount.
  const projectEnv = args.dockerMode ? {} : projectAgentEnv(args.projectId);
  // A container's folders are not host paths, so only host launches are checked.
  if (!args.dockerMode) args = { ...args, args: withoutMissingAddDirs(command, args.args) };
  const spawnEnv = withAddDirMemory(
    buildPtySpawnEnv(args.env, fileEnv, projectEnv),
    command,
    args.args,
  );
  const launchId = crypto.randomUUID();

  // Backfill sandbox placeholders for pre-existing worktrees (and anywhere
  // Claude Code may launch). See ensureClaudeSandboxFiles for the why.
  if (!args.dockerMode && fs.existsSync(cwd)) {
    // Resolve the repo root and exclude file once — each helper would
    // otherwise spawn its own sync `git rev-parse` subprocess.
    const gitPaths = detectRepoGitPaths(cwd);
    const repoRoot = gitPaths?.repoRoot ?? null;
    await whilePending(args.agentId, () => ensureClaudeSandboxFiles(cwd, repoRoot));
    if (gitPaths) {
      ensureSandboxExcludesAt(gitPaths.excludePath);
      ensureWorktreeContainerExcludeAt(gitPaths.excludePath);
    }
    // Migrate legacy whole-dir node_modules symlinks and pick up packages
    // installed in the main checkout since worktree creation.
    refreshWorktreeNodeModules(cwd, repoRoot);
  }

  // After the seeding above: the user's status line can live in the worktree's
  // `.claude/` settings, which only exist once they are copied in.
  const codexHooks = codexHookRuntime(args, command);
  // Codex is asked which hooks it accepts; every other launch has nothing to wait for.
  const launchArgs = codexHooks
    ? await whilePending(args.agentId, () =>
        applyCodexHookLaunch(codexHooks, args, { command, spawnEnv, launchId }),
      )
    : applyAgentHookLaunch(args, command, cwd, spawnEnv, launchId);
  // Hooked Codex also reports whether a permission request actually reached the user.
  const hasHooks = launchArgs.length !== args.args.length;
  const codexWithHooks = !!codexHooks && hasHooks;
  const reportsProgramStatus = !args.isShell && (!hasHooks || codexWithHooks);
  // After the hook check, which compares lengths: Project chat's style is no hook.
  const spawnArgs = withProjectChatStyle(command, args.taskId, launchArgs, args.isShell);
  const spawnSpec = buildPtySpawnSpec({ ...args, args: spawnArgs }, command, cwd, spawnEnv);

  const loggedCommand = spawnSpec.containerName ? spawnSpec.spawnCommand : command;
  logDebug('pty', `spawn command ${args.agentId}`, {
    taskId: args.taskId,
    command: loggedCommand,
    args: redactedSpawnArgs(
      loggedCommand,
      spawnSpec.containerName ? spawnSpec.spawnArgs : spawnArgs,
    ),
    cwd,
    dockerMode: args.dockerMode === true,
  });

  // Trusted main-process admission runs after asynchronous setup, immediately before launch.
  beforeSpawn?.();
  // Before the container can write anything, so host git there is guarded from the start.
  const { sandboxed } = spawnSpec;
  if (sandboxed?.checkout) markSandboxedCheckout(sandboxed.path);
  else if (sandboxed) markSandboxedWorktree(sandboxed.path);
  registerAgentLaunch(args.agentId, args.taskId, launchId);
  let proc: pty.IPty;
  try {
    // A cmd.exe setup script needs its command line passed through verbatim;
    // node-pty would re-quote an argument array and break `/s /c "…"`.
    const ptyArgs =
      args.windowsVerbatimArgs && !args.dockerMode && process.platform === 'win32'
        ? spawnSpec.spawnArgs.join(' ')
        : spawnSpec.spawnArgs;
    proc = pty.spawn(spawnSpec.spawnCommand, ptyArgs, {
      name: 'xterm-256color',
      cols: args.cols,
      rows: args.rows,
      cwd: spawnSpec.cwd,
      env: spawnSpec.env,
    });
  } catch (err) {
    retireAgentLaunch(args.agentId, launchId);
    throw err;
  }

  const session: PtySession = {
    proc,
    launchId,
    command,
    channelId,
    taskId: args.taskId,
    agentId: args.agentId,
    isShell: args.isShell ?? false,
    runsCommand: !!args.command,
    canvasTools: args.canvasTools,
    flushTimer: null,
    subscribers: new Set(),
    resizeSubscribers: new Map(),
    scrollback: new RingBuffer(),
    lastInputAt: -Infinity,
    lastInterruptKeyAt: -Infinity,
    inputDraft: { pending: false, partialKill: false },
    queries: createTerminalQueryResponder({
      cols: args.cols,
      rows: args.rows,
      reply: (data) => proc.write(data),
      scrollback: mirrorScrollback,
      programStatus: reportsProgramStatus
        ? createProgramStatusReporter(
            { agentId: args.agentId, taskId: args.taskId, launchId },
            codexWithHooks,
          )
        : undefined,
    }),
    containerName: spawnSpec.containerName,
  };
  sessions.set(args.agentId, session);
  replayCarriedScrollback(notify, session);
  attachPtyOutputHandlers(notify, session, args, command, spawnSpec.lowered);
  // After the exit handler is attached, which is what writes and forgets it.
  if (!session.isShell) startSessionRecording(launchId, command);

  emitPtyEvent('spawn', args.agentId);
}

// A bare Escape or Ctrl+C keystroke (xterm sends each as a single-byte chunk;
// escape sequences like arrow keys arrive longer).
const INTERRUPT_KEYSTROKES = new Set(['\x1b', '\x03']);

export function writeToAgent(
  agentId: string,
  data: string,
  stopOnQuestion = false,
): false | undefined {
  if (handingOff.has(agentId)) throw new Error('Wait for the view switch to finish.');
  const session = sessions.get(agentId);
  if (!session) throw new Error(`Agent not found: ${agentId}`);
  if (stopOnQuestion) {
    // Let the caller retry after the peer finishes instead of queuing an unchecked write.
    if (session.peerInputQueue) return false;
    if (getAgentActivityEvidence(agentId)?.activity === 'waiting')
      throw new Error(AGENT_INPUT_WAITING_MESSAGE);
  }
  const at = Date.now();
  if (hasTerminalUserActivity(data)) session.lastInputAt = at;
  if (session.peerInputQueue) {
    session.peerInputQueue.push({ data, at });
    return;
  }
  writeSessionInput(session, data);
}

/**
 * Turn the mouse wheel over the agent's screen, as the desktop pane does. A
 * full-screen TUI keeps its transcript out of the terminal's history, so this
 * is the only way a phone can scroll it. Does nothing unless the TUI reads the wheel.
 */
export function scrollAgent(agentId: string, lines: number, col: number, row: number): void {
  const session = sessions.get(agentId);
  // Inside a peer prompt's paste, a report would be typed into the composer.
  if (!session || session.peerInputQueue || handingOff.has(agentId)) return;
  const report = session.queries.wheelReport(lines, col, row);
  // Not through writeSessionInput: a scroll is not a draft that holds back peer prompts.
  if (report) session.proc.write(report);
}

function writeSessionInput(session: PtySession, data: string): void {
  const userActivity = hasTerminalUserActivity(data);
  if (userActivity) session.lastInputAt = Date.now();
  session.proc.write(data);
  recordSessionInput(session.launchId, data);
  const inDialog =
    !session.isShell &&
    observeAgentDialogInput(
      session.agentId,
      session.launchId,
      data,
      isCodexCommand(session.command),
      (inspect) => session.queries.readScreenAfterOutput(inspect),
    );
  if (!inDialog) {
    const draft = followTerminalDraft(session.inputDraft, data);
    if (draft.submitted) {
      invalidateAgentActivity(session.agentId, session.launchId);
      if (session.isShell) session.shellCommandSubmitted = true;
      else emitPtyEvent('prompt-submitted', session.agentId);
    }
    session.inputDraft = { pending: draft.pending, partialKill: draft.partialKill };
  }
  // Claude Code fires no Stop hook for a user interrupt, so consumers that
  // trust hook state (the coordinator) need to hear about the keystroke.
  if (!session.isShell && INTERRUPT_KEYSTROKES.has(data)) {
    session.lastInterruptKeyAt = Date.now();
    emitPtyEvent('interrupt', session.agentId);
  }
}

export function getAgentPromptSnapshot(
  agentId: string,
  options?: { parsedSoFar?: boolean },
): { text: string; bracketedPaste: boolean; alternateScreen: boolean } | null {
  return sessions.get(agentId)?.queries.snapshot(options) ?? null;
}

/** Why a peer prompt cannot be pasted into the agent's terminal right now, if anything. */
export function getAgentInputBlocker(
  agentId: string,
): 'busy' | 'unsent-input' | 'recent-input' | null {
  const session = sessions.get(agentId);
  if (!session || handingOff.has(agentId) || session.peerInputQueue) return 'busy';
  if (session.inputDraft.pending) return 'unsent-input';
  if (Date.now() - session.lastInputAt < 5_000) return 'recent-input';
  return null;
}

/** An agent reports a stop through a hook script, which a busy machine runs late. */
const STOP_REPORT_MS = 15_000;

/**
 * Whether the user may have stopped the agent's turn, here or on a phone: with Esc or Ctrl+C,
 * or with any key since the turn began, as "No" to a question ends it too. What was typed
 * before is the prompt, which is often the app's own.
 */
export function userMayHaveStopped(agentId: string, turnStart = -Infinity): boolean {
  const session = sessions.get(agentId);
  if (!session) return true;
  const { lastInputAt, lastInterruptKeyAt } = session;
  const keyAt = lastInputAt > turnStart ? lastInputAt : lastInterruptKeyAt;
  return Date.now() - keyAt < STOP_REPORT_MS;
}

/**
 * Paste and submit one peer prompt without interleaving other terminal input.
 * `onSubmitted` runs immediately after Enter, before queued raw input is replayed.
 */
export async function writeAgentPrompt(
  agentId: string,
  prompt: string,
  assertCurrent: () => void,
  onSubmitted?: () => void,
): Promise<boolean> {
  const session = sessions.get(agentId);
  if (!session || getAgentInputBlocker(agentId)) return false;
  const snapshot = session.queries.snapshot();
  if (!snapshot) return false;
  return writeQueuedPrompt(session, snapshot.bracketedPaste, prompt, assertCurrent, onSubmitted);
}

/** A user-requested document prompt may follow a clear key immediately. The PTY
 *  also sees phone drafts, which the desktop renderer cannot check. */
export async function writeDocumentPrompt(
  taskId: string,
  agentId: string,
  prompt: string,
  automationBusy: () => boolean,
): Promise<boolean | { pasteError: string }> {
  const session = sessions.get(agentId);
  if (!session || session.taskId !== taskId || session.isShell)
    throw new Error('The task terminal is no longer available.');
  const blocker = getAgentInputBlocker(agentId);
  if (blocker === 'unsent-input')
    throw new Error('Send or cancel the unsent input in the agent terminal first.');
  if (blocker === 'busy') return false;
  const snapshot = session.queries.snapshot({ parsedSoFar: true });
  if (!snapshot) return false;
  try {
    return await writeQueuedPrompt(session, snapshot.bracketedPaste, prompt, () => {
      if (automationBusy()) throw new Error('Another prompt is being delivered.');
      if (getAgentActivityEvidence(agentId)?.activity === 'waiting')
        throw new Error(AGENT_INPUT_WAITING_MESSAGE);
    });
  } catch (error) {
    if (session.inputDraft.pending && sessions.get(agentId) === session)
      return { pasteError: error instanceof Error ? error.message : String(error) };
    throw error;
  }
}

async function writeQueuedPrompt(
  session: PtySession,
  bracketedPaste: boolean,
  prompt: string,
  assertCurrent: () => void,
  onSubmitted?: () => void,
): Promise<boolean> {
  const { agentId } = session;
  const queue: { data: string; at: number }[] = [];
  session.peerInputQueue = queue;
  const isCurrentSession = () => sessions.get(agentId) === session && !handingOff.has(agentId);
  const assertSession = () => {
    if (!isCurrentSession()) throw new Error('Agent terminal changed during prompt delivery');
  };
  try {
    try {
      assertCurrent();
      assertSession();
      writeSessionInput(session, '\x1b[I');
      assertCurrent();
      assertSession();
      // Without bracketed paste, newlines submit and tabs invoke completion.
      // Keep the fallback on one line until the authorized Enter below.
      const body = bracketedPaste
        ? `\x1b[200~${prompt}\x1b[201~`
        : prompt.replace(/\r\n?|\n|\t/g, ' ');
      writeSessionInput(session, body);
      const delay = Math.min(500, Math.max(50, prompt.split('\n').length * 15));
      await new Promise((resolve) => setTimeout(resolve, delay));
      assertCurrent();
      assertSession();
      writeSessionInput(session, '\r');
    } catch (err) {
      // Queued Enter or escape sequences could submit a canceled pasted body.
      // No queued input is safe to replay after a failed peer delivery.
      if (queue.length > 0) {
        const detail = err instanceof Error ? err.message : String(err);
        throw Object.assign(
          new Error(`${detail}. Queued terminal input was discarded after failed prompt delivery.`),
          { cause: err },
        );
      }
      throw err;
    }

    try {
      onSubmitted?.();
    } catch {
      logWarn('pty', 'peer prompt submission callback failed after Enter', { agentId });
    }

    // Shift the original arrival timeline after submission, preserving the gap
    // between a competing writer's paste and Enter even if both were queued.
    const firstArrivalAt = queue[0]?.at ?? 0;
    const replayStartedAt = Date.now();
    try {
      while (queue.length > 0 && isCurrentSession()) {
        const input = queue[0];
        const delay = replayStartedAt + input.at - firstArrivalAt - Date.now();
        if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
        if (!isCurrentSession()) break;
        writeSessionInput(session, input.data);
        queue.shift();
      }
    } catch {
      // The peer was submitted successfully: a later raw-input error must not
      // turn its receipt into a failed delivery that could be retried.
      logWarn('pty', 'queued terminal input discarded after submitted peer prompt', {
        agentId,
        queuedWrites: queue.length,
      });
    }
    return true;
  } finally {
    delete session.peerInputQueue;
  }
}

// shortcut: the long history is kept for every PTY while Remote Access is on —
// per-agent growth if desktops with many long-running agents need the memory.
let mirrorScrollback = MIRROR_SCROLLBACK_LINES;

/**
 * Keep the full history in each PTY's mirror while phones can connect, so a
 * phone opening a terminal sees what the desktop shows; desktop-only use keeps
 * the short mirror.
 */
export function setRemoteHistory(enabled: boolean): void {
  mirrorScrollback = enabled ? REMOTE_SCROLLBACK_LINES : MIRROR_SCROLLBACK_LINES;
  for (const session of sessions.values()) session.queries.setScrollback(mirrorScrollback);
}

function applySize(session: PtySession, cols: number, rows: number): void {
  if (session.proc.cols === cols && session.proc.rows === rows) return;
  // Output batched so far was written for the old size; phones must get it first.
  session.flushOutput?.();
  session.proc.resize(cols, rows);
  session.queries.resize(cols, rows);
  for (const onResize of session.resizeSubscribers.values()) onResize(cols, rows);
}

function resizeDesktopView(session: PtySession, cols: number, rows: number): void {
  session.desktopSize = { cols, rows };
  if (!session.remoteSize) applySize(session, cols, rows);
}

/** Resize for the desktop pane. While a phone overrides the size, it is remembered instead. */
export function resizeAgent(agentId: string, cols: number, rows: number): void {
  const session = sessions.get(agentId);
  if (!session) throw new Error(`Agent not found: ${agentId}`);
  resizeDesktopView(session, cols, rows);
}

/**
 * Give the PTY a viewing phone's size, so a full-screen TUI fills the phone, or
 * pass null to hand it back to the desktop pane's last size.
 */
export function setAgentRemoteSize(
  agentId: string,
  size: { cols: number; rows: number } | null,
): void {
  const session = sessions.get(agentId);
  if (!session) throw new Error(`Agent not found: ${agentId}`);
  if (size) {
    session.desktopSize ??= { cols: session.proc.cols, rows: session.proc.rows };
    session.remoteSize = size;
    applySize(session, size.cols, size.rows);
    return;
  }
  if (!session.remoteSize) return;
  session.remoteSize = undefined;
  const desktop = session.desktopSize;
  if (desktop) applySize(session, desktop.cols, desktop.rows);
}

export function pauseAgent(agentId: string): void {
  const session = sessions.get(agentId);
  if (!session) throw new Error(`Agent not found: ${agentId}`);
  session.proc.pause();
}

export function resumeAgent(agentId: string): void {
  const session = sessions.get(agentId);
  if (!session) throw new Error(`Agent not found: ${agentId}`);
  session.proc.resume();
}

export function killAgent(agentId: string): void {
  void endAgent(agentId);
}

/** Resolves once the agent's container has stopped, which outlasts its terminal; at once without one. */
function endAgent(agentId: string): Promise<void> {
  let containerStopped = Promise.resolve();
  pendingSpawns.delete(agentId);
  codexExitIds.delete(agentId);
  carriedScrollback.delete(agentId);
  stopAgentChat(agentId);
  const session = sessions.get(agentId);
  if (session) {
    if (session.flushTimer) {
      clearTimeout(session.flushTimer);
      session.flushTimer = null;
    }
    // Clear subscribers before kill so the onExit flush doesn't
    // notify stale listeners. Let onExit handle sessions.delete
    // and emitPtyEvent to avoid the race condition.
    session.subscribers.clear();
    session.resizeSubscribers.clear();
    // Stop the Docker container first so it doesn't keep running after the
    // local PTY process (docker run) is killed. Not waited for here; the PTY
    // kill below is the authoritative termination signal.
    if (session.containerName) containerStopped = stopDockerContainer(session.containerName);
    session.proc.kill();
  }
  return containerStopped;
}

/** How long `stopAgents` waits for a process that ignores being told to end. */
const STOP_DEADLINE_MS = 5_000;
const STOP_POLL_MS = 25;

function processRuns(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // Anything but "no such process", e.g. one of another user's.
    return (err as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

/**
 * Stops agents and shells and resolves once they have ended, containers
 * included, so that what they left in their worktree is final. One that will
 * not end is left behind after a while.
 */
export async function stopAgents(agentIds: string[]): Promise<void> {
  const terminals = agentIds.flatMap((id) => sessions.get(id) ?? []);
  const chats = getChatProcessRoots().filter((chat) => agentIds.includes(chat.agentId));
  const containers = agentIds.map((agentId) => {
    try {
      return endAgent(agentId);
    } catch (error) {
      logWarn('pty', `could not stop ${agentId}`, { error: String(error) });
      return undefined;
    }
  });
  const running = () =>
    terminals.some((session) => sessions.get(session.agentId) === session) ||
    chats.some((chat) => processRuns(chat.pid));
  const deadline = Date.now() + STOP_DEADLINE_MS;
  while (running() && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, STOP_POLL_MS));
  await Promise.all(containers);
}

/** Compare process groups because a pipeline can outlive its leader and a child
 * shell can have the same executable name as the interactive shell. */
async function sampleShellJobControl(pids: number[]): Promise<Map<number, boolean>> {
  const busy = new Map<number, boolean>();
  if (!pids.length || (process.platform !== 'linux' && process.platform !== 'darwin')) return busy;
  return new Promise((resolve) => {
    execFile(
      '/bin/ps',
      ['-p', pids.join(','), '-o', 'pid=,pgid=,tpgid='],
      { timeout: 2_000 },
      (err, stdout) => {
        // A shell may exit during the sample. A missing row leaves screen evidence in charge.
        if (!err) {
          for (const line of stdout.trim().split('\n')) {
            const [pid, group, foreground] = line.trim().split(/\s+/).map(Number);
            if (group > 0 && foreground > 0) busy.set(pid, group !== foreground);
          }
        }
        resolve(busy);
      },
    );
  });
}

/** Shells occupied by a job, including those with no recent terminal output. */
export async function listBusyShellIds(): Promise<string[]> {
  const shells = [...sessions.values()].filter((session) => session.isShell);
  // Docker exposes the host client here. Its process group cannot tell which
  // program owns the terminal inside the container.
  const localPids = shells.filter((s) => !s.runsCommand && !s.containerName).map((s) => s.proc.pid);
  const jobControl = await sampleShellJobControl(localPids);
  return shells
    .filter((session) => {
      if (sessions.get(session.agentId) !== session) return false;
      if (session.runsCommand) return true;
      return (
        jobControl.get(session.proc.pid) ??
        (session.shellCommandSubmitted && session.queries.hasCommandScreen())
      );
    })
    .map((session) => session.agentId);
}

/** Every agent with a live process: PTY sessions, plus chats that run without one. */
export function listRunningAgentIds(): string[] {
  return [...new Set([...sessions.keys(), ...runningAgentChatIds()])];
}

export function countRunningAgents(): number {
  return listRunningAgentIds().length;
}

export function killAllAgents(): void {
  pendingSpawns.clear();
  codexExitIds.clear();
  carriedScrollback.clear();
  // Only called on shutdown, so detached chat process groups must die now, not on a timer.
  stopAllAgentChats(true);
  for (const [, session] of sessions) {
    if (session.flushTimer) clearTimeout(session.flushTimer);
    session.subscribers.clear();
    session.resizeSubscribers.clear();
    if (session.containerName) {
      // Use synchronous docker kill with a short timeout so containers are
      // terminated before the Electron process exits. Errors are ignored
      // (container may already be gone).
      try {
        execFileSync('docker', ['kill', session.containerName], { timeout: 3000, stdio: 'pipe' });
      } catch {
        // Intentionally ignore: container may not exist or may have already stopped.
      }
    }
    session.proc.kill();
    // The app may quit before onExit runs; write the recording while we can.
    finishSessionRecording(session.launchId);
  }
  // Let onExit handlers clean up sessions individually
}

// --- Subscriber helpers for remote access ---

/** Subscribe to live base64-encoded output from an agent. */
export function subscribeToAgent(agentId: string, cb: (encoded: string) => void): boolean {
  const session = sessions.get(agentId);
  if (!session) return false;
  session.subscribers.add(cb);
  return true;
}

/**
 * Subscribe starting from a rendered snapshot: the screen and the history the
 * main-process mirror keeps (10k lines while Remote Access is on, see setRemoteHistory), as ANSI text, instead of the raw
 * byte replay, which redraw-heavy TUIs fill with repaints of one screen.
 * Output already in the snapshot is not sent again; later output reaches `cb`
 * after `onSnapshot`, and PTY resizes reach `onResize` in order with it, so a
 * phone wraps each chunk at the width it was written for. The snapshot is null
 * when the mirror is gone (the process exited), so the caller can fall back to
 * the raw replay. Returns the subscriber to pass to unsubscribeFromAgent, or
 * null for an unknown agent.
 */
export function subscribeToAgentRendered(
  agentId: string,
  onSnapshot: (snapshot: { data: string; cols: number; rows: number } | null) => void,
  handlers: {
    onOutput: (encoded: string) => void;
    onResize: (cols: number, rows: number) => void;
  },
): ((encoded: string) => void) | null {
  const session = sessions.get(agentId);
  if (!session) return null;
  // The mirror parses output as it arrives but subscribers get it in batches:
  // flush, so what the snapshot will contain has all been sent already.
  session.flushOutput?.();
  // A later resize parses the mirror's queued writes first, so the snapshot
  // below is always rendered at this size; onResize then reports the change.
  const { cols, rows } = session.proc;
  let queued: (() => void)[] | null = [];
  const subscriber = (encoded: string) => {
    if (queued) queued.push(() => handlers.onOutput(encoded));
    else handlers.onOutput(encoded);
  };
  session.subscribers.add(subscriber);
  session.resizeSubscribers.set(subscriber, (cols, rows) => {
    if (queued) queued.push(() => handlers.onResize(cols, rows));
    else handlers.onResize(cols, rows);
  });
  void session.queries.serialize().then((text) => {
    const later = queued ?? [];
    queued = null;
    onSnapshot(text === null ? null : { data: Buffer.from(text).toString('base64'), cols, rows });
    for (const deliver of later) deliver();
  });
  return subscriber;
}

/** Remove a previously registered output subscriber. */
export function unsubscribeFromAgent(agentId: string, cb: (encoded: string) => void): void {
  const session = sessions.get(agentId);
  session?.subscribers.delete(cb);
  session?.resizeSubscribers.delete(cb);
}

/** Get the scrollback buffer for an agent as a base64 string. */
export function getAgentScrollback(agentId: string): string | null {
  return sessions.get(agentId)?.scrollback.toBase64() ?? null;
}

/** Return all active agent IDs. */
export function getActiveAgentIds(): string[] {
  return Array.from(sessions.keys());
}

/**
 * The local root process of every live PTY. In Docker mode this is the
 * `docker run` client; the container's own load is not visible from here.
 */
export function getPtyProcessRoots(): {
  agentId: string;
  taskId: string;
  isShell: boolean;
  pid: number;
}[] {
  return Array.from(sessions.values(), (s) => ({
    agentId: s.agentId,
    taskId: s.taskId,
    isShell: s.isShell,
    pid: s.proc.pid,
  }));
}

/** Return metadata for a specific agent, or null if not found. */
export function getAgentMeta(agentId: string): {
  taskId: string;
  agentId: string;
  command: string;
  isShell: boolean;
  canvasTools?: boolean;
} | null {
  const s = sessions.get(agentId);
  return s
    ? {
        taskId: s.taskId,
        agentId: s.agentId,
        command: s.command,
        isShell: s.isShell,
        canvasTools: s.canvasTools,
      }
    : null;
}

/** The Docker container an agent runs in, while its session lives; null outside Docker. */
export function getAgentContainerName(agentId: string): string | null {
  return sessions.get(agentId)?.containerName ?? null;
}

/** Return the current column width of an agent's PTY. */
export function getAgentCols(agentId: string): number {
  const s = sessions.get(agentId);
  return s ? s.proc.cols : 80;
}

/** Return the current row count so remote clients can parse TUI cursor movement correctly. */
export function getAgentRows(agentId: string): number {
  return sessions.get(agentId)?.proc.rows ?? 24;
}

// --- Docker mode helpers ---

/**
 * Writable HOME inside the Docker container.
 *
 * Docker tasks run as the host user's uid/gid so files created in the mounted
 * project worktree stay owned by the host user. On macOS that is often 501:20,
 * which cannot write to the image-owned /home/agent directory. Using /tmp keeps
 * HOME writable for arbitrary host-mapped users and avoids agents hanging
 * during startup while trying to initialize config under an unwritable home.
 */
export const DOCKER_CONTAINER_HOME = '/tmp';

/**
 * Env vars that are desktop/host-specific and must NOT be forwarded into the
 * container. Everything else is forwarded so agents can use arbitrary vars
 * (custom API keys, feature flags, tool config, etc.) without needing an
 * ever-growing allowlist.
 */

const DOCKER_ENV_BLOCK_LIST = new Set([
  // Host PATH must not override the container's PATH — agent CLIs like
  // `claude` are installed at /usr/local/bin inside the image and won't be
  // found if the host PATH (pointing at host-only dirs) is forwarded.
  'PATH',
  // Host HOME points to a non-writable directory inside the container when we
  // run as the host user's uid/gid. Agents need a writable HOME for config
  // files, so Docker mode sets HOME to DOCKER_CONTAINER_HOME explicitly.
  'HOME',
  // Display / desktop session
  'DISPLAY',
  'WAYLAND_DISPLAY',
  'DBUS_SESSION_BUS_ADDRESS',
  'DBUS_SYSTEM_BUS_ADDRESS',
  'DESKTOP_SESSION',
  'XDG_CURRENT_DESKTOP',
  'XDG_RUNTIME_DIR',
  'XDG_SESSION_CLASS',
  'XDG_SESSION_ID',
  'XDG_SESSION_TYPE',
  'XDG_VTNR',
  'WINDOWID',
  'XAUTHORITY',
  // Electron / Node host internals
  'ELECTRON_RUN_AS_NODE',
  'ELECTRON_NO_ATTACH_CONSOLE',
  'ELECTRON_ENABLE_LOGGING',
  'ELECTRON_ENABLE_STACK_DUMPING',
  // Host-specific paths / linker
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'DYLD_INSERT_LIBRARIES',
  'DYLD_LIBRARY_PATH',
  // Session / PAM
  'LOGNAME',
  'MAIL',
  'XDG_DATA_DIRS',
  'XDG_CONFIG_DIRS',
  // Active Claude Code session markers (prevent nested session confusion)
  'CLAUDECODE',
  'CLAUDE_CODE_SESSION',
  'CLAUDE_CODE_ENTRYPOINT',
  // SSH / GPG / k8s — agent sockets and credentials must not leak into container
  'SSH_AUTH_SOCK',
  'GPG_AGENT_INFO',
  'KUBECONFIG',
  // macOS-specific temp dir (/var/folders/…) does not exist in Linux containers.
  // Shell init scripts and tools that use $TMPDIR will fail to mkdir on Linux.
  'TMPDIR',
  'TEMPDIR',
  'TMP',
  'TEMP',
]);

/** Returns true for env var names that should be blocked from Docker forwarding. */
function isBlockedDockerEnvKey(key: string): boolean {
  if (DOCKER_ENV_BLOCK_LIST.has(key)) return true;
  // Block all remaining XDG_* vars not explicitly listed above
  if (key.startsWith('XDG_')) return true;
  // Block all ELECTRON_* vars not explicitly listed above
  if (key.startsWith('ELECTRON_')) return true;
  // Block all SUDO_* vars (e.g. SUDO_USER, SUDO_UID) — host privilege context
  if (key.startsWith('SUDO_')) return true;
  return false;
}

/** Emits the name-only `-e KEY` form, which tells docker to read the value from
 *  its own environment. The `-e KEY=VALUE` form would put API keys in the
 *  `docker run` argv, which any local user can read via `ps` or /proc/<pid>/cmdline
 *  for as long as the container runs. Callers must therefore spawn the docker
 *  client with the same env these names come from. */
function buildDockerEnvFlags(env: Record<string, string>): string[] {
  const flags: string[] = [];
  for (const [key, value] of Object.entries(env)) {
    if (!isBlockedDockerEnvKey(key) && value !== undefined) {
      flags.push('-e', key);
    }
  }
  return flags;
}

// Config directories each agent CLI uses for auth/settings, relative to HOME.
const AGENT_CONFIG_DIRS: Record<string, string[]> = {
  claude: ['.claude'],
  codex: ['.codex'],
  gemini: ['.gemini'],
  opencode: ['.config/opencode'],
  copilot: ['.config/github-copilot'],
  agy: ['.gemini/antigravity-cli'],
};

// Config files (not directories) each agent CLI uses for auth, relative to HOME.
const AGENT_CONFIG_FILES: Record<string, string[]> = {
  claude: ['.claude.json'],
};

function seedClaudeProjectTrust(hostFile: string, worktreePath: string): void {
  let config: Record<string, unknown> = {};
  if (fs.existsSync(hostFile) && fs.statSync(hostFile).size > 0) {
    try {
      config = JSON.parse(fs.readFileSync(hostFile, 'utf8')) as Record<string, unknown>;
    } catch {
      console.warn(`[docker-auth] Could not parse ${hostFile}, skipping Claude trust seed`);
      return;
    }
  }

  const projects =
    config.projects && typeof config.projects === 'object' && !Array.isArray(config.projects)
      ? (config.projects as Record<string, Record<string, unknown>>)
      : {};
  const existing =
    projects[worktreePath] &&
    typeof projects[worktreePath] === 'object' &&
    !Array.isArray(projects[worktreePath])
      ? projects[worktreePath]
      : {};

  projects[worktreePath] = {
    ...existing,
    hasTrustDialogAccepted: true,
    hasCompletedProjectOnboarding: true,
  };
  config.projects = projects;

  // Atomic write: write to a temp file first, then rename over the original.
  // rename() is atomic on POSIX filesystems, so concurrent spawns won't corrupt
  // each other's data even if both read before either writes.
  const tmpFile = `${hostFile}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpFile, JSON.stringify(config, null, 2), { mode: 0o600 });
  fs.renameSync(tmpFile, hostFile);
}

function buildDockerCredentialMounts(
  agentCommand: string,
  shareAgentAuth: boolean,
  worktreePath: string,
  containerHome: string,
): string[] {
  const mounts: string[] = [];
  const home = process.env.HOME;
  if (!home) return mounts;

  /** Mount a host path read-only into the container home. Skips if absent. */
  const mountIfExists = (hostPath: string, containerPath: string): void => {
    try {
      fs.accessSync(hostPath, fs.constants.R_OK);
      mounts.push('-v', `${hostPath}:${containerPath}:ro`);
    } catch {
      // Path absent or unreadable — skip
    }
  };

  // SSH keys for git push/pull
  mountIfExists(`${home}/.ssh`, `${containerHome}/.ssh`);

  // Git identity / config
  mountIfExists(`${home}/.gitconfig`, `${containerHome}/.gitconfig`);

  // GitHub CLI auth tokens (~/.config/gh/)
  mountIfExists(`${home}/.config/gh`, `${containerHome}/.config/gh`);

  // npm auth token
  mountIfExists(`${home}/.npmrc`, `${containerHome}/.npmrc`);

  // General HTTP/git HTTPS credentials (used by git credential helper)
  mountIfExists(`${home}/.netrc`, `${containerHome}/.netrc`);

  // Google Application Credentials file (for Vertex AI / gcloud) — mounted
  // at its original path since the env var points there.
  const googleCredsFile = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (googleCredsFile) {
    mountIfExists(googleCredsFile, googleCredsFile);
  }

  // When "Share agent auth across Linux containers" is enabled, bind-mount a
  // host directory (created here, owned by the current user) into the agent's
  // config location inside the container. Using a host directory avoids the
  // root-ownership problem of Docker named volumes: the directory is created
  // by this process (running as the user), so the containerised agent can
  // write credentials on first login and read them on subsequent runs.
  if (shareAgentAuth) {
    const baseCommand = path.basename(agentCommand);
    for (const relDir of AGENT_CONFIG_DIRS[baseCommand] ?? []) {
      const hostDir = path.join(home, '.parallel-code', 'agent-auth', baseCommand, relDir);
      try {
        fs.mkdirSync(hostDir, { recursive: true, mode: 0o700 });
        mounts.push('-v', `${hostDir}:${containerHome}/${relDir}`);
      } catch {
        console.warn(`[docker-auth] Could not create host auth dir ${hostDir}, skipping mount`);
      }
    }
    for (const relFile of AGENT_CONFIG_FILES[baseCommand] ?? []) {
      const hostFile = path.join(home, '.parallel-code', 'agent-auth', baseCommand, relFile);
      try {
        const hostDir = path.dirname(hostFile);
        fs.mkdirSync(hostDir, { recursive: true, mode: 0o700 });
        if (!fs.existsSync(hostFile) || fs.statSync(hostFile).size === 0) {
          fs.writeFileSync(hostFile, '{}', { mode: 0o600 });
        }
        if (baseCommand === 'claude' && relFile === '.claude.json') {
          seedClaudeProjectTrust(hostFile, worktreePath);
        }
        mounts.push('-v', `${hostFile}:${containerHome}/${relFile}`);
      } catch {
        console.warn(`[docker-auth] Could not create host auth file ${hostFile}, skipping mount`);
      }
    }
  }

  return mounts;
}

/** Stops a Docker container by name, resolving once it has ended or did not in time. */
function stopDockerContainer(name: string): Promise<void> {
  return new Promise((resolve) => {
    execFile('docker', ['stop', name], { timeout: 10_000 }, () => {
      // Errors are ignored: the container may not exist or may have already stopped.
      resolve();
    });
  });
}

/** Stops and removes a container, resolving once its name is free again. */
function removeDockerContainer(name: string): Promise<void> {
  return new Promise((resolve) => {
    execFile('docker', ['rm', '-f', name], { timeout: 10_000 }, () => {
      // Errors are ignored: the container may already be gone.
      resolve();
    });
  });
}

/** Check if Docker is available on the system. */
export async function isDockerAvailable(): Promise<boolean> {
  return new Promise((resolve) => {
    execFile('docker', ['info'], { encoding: 'utf8', timeout: 5000 }, (err) => {
      resolve(!err);
    });
  });
}

/** The default image name for Docker-isolated tasks. */
export const DOCKER_DEFAULT_IMAGE = 'parallel-code-agent:latest';

/** Label key used to stamp the Dockerfile content hash on built images. */
const DOCKERFILE_HASH_LABEL = 'parallel-code-dockerfile-hash';

/**
 * Resolve the path to the bundled Dockerfile.
 * In dev mode it lives at `<repo>/docker/Dockerfile`;
 * in production it's inside the asar resources directory.
 */
function resolveDockerfilePath(): string | null {
  const devDockerDir = path.join(__dirname, '..', '..', 'docker');
  const prodDockerDir = path.join(process.resourcesPath ?? '', 'docker');
  const dockerDir = fs.existsSync(path.join(devDockerDir, 'Dockerfile'))
    ? devDockerDir
    : prodDockerDir;
  const p = path.join(dockerDir, 'Dockerfile');
  return fs.existsSync(p) ? p : null;
}

/** SHA-256 hex digest of an arbitrary Dockerfile, or null if unreadable. */
export function hashDockerfile(dockerfilePath: string): string | null {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(dockerfilePath)).digest('hex');
  } catch {
    return null;
  }
}

/** SHA-256 hex digest of the bundled Dockerfile, or null if not found. */
function getDockerfileHash(): string | null {
  const p = resolveDockerfilePath();
  if (!p) return null;
  return hashDockerfile(p);
}

/**
 * Check if a project has a local Dockerfile at .parallel-code/Dockerfile.
 * Returns the absolute path if found, null otherwise.
 */
export function resolveProjectDockerfile(projectRoot: string): string | null {
  const p = path.join(projectRoot, '.parallel-code', 'Dockerfile');
  try {
    return fs.statSync(p).isFile() ? p : null;
  } catch {
    return null;
  }
}

/**
 * Derive a deterministic image tag for a project Dockerfile.
 * Tag format: parallel-code-project:<first-12-of-sha256>
 */
export function projectImageTag(dockerfilePath: string): string {
  const hash = hashDockerfile(dockerfilePath);
  return `parallel-code-project:${(hash ?? 'unknown').slice(0, 12)}`;
}

/**
 * Check if a Docker image exists locally **and** matches the current Dockerfile.
 * Returns false when the image is missing or was built from a different Dockerfile,
 * so the UI will prompt the user to (re)build.
 *
 * When `opts.dockerfilePath` is provided, hash that file for the staleness check.
 * When the image is not the default and no `dockerfilePath` is given, skip the hash
 * check entirely (just verify the image exists).
 */
export async function dockerImageExists(
  image: string,
  opts?: { dockerfilePath?: string },
): Promise<boolean> {
  const customPath = opts?.dockerfilePath;
  const expectedHash = customPath
    ? hashDockerfile(customPath)
    : image === DOCKER_DEFAULT_IMAGE
      ? getDockerfileHash()
      : null;

  if (customPath && !expectedHash) {
    return false;
  }

  // Docker Desktop's containerd image store breaks `docker image inspect <tag>` —
  // tag-based inspection fails even when the image exists. Work around by fetching
  // the image ID via `docker image ls --filter` first, then inspecting by ID.
  const imageId = await new Promise<string | null>((resolve) => {
    execFile(
      'docker',
      ['image', 'ls', '--filter', `reference=${image}`, '--format', '{{.ID}}'],
      { encoding: 'utf8', timeout: 5000 },
      (err, stdout) => resolve(err ? null : stdout.trim() || null),
    );
  });

  if (!imageId) return false;
  if (!expectedHash) return true;

  return new Promise((resolve) => {
    execFile(
      'docker',
      ['inspect', '--format', `{{index .Config.Labels "${DOCKERFILE_HASH_LABEL}"}}`, imageId],
      { encoding: 'utf8', timeout: 5000 },
      (err, stdout) => resolve(!err && stdout.trim() === expectedHash),
    );
  });
}

/**
 * The image a project's own `.parallel-code/Dockerfile` builds, and whether it is built from
 * that Dockerfile as it is now; null when the project has no Dockerfile. Docker being
 * unavailable reads as not built.
 */
export async function projectDockerImage(
  projectRoot: string,
): Promise<{ image: string; built: boolean } | null> {
  const dockerfilePath = resolveProjectDockerfile(projectRoot);
  if (!dockerfilePath) return null;
  const image = projectImageTag(dockerfilePath);
  return { image, built: await dockerImageExists(image, { dockerfilePath }) };
}

/** Deduplicates concurrent calls to buildDockerImage. Null when no build is in progress. */
let activeBuild: Promise<{ ok: boolean; error?: string }> | null = null;

/**
 * Build a Dockerfile into a Docker image.
 * Streams build output to the renderer via an IPC channel so the user can see progress.
 * Returns a promise that resolves on success, rejects on failure.
 *
 * When no `opts` are given, builds the bundled Dockerfile into the default image
 * (backward compatible). Concurrent calls for the default image share the same
 * in-flight promise; custom builds are never deduplicated.
 */
export function buildDockerImage(
  notify: Notify,
  onOutputChannel: string,
  opts?: { dockerfilePath?: string; buildContext?: string; imageTag?: string },
): Promise<{ ok: boolean; error?: string }> {
  const isDefaultBuild = !opts?.dockerfilePath && !opts?.buildContext && !opts?.imageTag;

  // Only dedup when building the default image
  if (isDefaultBuild && activeBuild !== null) {
    return activeBuild;
  }

  let settled = false;
  const buildPromise = new Promise<{ ok: boolean; error?: string }>((resolve) => {
    const finish = (result: { ok: boolean; error?: string }) => {
      settled = true;
      if (isDefaultBuild) {
        activeBuild = null;
      }
      resolve(result);
    };

    const resolvedDockerfilePath = opts?.dockerfilePath ?? resolveDockerfilePath();
    if (!resolvedDockerfilePath) {
      finish({ ok: false, error: 'Dockerfile not found' });
      return;
    }
    const buildContext = opts?.buildContext ?? path.dirname(resolvedDockerfilePath);
    const hash = hashDockerfile(resolvedDockerfilePath) ?? 'unknown';
    const imageTag = opts?.imageTag ?? DOCKER_DEFAULT_IMAGE;

    const send = (text: string) => notify(onOutputChannel, text);

    const proc = cpSpawn(
      'docker',
      [
        'build',
        '-t',
        imageTag,
        '--label',
        `${DOCKERFILE_HASH_LABEL}=${hash}`,
        '-f',
        resolvedDockerfilePath,
        buildContext,
      ],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );

    proc.stdout?.on('data', utf8Text(send));
    proc.stderr?.on('data', utf8Text(send));

    proc.on('error', (err) => {
      finish({ ok: false, error: err.message });
    });

    proc.on('close', (code) => {
      if (code === 0) {
        finish({ ok: true });
      } else {
        finish({ ok: false, error: `docker build exited with code ${code}` });
      }
    });
  });

  // A build that failed before starting (no Dockerfile) finished above; caching
  // it would return that failure to every later build.
  if (isDefaultBuild && !settled) {
    activeBuild = buildPromise;
  }

  return buildPromise;
}
