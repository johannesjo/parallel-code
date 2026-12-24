import { CONSULT_LIMITS } from '../shared/consult.js';
import type { ChildProcess } from 'child_process';
import { spawnTask } from '../task-resources/controller.js';
import { trackOwnedProcess, type ProcessOwner } from './process-owners.js';
import type { BrowserWindow } from 'electron';
import { validateCommand, ENV_BLOCK_LIST } from './pty.js';
import { restrictedClaudeLogin } from './claude-login.js';
import { loadEnvFile } from './env-file.js';
import { utf8Text } from './utf8-text.js';
import { projectAgentEnv } from './project-env.js';
import { neutralFolder, neutralFolderEnv, sandboxedWorktreeOf } from './sandboxed-worktrees.js';
import {
  CODEX_NEVER_ASK,
  codexExecEffort,
  codexExecHasFlags,
  codexWithoutMcpServers,
} from './codex-cli-flags.js';
import { defaultCodexEffort, defaultCodexModel, listCodexModels } from './codex-models.js';
import {
  ASK_CODE_CLAUDE_EFFORT,
  ASK_CODE_MODELS,
  type AskCodeProvider,
} from '../shared/ask-code-models.js';
import {
  askCodePromptLimit,
  askCodeSystemPrompt,
  askCodeTimeoutMs,
  CONSULT_TIMEOUT_MS,
  isStructuredPurpose,
  readsWorktree,
  type AskCodePurpose,
} from './ask-code-purpose.js';
import {
  askAboutCodeMinimax,
  cancelAskAboutCodeMinimax,
  isMinimaxRequestActive,
} from './ask-code-minimax.js';
import {
  AskCodeSession,
  ASK_CODE_MAX_CONCURRENT,
  ASK_CODE_TIMEOUT_MS,
  RequestRegistry,
  assertCanStart,
  assertPromptWithinLimit,
} from './request-registry.js';
import { errMessage } from '../log.js';

interface AskCodeRequest {
  requestId: string;
  channelId: string;
  prompt: string;
  cwd: string;
  provider?: AskCodeProvider;
  /** CLI model alias or slug; the handler validates it before it reaches argv. */
  model?: string;
  purpose?: AskCodePurpose;
  /** Reasoning level; the handler validates it against the provider's levels. */
  effort?: string;
  /** Env file configured for the agent behind the chosen provider, if any. */
  envFile?: string;
  /** Project whose agent env vars apply, as set with `SetProjectAgentEnv`. */
  projectId?: string;
  /** The task the CLI counts toward in the Resources panel; unset outside a task. */
  taskId?: string;
}

const taskOwner = (args: AskCodeRequest): ProcessOwner | undefined =>
  args.taskId ? { kind: 'task', taskId: args.taskId } : undefined;

/** What a request's slot holds on to: its CLI, or a Codex run from before its CLI starts. */
type StoppableRun = Pick<ChildProcess, 'kill'>;

const activeRequests = new RequestRegistry<StoppableRun>({
  maxConcurrent: ASK_CODE_MAX_CONCURRENT,
  timeoutMs: ASK_CODE_TIMEOUT_MS,
});

/** Agent consults get their own slots, so running ones never starve tours and reviews. */
const consultRequests = new RequestRegistry<StoppableRun>({
  maxConcurrent: CONSULT_LIMITS.runningTotal,
  timeoutMs: CONSULT_TIMEOUT_MS,
});

/** One consult run: another agent's question, answered read-only in the caller's worktree. */
export interface ConsultRun {
  requestId: string;
  /** The task whose agent asked; the CLI counts toward it in the Resources panel. */
  taskId: string;
  prompt: string;
  cwd: string;
  provider: 'claude' | 'codex';
  envFile?: string;
  projectId?: string;
  /** Validated by the caller; the CLI's own default when unset. */
  model?: string;
  effort?: string;
}

/**
 * Runs a consult with the same CLI launch as a review, but with the CLI's own default
 * model unless one is given, a consult's deadline, and no saved session (a saved Codex session would be the
 * one the user's next Codex pane resumes). `send` gets the ask-code channel messages.
 */
export function runConsult(run: ConsultRun, send: (msg: unknown) => void): void {
  const args: AskCodeRequest = { ...run, channelId: '', purpose: 'consult' };
  assertPromptWithinLimit(run.prompt, askCodePromptLimit('consult'));
  assertCanStart(consultRequests, run.requestId);
  consultRequests.cancel(run.requestId);
  if (run.provider === 'codex') askAboutCodeCodex(args, send, consultRequests);
  else askAboutCodeClaude(args, send, consultRequests);
}

export function cancelConsult(requestId: string): void {
  consultRequests.cancel(requestId);
}

/** The app is quitting; a consult may run for minutes and must not outlive it. */
export function cancelAllConsults(): void {
  consultRequests.cancelAll();
}

/**
 * The environment an ask-code CLI runs in. It is the same CLI an agent
 * terminal runs, so it needs the same credentials — otherwise configuring an
 * env file fixes the terminals and leaves this silently broken. Project env
 * vars override the file, as they do for agent terminals.
 */
export function askCodeEnv(envFile?: string, projectId?: string): Record<string, string> {
  const filtered: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) filtered[k] = v;
  }
  const fileEnv = envFile?.trim() ? loadEnvFile(envFile) : {};
  for (const [k, v] of Object.entries({ ...fileEnv, ...projectAgentEnv(projectId) })) {
    if (!ENV_BLOCK_LIST.has(k)) filtered[k] = v;
  }
  // Clear env vars that prevent nested agent sessions
  delete filtered.CLAUDECODE;
  delete filtered.CLAUDE_CODE_SESSION;
  delete filtered.CLAUDE_CODE_ENTRYPOINT;
  return filtered;
}

export function askAboutCode(win: BrowserWindow, args: AskCodeRequest): void {
  const { requestId, channelId, prompt, provider } = args;

  // Route to MiniMax backend when configured
  if (provider === 'minimax') {
    // It answers from the prompt alone, so a check of the code would be made up.
    if (args.purpose === 'understand-code' || args.purpose === 'tour-code')
      throw new Error('Reading the code needs Claude Code or Codex as the provider.');
    activeRequests.cancel(requestId);
    askAboutCodeMinimax(win, {
      requestId,
      channelId,
      prompt,
      purpose: args.purpose,
      model: args.model,
    });
    return;
  }

  assertPromptWithinLimit(prompt, askCodePromptLimit(args.purpose));
  assertCanStart(activeRequests, requestId);

  // Cancel any existing request with the same ID
  cancelAskAboutCode(requestId);

  const sendToChannel = (msg: unknown) => {
    if (!win.isDestroyed()) win.webContents.send(`channel:${channelId}`, msg);
  };

  if (provider === 'codex') {
    askAboutCodeCodex(args, sendToChannel, activeRequests);
    return;
  }
  askAboutCodeClaude(args, sendToChannel, activeRequests);
}

/** How much of a CLI's stderr is kept, from its end. */
const STDERR_TAIL_CHARS = 4_000;

/**
 * Ends a run when its CLI does. What the CLI printed to stderr is sent only then, and only if
 * the run failed: notices and warnings go there too, and under an answer they read as an error.
 * `finishOutput` sends the last of the answer and returns the reason given on stdout, if any.
 */
function endWithCli(
  proc: ChildProcess,
  session: AskCodeSession<StoppableRun>,
  send: (msg: unknown) => void,
  finishOutput: () => string = () => '',
): void {
  let stderr = '';
  let promptError = '';
  proc.stderr?.on(
    'data',
    utf8Text((text) => {
      stderr = (stderr + text).slice(-STDERR_TAIL_CHARS);
    }),
  );
  // A CLI that quits early leaves part of the prompt unread. Why it quit comes with its `close`.
  proc.stdin?.on('error', (err: Error) => {
    promptError = `Could not send the prompt: ${err.message}`;
    proc.kill('SIGTERM');
  });
  const end = (exitCode: number | null, reason: string) => {
    session.cleanup();
    if (!session.complete()) return;
    if (exitCode !== 0 && reason) send({ type: 'error', text: reason });
    send({ type: 'done', exitCode });
  };
  proc.on('close', (code) => {
    const reported = finishOutput();
    end(promptError ? 1 : code, reported || stderr.trim() || promptError);
  });
  proc.on('error', (err) => end(1, err.message));
}

function askAboutCodeClaude(
  args: AskCodeRequest,
  send: (msg: unknown) => void,
  registry: RequestRegistry<StoppableRun>,
): void {
  const { requestId, prompt, cwd, envFile } = args;
  const isStructured = isStructuredPurpose(args.purpose);
  // Structured purposes (tours) pipe their prompt over stdin and answer with JSON.
  const consult = args.purpose === 'consult';
  validateCommand('claude');
  const baseEnv = askCodeEnv(envFile, args.projectId);
  const reads = readsWorktree(args.purpose);
  const login = reads ? restrictedClaudeLogin(baseEnv) : { args: [], env: baseEnv };
  // In a folder a Docker agent writes, the settings Claude Code loads there
  // (hooks, MCP servers, an API key helper) are the agent's to choose. A run
  // that reads the worktree loads none (--restricted); one that answers from
  // its prompt alone runs in the app's empty folder instead, with the user's
  // own settings only.
  const away = !reads && sandboxedWorktreeOf(cwd) !== null;

  const proc = trackOwnedProcess(
    spawnTask(
      'claude',
      [
        '-p',
        ...(isStructured ? [] : [prompt]),
        '--output-format',
        'text',
        // A consult runs the model the user's own Claude sessions use, unless Project
        // chat's strategist names one; there is no level to show.
        ...(consult
          ? [
              ...(args.model ? ['--model', args.model] : []),
              ...(args.effort ? ['--effort', args.effort] : []),
            ]
          : [
              '--model',
              args.model ?? ASK_CODE_MODELS.claude,
              // Named even when none is chosen, so the level shown is the one that runs.
              '--effort',
              args.effort || ASK_CODE_CLAUDE_EFFORT,
            ]),
        // Empty string disables all tool usage for quick Q&A responses. A review
        // reads callers and tests outside the diff, and a code check the files a
        // document describes, so they may read but not run or change anything.
        // Repo text steers what they read, so reads stay in the worktree
        // (--restricted) and nothing reaches an MCP server.
        '--tools',
        reads ? 'Read,Grep,Glob' : '',
        ...(reads ? ['--restricted', '--strict-mcp-config', ...login.args] : []),
        ...(away ? ['--setting-sources', 'user', '--strict-mcp-config'] : []),
        '--no-session-persistence',
        // A title replaces Claude Code's prompt: appended to it, the repository
        // context there (status, recent commits) leads Haiku to answer a vague
        // prompt such as "what should we do next?" instead of naming it. A card
        // draft runs in whichever project comes first, so that repo stays out of it too.
        args.purpose === 'task-name' ||
        args.purpose === 'task-block' ||
        args.purpose === 'card-layout' ||
        args.purpose === 'resources'
          ? '--system-prompt'
          : '--append-system-prompt',
        askCodeSystemPrompt(args.purpose),
      ],
      {
        cwd: away ? neutralFolder() : cwd,
        env: away ? { ...login.env, ...neutralFolderEnv() } : login.env,
        stdio: [isStructured ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        taskGroup: args.taskId,
        windowsHide: consult,
      },
    ),
    taskOwner(args),
  );

  const session = AskCodeSession.start(
    registry,
    requestId,
    proc,
    send,
    (request) => request.kill('SIGTERM'),
    askCodeTimeoutMs(args.purpose),
  );

  proc.stdout?.on(
    'data',
    utf8Text((text) => send({ type: 'chunk', text })),
  );

  endWithCli(proc, session, send);

  // Large diffs exceed OS argument-size limits; Claude supports piped input.
  if (isStructured) proc.stdin?.end(prompt);
}

/**
 * `codex exec --json` speaks JSONL: one event per line, and only the agent's
 * own message and its errors matter for a code answer. Lines that are not JSON
 * are progress chatter and are dropped. Kept local on purpose — the documents
 * parser next door reports tool activity this caller has no use for.
 */
class CodexJsonl {
  private partial = '';
  private lastMessage = '';

  /**
   * The last error Codex reported, which is the reason if the run failed. Otherwise Codex got
   * over it, as it does when the connection drops ("Reconnecting... 1/5").
   */
  error = '';

  /**
   * `finalOnly` holds agent messages back and answers with the last one on close: over a
   * long run Codex writes progress notes ("I'll read the tests first") as messages of
   * their own, and only the final one answers the question, as `--output-last-message`.
   */
  constructor(private readonly finalOnly = false) {}

  /** Reads more output and returns the messages to pass on. */
  push(chunk: string): string[] {
    const lines = (this.partial + chunk).split('\n');
    this.partial = lines.pop() ?? '';
    return lines.flatMap((line) => this.event(line));
  }

  /** The last line of output has no trailing newline, so it is parsed on close. */
  flush(): string[] {
    const messages = this.event(this.partial);
    this.partial = '';
    return this.lastMessage ? [this.lastMessage] : messages;
  }

  private event(line: string): string[] {
    if (!line.trim()) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return [];
    }
    if (typeof parsed !== 'object' || parsed === null) return [];
    const event = parsed as Record<string, unknown>;
    if (event.type === 'error') this.error = errorLine(event);
    if (event.type === 'turn.failed') this.error = errorLine(event.error);
    if (event.type !== 'item.completed') return [];
    // An item of type `error` is only a warning, such as a model this Codex doesn't know.
    const item = (event.item ?? {}) as Record<string, unknown>;
    if (item.type !== 'agent_message') return [];
    const text = typeof item.text === 'string' ? item.text : '';
    if (!text) return [];
    if (!this.finalOnly) return [text];
    this.lastMessage = text;
    return [];
  }
}

/** One line, as a consult shows only the last: an API's own error can span several. */
function errorLine(error: unknown): string {
  const { message } = (error ?? {}) as Record<string, unknown>;
  const line = typeof message === 'string' ? message.replace(/\s+/g, ' ').trim() : '';
  return line || 'The Codex CLI reported an error.';
}

/**
 * Codex has no `--append-system-prompt`, so the system prompt is prepended to
 * the prompt itself. Both halves go over stdin (`-`), which keeps a large tour
 * diff clear of the OS argument-size limit.
 *
 * An answer must come from the context the app supplied (a review may also
 * read the worktree), as the Claude CLI's tool flags ensure, so web search and
 * the user's MCP servers are switched off; the sandbox below would not hold
 * those servers' tools. shortcut: Codex has no flag for its own shell tool, so
 * the read-only sandbox is the ceiling here — drop the tool itself once the CLI
 * supports it.
 *
 * That sandbox lets the shell read any file on this computer, and Codex loads
 * instructions and runs git where it starts. So in a folder a Docker agent
 * writes, a run that answers from its prompt alone starts in the app's empty
 * folder, and one that reads the worktree is refused.
 */
function askAboutCodeCodex(
  args: AskCodeRequest,
  send: (msg: unknown) => void,
  registry: RequestRegistry<StoppableRun>,
): void {
  validateCommand('codex');
  const away = sandboxedWorktreeOf(args.cwd) !== null;
  if (away && readsWorktree(args.purpose)) {
    throw new Error(
      "Codex can read any file on this computer, so it does not read a Docker task's files. Choose Claude Code for this.",
    );
  }
  const cwd = away ? neutralFolder() : args.cwd;
  const env = {
    ...askCodeEnv(args.envFile, args.projectId),
    ...(away ? neutralFolderEnv() : {}),
  };
  let proc: ChildProcess | undefined;
  let stopped = false;
  // The slot is held from here on, so a run stopped while Codex is asked for its flags
  // and MCP servers never starts.
  const session = AskCodeSession.start<StoppableRun>(
    registry,
    args.requestId,
    {
      kill: (signal) => {
        stopped = true;
        return proc?.kill(signal) ?? true;
      },
    },
    send,
    (request) => request.kill('SIGTERM'),
    askCodeTimeoutMs(args.purpose),
  );
  Promise.all([codexExecHasFlags('codex', cwd), codexWithoutMcpServers('codex', cwd, env)])
    .then(([hasFlags, noMcpServers]) => {
      const launch = { cwd, env, hasFlags, noMcpServers };
      if (!stopped) proc = startCodexExec(args, launch, session, send);
      else if (session.complete()) send({ type: 'done', exitCode: null });
    })
    .catch((err: unknown) => {
      session.cleanup();
      if (!session.complete()) return;
      send({ type: 'error', text: errMessage(err) });
      send({ type: 'done', exitCode: 1 });
    });
}

/**
 * Web search off, for a Codex without a flag for it. Each version heeds one of these keys
 * and ignores the other: `tools.web_search` in 0.80, and `web_search` from 0.100 on.
 */
const CODEX_NO_WEB_SEARCH_CONFIG = ['-c', 'tools.web_search=false', '-c', 'web_search="disabled"'];

/** Starts the CLI for a run that already holds its slot, and passes its answer on. */
function startCodexExec(
  args: AskCodeRequest,
  launch: {
    cwd: string;
    env: Record<string, string>;
    hasFlags: boolean;
    /** What `codexWithoutMcpServers` returned for this folder and environment. */
    noMcpServers: string[];
  },
  session: AskCodeSession<StoppableRun>,
  send: (msg: unknown) => void,
): ChildProcess {
  const consult = args.purpose === 'consult';
  // Named even when the reader picked none, so the model shown is the one that runs.
  // A consult runs the model the user's own Codex sessions use, unless one is named.
  const listed = consult ? [] : listCodexModels();
  const model = consult ? (args.model ?? '') : args.model || defaultCodexModel(listed);
  const effort = consult ? (args.effort ?? '') : args.effort || defaultCodexEffort(model, listed);
  const proc = trackOwnedProcess(
    spawnTask(
      'codex',
      [
        'exec',
        '--json',
        ...CODEX_NEVER_ASK,
        // Codex panes resume the folder's latest session; a consult's must not become it.
        ...(consult ? ['--ephemeral'] : []),
        '--sandbox',
        'read-only',
        '--skip-git-repo-check',
        ...(launch.hasFlags ? ['--web-search', 'disabled'] : CODEX_NO_WEB_SEARCH_CONFIG),
        ...launch.noMcpServers,
        ...(model ? ['-m', model] : []),
        ...(effort ? codexExecEffort(effort, launch.hasFlags) : []),
        '-',
      ],
      {
        cwd: launch.cwd,
        env: launch.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: consult,
        taskGroup: args.taskId,
      },
    ),
    taskOwner(args),
  );

  const parser = new CodexJsonl(consult);
  const sendMessages = (messages: string[]) => {
    for (const text of messages) send({ type: 'chunk', text });
  };

  proc.stdout?.on(
    'data',
    utf8Text((text) => sendMessages(parser.push(text))),
  );

  endWithCli(proc, session, send, () => {
    sendMessages(parser.flush());
    return parser.error;
  });

  proc.stdin?.end(`${askCodeSystemPrompt(args.purpose)}\n\n${args.prompt}`);
  return proc;
}

export function cancelAskAboutCode(requestId: string): void {
  if (isMinimaxRequestActive(requestId)) {
    cancelAskAboutCodeMinimax(requestId);
  }

  activeRequests.cancel(requestId);
}
