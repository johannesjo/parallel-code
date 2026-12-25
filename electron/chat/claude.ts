import { randomUUID } from 'node:crypto';
import type {
  CanUseTool,
  EffortLevel,
  HookCallbackMatcher,
  HookEvent,
  PermissionResult,
  PermissionUpdate,
  Query,
  SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';
import type {
  AgentChatState,
  ChatBackgroundTask,
  ChatCommand,
  ChatItem,
  ChatImage,
  ChatPermissionMode,
  ChatReply,
  SideExchange,
} from '../shared/agent-chat-types.js';
import { stripAnsi } from '../shared/prompt-detect.js';
import { readContextUsage } from '../shared/agent-chat-types.js';
import { parseTodoWriteInput } from '../shared/agent-plan.js';
import {
  callDetails,
  declinedNote,
  declineWithNote,
  describePermissionUpdates,
  describeToolCall,
  leavesOutArguments,
  localCommandOutput,
  shellTurn,
  taskNotifications,
  visibleUserText,
} from './describe.js';
import { runShellCommand, type ShellRun } from './shell-command.js';
import { appliedDiffs, proposedDiffs } from './claude-diffs.js';
import {
  PROJECT_CHAT_CHAT_GUARD_MATCHER,
  PROJECT_CHAT_TURN_BUDGET,
  createProjectChatTurnBudget,
  projectChatToolRefusal,
} from '../agent-hooks/project-chat-guard.js';
import { chatSettingSources, launchPermissionMode, settingsDefaultMode } from './settings-mode.js';
import { isKanbanAgentTaskId } from '../shared/project-page-agents.js';
import { isServerCommand } from '../agent-hooks/server-command.js';
import { lastPrintedPrUrl } from '../shared/printed-pr-url.js';
import { chatStatePatch, type ChatStateMessage } from '../shared/chat-patch.js';
import { markHistoryTurns, markTurnTook } from '../shared/chat-turn-time.js';
import { readClaudeEntries } from '../sessions/scan.js';
import { parseClaudeEntryTimes } from '../sessions/transcripts.js';
import { withCompactedHistory } from './claude-history.js';
import type { AgentChat, ChatStartOptions } from './types.js';
import { sdkExtraArgs, skippedFlagsNote } from './extra-args.js';
import {
  addClaudeUsageFetcher,
  recordClaudeUsageReport,
  requestClaudeUsageReport,
  seedClaudeUsageReport,
} from '../ipc/claude-usage.js';
import { debug as logDebug, errMessage, info as logInfo } from '../log.js';

type ClaudeSDK = Pick<
  typeof import('@anthropic-ai/claude-agent-sdk'),
  'query' | 'getSessionMessages' | 'getSessionInfo'
>;
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const string = (value: unknown): string => (typeof value === 'string' ? value : '');

/**
 * When the CLI exits, the SDK ends its error with the CLI's last stderr output, and rejects
 * every request still in flight with that error. Once a session runs, the output can include
 * private tool arguments; the exit code or signal before it cannot. Returns a new error
 * without a cause, because Electron logs whatever an IPC handler throws.
 */
const withoutStderr = (error: unknown): Error =>
  new Error(errMessage(error).split('. stderr: ', 1)[0]);

/** Background work the lead waits on, as the terminal's hook gate counts it. Other
 *  types, such as cloud sessions, run until stopped or outlive the turn. */
const HELD_TASK_TYPES: ReadonlySet<string> = new Set([
  'local_agent',
  'local_workflow',
  'local_bash',
  'mcp_task',
]);

/** How many listed background tasks keep the task busy: not the watchers Claude
 *  marks ambient, nor servers and monitors, which wait rather than work. */
function heldBackgroundTasks(tasks: readonly unknown[], openEnded: ReadonlySet<string>): number {
  return tasks.filter((value) => {
    const task = record(value);
    return (
      task.ambient !== true &&
      HELD_TASK_TYPES.has(string(task.task_type)) &&
      !openEnded.has(string(task.task_id))
    );
  }).length;
}

const BACKGROUND_KINDS: Readonly<Record<string, ChatBackgroundTask['kind']>> = {
  local_bash: 'shell',
  local_agent: 'agent',
  local_workflow: 'workflow',
};

/** The listed background tasks the user sees: servers and watchers too, but not the
 *  housekeeping Claude marks ambient. */
function shownBackgroundTasks(tasks: readonly unknown[]): ChatBackgroundTask[] | undefined {
  const shown = tasks.flatMap((value) => {
    const task = record(value);
    const id = string(task.task_id);
    if (!id || task.ambient === true) return [];
    const kind = BACKGROUND_KINDS[string(task.task_type)] ?? 'task';
    return [{ id, kind, label: string(task.description) || 'Background task' }];
  });
  return shown.length ? shown : undefined;
}

/** Ids of the calls in a message that wait rather than work: Bash calls that start
 *  servers, and Monitor calls, which Claude lists as plain shell tasks. Even a timed
 *  Monitor only waits; each event it reports starts a turn that shows as working. */
function openEndedCalls(message: Record<string, unknown>): string[] {
  const content = record(message.message).content;
  return (Array.isArray(content) ? content : []).flatMap((value) => {
    const block = record(value);
    if (block.type !== 'tool_use') return [];
    const isServer = block.name === 'Bash' && isServerCommand(string(record(block.input).command));
    return isServer || block.name === 'Monitor' ? [string(block.id)] : [];
  });
}

/** The CLI's slash commands and skills, as listed at startup and after each change. */
function chatCommands(value: unknown): ChatCommand[] {
  return (Array.isArray(value) ? value : []).flatMap((entry) => {
    const command = record(entry);
    const name = string(command.name);
    if (!name) return [];
    return [
      {
        name,
        description: string(command.description),
        argumentHint: string(command.argumentHint),
      },
    ];
  });
}
const contentText = (value: unknown): string =>
  typeof value === 'string'
    ? value
    : Array.isArray(value)
      ? value
          .map((block) => string(record(block).text))
          .filter(Boolean)
          .join('\n')
      : '';

/** How long a view switch waits for the CLI to finish shutting down. */
const RELEASE_TIMEOUT_MS = 5000;

/** The tool that starts a sub-agent; older Claude Code versions name it Task. */
const SUBAGENT_TOOLS = new Set(['Agent', 'Task']);

/**
 * How Project chat writes. The user reads it for decisions, as the coordinator
 * chat in Claude Projects; the app lists its tasks beside it, and the tasks
 * hold the detail. Kept out of the MCP server instructions, which a client may
 * cut at 2048 characters and which every Project chat agent gets.
 */
export const PROJECT_CHAT_STYLE =
  'You are Project chat, the project’s coordinator. The user reads this conversation for decisions, so reply in one to three short sentences: what you started, decided or need from them. When you start a task, say in one line what it will do, such as "Starting on the seam line, checking every march." Leave out tool calls, file lists and steps; the app lists your tasks beside this chat with what each is doing. Answer here only what the board, memory, task output or a file or two answer. Anything more is real work for a task, so start one before you begin it: reading across several files, any code edit, running tests or builds, a review or /cf, debugging, or a long investigation. Check list_created_tasks for overlap first, then call create_task with relation \'independent\' and the full context in its prompt: what the user asked, what you already know, and what done looks like. Pass on what you checked, not guesses about a cause: a wrong lead sends the task the wrong way. Do not run sub-agents; after a few reads or commands in a turn the app refuses more and asks you to hand the work over. Use more words only when the user asks for detail or a decision needs it.';

/** The system prompt: Claude Code's own, with Project chat's style added for Project chat. */
export function chatSystemPrompt(taskId: string | undefined) {
  return {
    type: 'preset' as const,
    preset: 'claude_code' as const,
    ...(taskId && isKanbanAgentTaskId(taskId) ? { append: PROJECT_CHAT_STYLE } : {}),
  };
}

/**
 * Project chat's guard for the chat view: no code edits, no sub-agents, and only a few
 * investigation calls a turn. A PreToolUse hook, unlike canUseTool, also runs for calls
 * the permission mode approves without asking.
 */
function projectChatGuardHooks(
  taskId: string | undefined,
  projectRoot: string,
  budget: ReturnType<typeof createProjectChatTurnBudget>,
): Partial<Record<HookEvent, HookCallbackMatcher[]>> {
  const guard: HookCallbackMatcher['hooks'][number] = async (input) => {
    if (input.hook_event_name !== 'PreToolUse') return {};
    const reason =
      projectChatToolRefusal(taskId, input.tool_name, input.tool_input, projectRoot) ??
      budget.refusal(input.tool_name, input.tool_input);
    if (!reason) return {};
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: reason,
      },
    };
  };
  return { PreToolUse: [{ matcher: PROJECT_CHAT_CHAT_GUARD_MATCHER, hooks: [guard] }] };
}

/** Owns one local Claude Code session. The SDK and binary own authentication and execution. */
export class ClaudeChat implements AgentChat {
  readonly state: AgentChatState = { status: 'starting', items: [], requests: [] };
  private query?: Query;
  private input?: SDKUserMessage;
  private wake?: () => void;
  private pendingSend?: {
    id: string;
    text: string;
    images: ChatImage[];
    at: number;
    resolve: () => void;
    reject: (error: Error) => void;
  };
  private observers = new Set<(state: AgentChatState) => void>();
  /** When new items appear: now, or while history replays, when its entry was written. */
  private now: () => number | undefined = () => Date.now();
  private shell?: ShellRun;
  /** `!` commands whose jobs may still run; they end with the chat, as a terminal's do. */
  private shellJobs = new Set<ShellRun>();
  private permissions = new Map<
    string,
    {
      input: Record<string, unknown>;
      /** The rules that would stop this ask coming back, as the SDK suggested them. */
      suggestions?: PermissionUpdate[];
      finish: (result: PermissionResult, cancelled?: boolean) => void;
    }
  >();
  private streamId = '';
  // Both only have to survive the turn that produced them: a denied tool's result
  // arrives in the same turn, and replays repeat a message within its own turn.
  private seenToolResults = new Set<string>();
  private toolDecisions = new Map<string, 'declined' | 'interrupted'>();
  /** A sub-agent's calls by ID, to the call that started the sub-agent. */
  private subagentCalls = new Map<string, string>();
  /** Streamed text items that their complete block has not reached yet. */
  private streamed = new Set<string>();
  /** The item each complete text block landed on, so a repeat lands there too. */
  private shownText = new Map<string, string>();
  /** Claude's latest list of live background tasks; it replaces the list on every change. */
  private backgroundList: readonly unknown[] = [];
  /** Server and Monitor calls, the lead's or a sub-agent's. */
  private openEndedCallIds = new Set<string>();
  /** Background tasks those calls started, known by the call that started them. */
  private openEndedTasks = new Set<string>();
  /** The items each message produced, by its uuid, for a message that supersedes it. */
  private itemsByUuid = new Map<string, Set<string>>();
  private publishTimer?: ReturnType<typeof setTimeout>;
  private withdrawUsageFetcher?: () => void;
  /** Items changed since the last state sent; a streaming tick sends only these. */
  private changedItems = new Set<string>();
  /** Launch output only: before the first prompt it cannot contain tool arguments. */
  private launchDiagnostics: string[] = [];
  /** Set only by a launch that succeeded: the error of a failed one can reach `read`
   *  after `start` has settled. */
  private launched = false;
  private contextRequest = 0;
  /** The mode passed at launch; Claude's first report of it changes nothing. */
  private launchedMode?: string;
  /** Resolves when the SDK's message stream ends — the only end-of-process
   *  signal available to `release`. */
  private reading?: Promise<void>;
  /** Project chat's investigation calls this turn; each prompt starts a new turn. */
  private turnBudget: ReturnType<typeof createProjectChatTurnBudget>;

  constructor(
    private sdk: ClaudeSDK | undefined,
    private opts: ChatStartOptions,
    private sendState: (state: ChatStateMessage) => void,
  ) {
    this.turnBudget = createProjectChatTurnBudget(opts.taskId, opts.cwd);
  }

  async start(): Promise<void> {
    try {
      await this.connect();
      this.launched = true;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      const launch = this.launchDiagnostics.join('').split('\n');
      const missing = launch.filter((line) => !detail.includes(line.trim()));
      // After an exit, the SDK's message ends with the last 2048 characters of this output,
      // secrets replaced. For a longer output, show just that end: a crash of a bundled CLI
      // prints its source before the reason.
      const shown = !missing.length || detail.includes('. stderr: ');
      throw shown ? error : new Error([detail, ...missing].join('\n'));
    } finally {
      this.launchDiagnostics = [];
    }
  }

  private async connect(): Promise<void> {
    // The SDK history reader uses the host's config directory, not query.env. A task
    // override would write a session this app can never read back, so refuse before
    // the user has a conversation to lose rather than on the next resume.
    if (this.opts.env.CLAUDE_CONFIG_DIR !== process.env.CLAUDE_CONFIG_DIR)
      throw new Error(
        'Claude chat does not support a task-specific CLAUDE_CONFIG_DIR. Set it for Parallel Code itself.',
      );
    const sdk = this.sdk ?? (await import('@anthropic-ai/claude-agent-sdk'));
    if (this.isClosed()) throw new Error('Claude chat stopped while connecting.');
    this.sdk = sdk;
    const sessionId = this.opts.threadId ?? randomUUID();
    this.state.threadId = sessionId;
    // A terminal launched with --session-id writes no transcript until its first
    // turn, yet hands that id to Chat. Resuming it fails, so start it here instead;
    // the id stays shared with the terminal either way.
    const resume =
      !!this.opts.threadId && !!(await sdk.getSessionInfo(sessionId, { dir: this.opts.cwd }));
    if (this.isClosed()) throw new Error('Claude chat stopped while connecting.');
    if (resume) {
      const [replayed, entries] = await Promise.all([
        sdk.getSessionMessages(sessionId, { dir: this.opts.cwd }),
        readClaudeEntries(sessionId, this.opts.cwd),
      ]);
      const history = withCompactedHistory(entries, replayed);
      const times = parseClaudeEntryTimes(entries);
      try {
        // Each publish sends the whole state; one per replayed message made resume O(n²).
        for (const message of history) {
          this.now = () => times.get(message.uuid);
          this.receive(message, false);
        }
      } finally {
        this.now = () => Date.now();
      }
      markHistoryTurns(this.state.items);
      this.settleActivities();
      this.publish();
    }
    if (this.state.status === 'closed') throw new Error('Claude chat stopped while connecting.');
    // The SDK sends --permission-mode on every session it starts, defaulting the
    // option to 'default' when none is given, and that flag outranks the settings
    // file. So a chat cannot leave the choice to the CLI the way a terminal does:
    // resolve the same precedence here, or every session re-asks for the work the
    // user's permissions.defaultMode already handles.
    const settingsMode =
      this.opts.skipPermissions || this.opts.permissionMode
        ? undefined
        : await settingsDefaultMode(this.opts.cwd);
    if (this.isClosed()) throw new Error('Claude chat stopped while connecting.');
    const permissionMode = this.opts.skipPermissions
      ? ('bypassPermissions' as const)
      : (this.opts.permissionMode ?? launchPermissionMode(settingsMode) ?? 'auto');
    this.launchedMode = permissionMode;
    const userFlags = sdkExtraArgs(this.opts.extraArgs ?? []);
    this.state.flagsNote = skippedFlagsNote(userFlags.skipped);
    this.query = sdk.query({
      prompt: this.prompts(),
      options: {
        cwd: this.opts.cwd,
        env: this.opts.env,
        ...(this.opts.extraFolders?.length
          ? { additionalDirectories: this.opts.extraFolders }
          : {}),
        pathToClaudeCodeExecutable: this.opts.command,
        ...(resume ? { resume: sessionId } : { sessionId }),
        systemPrompt: chatSystemPrompt(this.opts.taskId),
        settingSources: chatSettingSources(),
        ...(this.opts.model ? { model: this.opts.model } : {}),
        ...(this.opts.effort ? { effort: this.opts.effort as EffortLevel } : {}),
        includePartialMessages: true,
        extraArgs: {
          // sdkExtraArgs leaves out the flags the chat sets itself, such as --model.
          ...userFlags.extraArgs,
          'replay-user-messages': null,
          ...(this.opts.mcpArgs?.[0] === '--mcp-config'
            ? { 'mcp-config': this.opts.mcpArgs[1] }
            : {}),
        },
        executable: 'node',
        permissionMode,
        ...(this.opts.skipPermissions ? { allowDangerouslySkipPermissions: true } : {}),
        canUseTool: this.canUseTool,
        hooks: projectChatGuardHooks(this.opts.taskId, this.opts.cwd, this.turnBudget),
        // Diagnostics can include private tool arguments once a session is running.
        // Keep the launch output only, and never forward the rest to the UI or log.
        stderr: (line) => {
          if (!this.launched && this.launchDiagnostics.length < 20)
            this.launchDiagnostics.push(line);
        },
      },
    });
    this.reading = this.read();
    const initialized = await this.query.initializationResult();
    this.state.commands = chatCommands(record(initialized).commands);
    if (this.isClosed())
      throw new Error(this.state.error ?? 'Claude disconnected while connecting.');
    await this.loadModels();
    await this.readAppliedModel();
    // A crash rejects that request just before `read` sees it. Let `read` go first, so
    // that a crash this late still counts as a failed launch.
    await new Promise((resolve) => setImmediate(resolve));
    if (this.isClosed())
      throw new Error(this.state.error ?? 'Claude disconnected while connecting.');
    this.noteUnadoptedSettingsMode(settingsMode);
    this.state.status = 'ready';
    this.publish();
    void this.refreshContextUsage();
    // A chat runs no status line, the plan usage meter's usual source, so it
    // reports through its CLI's `/usage` instead: on connect and after turns.
    this.withdrawUsageFetcher = addClaudeUsageFetcher(() => this.fetchPlanUsage());
    seedClaudeUsageReport();
  }

  private async fetchPlanUsage(): Promise<void> {
    if (!this.query || this.isClosed()) return;
    try {
      // Experimental SDK call: a rename on an SDK upgrade fails typecheck here.
      const report = await this.query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({
        skipBehaviors: true,
      });
      recordClaudeUsageReport(report);
    } catch (err) {
      // Optional: the meter keeps its last numbers, as it would with no session running.
      logDebug('claude-chat', 'usage report unavailable', { error: withoutStderr(err).message });
    }
  }

  private async refreshContextUsage(): Promise<void> {
    const request = ++this.contextRequest;
    let usage: AgentChatState['contextUsage'];
    try {
      // Summary uses the last response and local estimates, without token-count API calls.
      const response = await this.query?.getContextUsage({ detail: 'summary' });
      usage = readContextUsage(response?.totalTokens, response?.rawMaxTokens);
    } catch {
      // Older CLIs may not support context summaries; usage is optional UI metadata.
    }
    if (request !== this.contextRequest || this.isClosed()) return;
    this.state.contextUsage = usage;
    this.publish();
  }

  /**
   * A chat will not put itself in bypassPermissions because a settings file asks
   * for it: that belongs to the task's own "skip permissions" switch, which is
   * what passes the CLI its opt-in flag. Say so rather than leave the user
   * wondering why their settings stopped applying.
   */
  private noteUnadoptedSettingsMode(settingsMode: string | undefined): void {
    if (settingsMode !== 'bypassPermissions') return;
    this.state.permissionNote =
      'Your settings use bypassPermissions, which chat does not turn on by itself. This chat uses Auto instead; switch the task to skip permissions to run without prompts.';
  }

  subscribe(publish: (state: ChatStateMessage) => void): void {
    this.sendState = publish;
    this.publish();
  }
  observe(listener: (state: AgentChatState) => void): () => void {
    this.observers.add(listener);
    return () => this.observers.delete(listener);
  }

  async loadModels(): Promise<void> {
    try {
      if (!this.query) throw new Error('Claude is not connected.');
      const models = await this.query.supportedModels();
      const id = (model: (typeof models)[number]) => model.resolvedModel ?? model.value;
      this.state.models = models
        // The "default" row aliases a model the catalog also lists by name; show that name.
        .filter(
          (model) =>
            model.value !== 'default' ||
            !models.some((other) => other !== model && id(other) === id(model)),
        )
        .map((model) => ({
          model: id(model),
          // A picker on the composer names the model; the CLI's advice would crowd it.
          displayName: model.displayName.replace(/\s*\(recommended\)$/i, ''),
          supportedReasoningEfforts: (model.supportedEffortLevels ?? []).map((reasoningEffort) => ({
            reasoningEffort,
            description: '',
          })),
        }))
        .filter(
          (model, index, all) => all.findIndex((other) => other.model === model.model) === index,
        );
      if (!this.state.models.length) throw new Error('Claude returned no selectable models.');
      this.state.modelsError = undefined;
    } catch (error) {
      this.state.modelsError = error instanceof Error ? error.message : String(error);
    }
    this.publish();
  }

  async selectModel(model: string, reasoningEffort?: string): Promise<void> {
    if (this.state.status !== 'ready' || !this.query)
      throw new Error('Wait for Claude to finish before changing models.');
    const choice = this.state.models?.find((option) => option.model === model);
    if (!choice) throw new Error('This model is not available.');
    const effort = reasoningEffort || undefined;
    if (
      effort &&
      !choice.supportedReasoningEfforts.some((option) => option.reasoningEffort === effort)
    )
      throw new Error('This reasoning effort is not supported by the selected model.');
    // One control request applies both overrides; never write the user's settings files.
    ++this.contextRequest;
    this.state.contextUsage = undefined;
    this.state.status = 'starting';
    this.publish();
    try {
      await this.query.applyFlagSettings({
        model,
        effortLevel: (effort ?? null) as Parameters<Query['applyFlagSettings']>[0]['effortLevel'],
      });
      if (!this.isClosed()) {
        this.state.model = model;
        this.state.reasoningEffort = effort;
        await this.readAppliedModel();
      }
    } catch (error) {
      throw withoutStderr(error);
    } finally {
      if (!this.isClosed()) {
        this.state.status = 'ready';
        void this.refreshContextUsage();
      }
      this.publish();
    }
  }

  /**
   * Adopts the model and effort the CLI will actually send. Without an explicit
   * choice it applies its own defaults, which the picker names instead of calling
   * them "Default". `getSettings` is missing from the SDK's types.
   */
  private async readAppliedModel(): Promise<void> {
    const query = this.query as (Query & { getSettings?: () => Promise<unknown> }) | undefined;
    let applied: Record<string, unknown>;
    try {
      applied = record(record(await query?.getSettings?.()).applied);
    } catch {
      return; // Older CLIs: the init message still names the model on the first turn.
    }
    if (this.isClosed()) return;
    this.state.model = string(applied.model) || this.state.model;
    // null means no effort is sent, e.g. for a model without effort levels.
    if ('effort' in applied) this.state.reasoningEffort = string(applied.effort) || undefined;
  }

  private async refreshAppliedModel(): Promise<void> {
    await this.readAppliedModel();
    if (!this.isClosed()) this.publish();
  }

  /**
   * Answers a `/btw` question from the conversation so far without adding to it,
   * even mid-turn: Claude Code answers it in a side request, without tools.
   * `askSideQuestion` is missing from the SDK's types.
   */
  async sideQuestion(question: string, history: SideExchange[]): Promise<string> {
    const query = this.query as
      | (Query & {
          askSideQuestion?: (
            question: string,
            options: { history: SideExchange[] },
          ) => Promise<{ response: string } | null>;
        })
      | undefined;
    if (this.isClosed() || !query) throw new Error('Reconnect Chat before asking.');
    if (!query.askSideQuestion) throw new Error('This Claude Code cannot answer side questions.');
    const answer = await query.askSideQuestion(question, { history }).catch((error: unknown) => {
      // Older CLIs reject a request type they predate with this wording.
      if (/unsupported control request|does not handle control_request/i.test(String(error)))
        throw new Error('Update Claude Code to ask side questions.');
      throw withoutStderr(error);
    });
    if (!answer) throw new Error('Claude had no answer. Try again.');
    return answer.response;
  }

  async setPermissionMode(mode: ChatPermissionMode): Promise<void> {
    if (this.isClosed() || !this.query) throw new Error('Reconnect Chat before changing this.');
    if (this.opts.skipPermissions)
      throw new Error('This task skips permissions; turn that off to choose a mode.');
    await this.query.setPermissionMode(mode).catch((error: unknown) => {
      throw withoutStderr(error);
    });
    this.state.permissionMode = mode;
    // The user has now chosen for themselves what the settings could not carry over.
    this.state.permissionNote = undefined;
    this.publish();
  }

  send(text: string, images: ChatImage[] = []): Promise<void> {
    if (this.state.status !== 'ready' || !this.query)
      return Promise.reject(new Error('Wait for Claude to finish or reconnect.'));
    this.state.status = 'working';
    this.state.startedAt = Date.now();
    this.state.interrupted = false;
    this.state.plan = undefined;
    this.state.error = undefined;
    const id = randomUUID();
    const accepted = new Promise<void>((resolve, reject) => {
      this.pendingSend = { id, text, images, at: Date.now(), resolve, reject };
    });
    this.input = {
      type: 'user',
      uuid: id,
      session_id: this.state.threadId,
      message: {
        role: 'user',
        content: images.length
          ? [
              { type: 'text', text },
              ...images.map((image) => ({
                type: 'image' as const,
                source: { type: 'base64' as const, media_type: image.mediaType, data: image.data },
              })),
            ]
          : text,
      },
      parent_tool_use_id: null,
    };
    this.publish();
    this.wake?.();
    return accepted;
  }

  /**
   * Run a `!` command and hand it over the way the terminal's shell mode does: as a
   * transcript entry that starts a turn, so Claude answers its output.
   * Returns once the command starts; the chat stays busy until that turn ends,
   * so anything sent meanwhile queues instead of overtaking it.
   */
  async runShell(command: string): Promise<void> {
    if (this.state.status !== 'ready' || !this.query)
      throw new Error('Wait for Claude to finish or reconnect.');
    this.state.status = 'working';
    this.state.startedAt = Date.now();
    this.state.interrupted = false;
    this.state.error = undefined;
    const id = randomUUID();
    const shown = (text: string, activity?: Partial<NonNullable<ChatItem['activity']>>) =>
      this.upsert({
        id,
        kind: 'shell',
        text,
        activity: { type: 'command', label: command, command, status: 'running', ...activity },
      });
    shown('');
    this.publish();
    const { taskId, agentId } = this.opts;
    const run = runShellCommand({
      command,
      cwd: this.opts.cwd,
      env: this.opts.env,
      // Counted in the chat agent's own row, like the agent's own processes.
      owner: taskId ? { kind: 'task', taskId, agentId } : undefined,
      onOutput: () => {
        shown(stripAnsi(run.output()));
        this.schedulePatch();
      },
    });
    this.shell = run;
    this.shellJobs.add(run);
    void run.closed.then(() => this.shellJobs.delete(run));
    void this.recordShell(id, run, shown);
  }

  /** Waits for a `!` command to end, then hands it to the CLI for the transcript. */
  private async recordShell(
    id: ReturnType<typeof randomUUID>,
    run: ShellRun,
    shown: (text: string, activity?: Partial<NonNullable<ChatItem['activity']>>) => void,
  ): Promise<void> {
    let exitCode: number | undefined;
    try {
      exitCode = await run.done;
    } catch (error) {
      if (this.isClosed()) return;
      shown(error instanceof Error ? error.message : String(error), { status: 'failed' });
      this.state.status = 'ready';
      this.publish();
      return;
    } finally {
      this.shell = undefined;
    }
    if (this.isClosed()) return;
    shown(stripAnsi(run.output()), {
      status: run.killed ? 'interrupted' : exitCode === 0 ? 'completed' : 'failed',
      ...(exitCode !== undefined ? { exitCode } : {}),
    });
    this.input = {
      type: 'user',
      uuid: id,
      session_id: this.state.threadId,
      // A stopped command is one the user gave up on; it waits for the next message.
      shouldQuery: !run.killed,
      // Colours mean nothing to the model; FORCE_COLOR and the like can still add them.
      message: { role: 'user', content: stripAnsi(run.transcript(exitCode)) },
      parent_tool_use_id: null,
    };
    this.publish();
    this.wake?.();
  }

  async interrupt(): Promise<void> {
    if (this.shell) {
      this.shell.kill();
      return;
    }
    if (this.state.status !== 'working' || !this.query) return;
    // A queued prompt may not have reached the CLI yet. Closing is the only certain
    // cancellation before its receipt; keep the draft and allow a clean reconnect.
    if (this.pendingSend) {
      this.stop();
      return;
    }
    // Mark the stop first: the CLI's closing result can arrive before this request resolves.
    this.state.interrupted = true;
    try {
      await this.query.interrupt();
    } catch (error) {
      this.state.interrupted = false;
      throw withoutStderr(error);
    }
    this.publish();
    // The result event marks the turn finished. Keep Send disabled until it arrives.
  }

  respond(id: string | number, { decision, answers, note }: ChatReply): void {
    const permission = this.permissions.get(String(id));
    if (!permission) throw new Error('This request is no longer pending.');
    const request = this.state.requests.find((request) => request.id === id);
    if (
      decision !== 'decline' &&
      request?.questions?.some((question) => !answers?.[question.id]?.trim())
    )
      throw new Error('Answer every question before continuing.');
    const remember = decision === 'accept-always' && !!permission.suggestions?.length;
    permission.finish(
      decision === 'decline'
        ? {
            behavior: 'deny',
            // Without `interrupt` the turn goes on, so Claude acts on the note at once.
            message: note ? declineWithNote(note) : 'User declined this request.',
            decisionClassification: 'user_reject',
          }
        : {
            behavior: 'allow',
            updatedInput:
              request?.kind === 'question' ? { ...permission.input, answers } : permission.input,
            // Remembering is the agent's own suggestion; an ask that offered none is
            // allowed this once, which is all "always" could have meant for it.
            ...(remember ? { updatedPermissions: permission.suggestions } : {}),
            decisionClassification: remember ? 'user_permanent' : 'user_temporary',
          },
    );
  }

  stop(_immediate = false): void {
    if (this.isClosed()) return;
    this.fail('Claude chat stopped. Reopen Chat to reconnect.');
    // shortcut: `immediate` cannot be honoured — the Agent SDK's Query exposes only a
    // cooperative close(), no child handle to signal. On quit the CLI may outlive us
    // briefly. Upgrade path: have the SDK expose the child pid, then SIGKILL it here.
    this.query?.close();
  }

  /**
   * Hand the session over to the terminal.
   *
   * There is no child handle to wait on (see `stop`), so the end of the SDK's
   * message stream stands in for "the CLI has finished with the transcript".
   * A timeout rejects rather than resolving early: resuming a session another
   * process may still be writing is how a conversation gets mangled.
   */
  async release(): Promise<Pick<AgentChatState, 'threadId'>> {
    if (this.state.requests.length || !['ready', 'closed'].includes(this.state.status))
      throw new Error(
        'Finish or stop the response and resolve pending requests before switching views.',
      );
    const reading = this.reading;
    this.stop();
    if (reading) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const expired = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error('Claude has not stopped yet. Try switching again.')),
          RELEASE_TIMEOUT_MS,
        );
      });
      // Clearing the timer keeps the losing promise from rejecting unhandled.
      try {
        await Promise.race([reading, expired]);
      } finally {
        clearTimeout(timer);
      }
    }
    return { threadId: this.state.threadId };
  }

  private isClosed(): boolean {
    return this.state.status === 'closed';
  }
  private async *prompts(): AsyncGenerator<SDKUserMessage> {
    while (!this.isClosed()) {
      if (!this.input)
        await new Promise<void>((resolve) => {
          this.wake = resolve;
        });
      this.wake = undefined;
      if (this.isClosed()) return;
      const input = this.input;
      this.input = undefined;
      if (!input) continue;
      const last = this.turnBudget.reset();
      // How many investigation calls Project chat's turns take, to tune the budget by.
      if (last.used || last.refused)
        (last.refused ? logInfo : logDebug)('claude-chat', 'project chat turn budget', {
          ...last,
          budget: PROJECT_CHAT_TURN_BUDGET,
        });
      yield input;
    }
  }
  private async read(): Promise<void> {
    try {
      if (!this.query) return;
      for await (const message of this.query) {
        // Drain to the end of the stream even once closed, rather than leaving
        // the loop: `release` waits on this promise to know the CLI has let go,
        // and a trailing message would otherwise settle it while it still has
        // the transcript open. Closed means stop reporting, not stop waiting.
        if (!this.isClosed()) this.receive(message);
      }
      if (!this.isClosed()) this.fail('Claude chat disconnected. Reopen Chat to reconnect.');
    } catch (error) {
      if (!this.isClosed())
        this.fail(this.launched ? withoutStderr(error).message : errMessage(error));
    } finally {
      this.query?.close();
    }
  }
  private acceptSend(): void {
    const pending = this.pendingSend;
    if (!pending) return;
    this.pendingSend = undefined;
    this.upsert({
      id: pending.id,
      kind: 'user',
      text: pending.text,
      ...(pending.images.length ? { images: pending.images } : {}),
      // When the user sent it, not when Claude got round to it.
      at: pending.at,
    });
    pending.resolve();
  }
  /** Recounts and relists the background tasks; true when either changed. */
  private countBackgroundTasks(): boolean {
    const held = heldBackgroundTasks(this.backgroundList, this.openEndedTasks) || undefined;
    const shown = shownBackgroundTasks(this.backgroundList);
    if (
      held === this.state.backgroundTasks &&
      JSON.stringify(shown) === JSON.stringify(this.state.background)
    )
      return false;
    this.state.backgroundTasks = held;
    this.state.background = shown;
    return true;
  }
  private fail(message: string): void {
    if (this.isClosed()) return;
    this.withdrawUsageFetcher?.();
    this.state.status = 'closed';
    // Background tasks end with the CLI process.
    this.state.backgroundTasks = undefined;
    this.state.background = undefined;
    this.backgroundList = [];
    this.state.error = message;
    this.pendingSend?.reject(new Error(message));
    this.pendingSend = undefined;
    this.input = undefined;
    this.wake?.();
    for (const job of this.shellJobs) job.kill();
    this.clearPermissions();
    this.settleActivities();
    this.publish();
  }
  private clearPermissions(): void {
    for (const permission of this.permissions.values())
      permission.finish({ behavior: 'deny', message: 'The request was cancelled.' }, true);
  }
  private settleActivities(): void {
    for (const item of this.state.items)
      if (item.activity?.status === 'running') {
        item.activity = { ...item.activity, status: 'interrupted' };
        this.changedItems.add(item.id);
      }
  }
  private publish(): void {
    if (this.publishTimer) clearTimeout(this.publishTimer);
    this.publishTimer = undefined;
    this.changedItems.clear();
    this.sendState(this.state);
    for (const listener of this.observers) listener(this.state);
  }
  /** Coalesces streamed output; the renderer gets only the items that changed. */
  private schedulePatch(): void {
    this.publishTimer ??= setTimeout(() => {
      this.publishTimer = undefined;
      const patch = chatStatePatch(this.state, this.changedItems);
      this.changedItems.clear();
      this.sendState(patch);
      for (const listener of this.observers) listener(this.state);
    }, 50);
  }
  private upsert(update: ChatItem): void {
    this.changedItems.add(update.id);
    const index = this.state.items.findIndex((existing) => existing.id === update.id);
    // An item keeps the time it first appeared, however often it changes after.
    const at = this.state.items[index]?.at ?? update.at ?? this.now();
    const item = at === undefined ? update : { ...update, at };
    if (index < 0) this.state.items.push(item);
    else this.state.items[index] = item;
  }

  /** A `!` command from the transcript, unless it is one this chat ran and shows already. */
  private showShell(id: string, shell: NonNullable<ReturnType<typeof shellTurn>>): void {
    const text = stripAnsi(shell.output);
    if (shell.command === undefined) {
      // The terminal records the output as a turn of its own, right after the command.
      const last = this.state.items[this.state.items.length - 1];
      if (last?.kind === 'shell' && !last.text) this.upsert({ ...last, text });
      return;
    }
    if (this.state.items.some((item) => item.id === id)) return;
    this.upsert({
      id,
      kind: 'shell',
      text,
      activity: {
        type: 'command',
        label: shell.command,
        command: shell.command,
        status: shell.stopped ? 'interrupted' : shell.failed ? 'failed' : 'completed',
        ...(shell.exitCode ? { exitCode: shell.exitCode } : {}),
      },
    });
  }

  private canUseTool: CanUseTool = async (tool, input, options) => {
    this.acceptSend();
    if (this.isClosed() || options.signal.aborted)
      return { behavior: 'deny', message: 'Request cancelled.' };
    const id = randomUUID();
    const questions =
      tool === 'AskUserQuestion' && Array.isArray(input.questions)
        ? input.questions.map((value) => {
            const question = record(value);
            return {
              id: string(question.question),
              question: string(question.question),
              isSecret: false,
              multiSelect: question.multiSelect === true,
              options: (Array.isArray(question.options) ? question.options : []).map((value) => ({
                label: string(record(value).label),
                description: string(record(value).description),
              })),
            };
          })
        : undefined;
    if (
      tool === 'AskUserQuestion' &&
      (!questions?.length || questions.some((question) => !question.id))
    )
      return {
        behavior: 'deny',
        message: 'Unsupported question format. Ask the user in a normal message.',
      };
    return new Promise<PermissionResult>((resolve) => {
      const cancel = () => finish({ behavior: 'deny', message: 'Request cancelled.' }, true);
      const finish = (result: PermissionResult, cancelled = false) => {
        if (result.behavior === 'deny')
          this.toolDecisions.set(options.toolUseID, cancelled ? 'interrupted' : 'declined');
        options.signal.removeEventListener('abort', cancel);
        this.permissions.delete(id);
        this.state.requests = this.state.requests.filter((request) => request.id !== id);
        resolve(result);
        this.publish();
      };
      // An ask the agent marked unrememberable keeps no suggestions at all, so no
      // later answer can write the rules it asked us not to offer.
      const suggestions =
        options.suppressAlwaysAllowRule === true ? undefined : options.suggestions;
      this.permissions.set(id, { input, suggestions, finish });
      // The CLI writes this prompt for its own UI; only describe the call ourselves
      // when it sent none. Its text may carry ANSI escapes, which say nothing here
      // and can garble the sentence the user is deciding on.
      const text = stripAnsi(
        [
          options.title || describeToolCall(tool, input),
          options.description,
          options.decisionReason,
          options.blockedPath,
        ]
          .filter(Boolean)
          .join('\n'),
      );
      const diffs = proposedDiffs(tool, input);
      this.state.requests.push({
        id,
        since: Date.now(),
        kind: questions ? 'question' : 'approval',
        questions,
        // Claude asks that this one never be approvable by a stray keystroke.
        defaultToNo: options.defaultToNo === true,
        // A question is answered, not permitted; remembering an answer means nothing.
        canAlwaysAllow: !questions && !!suggestions?.length,
        alwaysAllowNote: suggestions?.length ? describePermissionUpdates(suggestions) : undefined,
        action: options.displayName,
        text,
        details: callDetails(tool, input),
        partial:
          (!questions && leavesOutArguments(tool, input, { text, diff: !!diffs })) || undefined,
        diffs,
        // A sub-agent's calls are not in the transcript; the call that started it is.
        callId: this.subagentCalls.get(options.toolUseID) ?? options.toolUseID,
      });
      options.signal.addEventListener('abort', cancel, { once: true });
      this.publish();
    });
  };

  /** Records that a message produced an item, so a message that supersedes it removes it. */
  private own(uuid: string, itemId: string): void {
    if (!uuid) return;
    this.itemsByUuid.set(uuid, (this.itemsByUuid.get(uuid) ?? new Set()).add(itemId));
  }

  /**
   * Removes what the named messages produced: the CLI replaces a refused reply, or one
   * it dropped, together with its tool results. Unknown uuids are ignored, as the CLI
   * names them again with every later message of the turn. True when any item went.
   */
  private removeSuperseded(uuids: unknown): boolean {
    if (!Array.isArray(uuids) || !uuids.length) return false;
    // A user message's own item is keyed by its uuid, including the prompt this app sent.
    const removed = new Set(
      uuids.flatMap((uuid) => [string(uuid), ...(this.itemsByUuid.get(string(uuid)) ?? [])]),
    );
    const count = this.state.items.length;
    this.state.items = this.state.items.filter((item) => !removed.has(item.id));
    for (const id of removed) this.streamed.delete(id);
    return this.state.items.length < count;
  }

  /** Finished replies and command output only, never a call's arguments, which may cite someone
   *  else's PR. The app checks a link belongs to the task before linking it. */
  private notePrUrl(text: string): void {
    const url = lastPrintedPrUrl(text);
    if (url) this.state.printedPrUrl = url;
  }
  /** A reply's complete text block, on the item streamed for it if there is one. */
  private showText(reply: string, key: string, text: string): string {
    let id = this.shownText.get(key);
    if (!id) {
      // The CLI sends each block of a reply as its own message, so a block's index in
      // it is not the index it streamed at, and it sends nothing for a blank block.
      // The streamed copy is the one whose text this block completes.
      id =
        this.state.items.find(
          (item) =>
            this.streamed.has(item.id) &&
            item.id.startsWith(`${reply}:`) &&
            !!item.text.trim() &&
            text.startsWith(item.text),
        )?.id ?? key;
      this.streamed.delete(id);
      this.shownText.set(key, id);
    }
    this.upsert({ id, kind: 'assistant', text });
    return id;
  }

  /** Puts a sub-agent's latest call on the shown call that started it, while that runs. */
  private showSubagentStep(parentId: string, body: Record<string, unknown>): boolean {
    // A nested sub-agent's parent is itself hidden; its steps count toward the outermost.
    const rootId = this.subagentCalls.get(parentId) ?? parentId;
    const calls = (Array.isArray(body.content) ? body.content : [])
      .map(record)
      .filter((block) => block.type === 'tool_use');
    calls.forEach((block) => this.subagentCalls.set(string(block.id), rootId));
    const call = calls[calls.length - 1];
    const parent = this.state.items.find((item) => item.id === rootId);
    if (!call || !parent?.activity || parent.activity.status !== 'running') return false;
    const progress = describeToolCall(string(call.name), record(call.input));
    this.upsert({ ...parent, activity: { ...parent.activity, progress } });
    return true;
  }

  /** A sub-agent's calls stay hidden, but a note the user declined one with is theirs to see. */
  private showSubagentNotes(body: Record<string, unknown>): boolean {
    const notes = (Array.isArray(body.content) ? body.content : [])
      .map(record)
      .filter((block) => block.type === 'tool_result' && block.is_error)
      .map((block) => ({
        id: `${string(block.tool_use_id)}:note`,
        text: declinedNote(contentText(block.content)),
      }))
      .filter((note) => note.text);
    notes.forEach((note) => this.upsert({ ...note, kind: 'user' }));
    return notes.length > 0;
  }

  /** `live` is false while replaying history, which the caller publishes once. */
  private receive(value: unknown, live = true): void {
    const message = record(value);
    // Claude stops a sub-agent's shells when it ends; noting its calls before its message
    // is dropped keeps a server that outlives it anyway from holding the task busy.
    if (live && message.type === 'assistant')
      openEndedCalls(message).forEach((id) => this.openEndedCallIds.add(id));
    if (message.parent_tool_use_id) {
      // A sub-agent's words and results stay its own; the call that started it
      // shows what it is doing, so a long delegation does not look stuck.
      const parent = string(message.parent_tool_use_id);
      const body = record(message.message);
      const shown =
        message.type === 'assistant'
          ? this.showSubagentStep(parent, body)
          : this.showSubagentNotes(body);
      if (shown) this.schedulePatch();
      return;
    }
    // A background task that ends makes Claude start a turn nobody sent. Only a
    // message's start counts, so stray output between turns cannot hold Send disabled.
    if (
      live &&
      this.state.status === 'ready' &&
      message.type === 'stream_event' &&
      record(message.event).type === 'message_start'
    ) {
      this.state.status = 'working';
      this.state.startedAt = Date.now();
      this.state.interrupted = false;
      this.state.error = undefined;
    }
    if (message.type === 'system' && (message.subtype === 'init' || message.subtype === 'status')) {
      if (message.subtype === 'init') this.state.model = string(message.model) || this.state.model;
      // What the CLI resolved, which is not always what the settings asked for.
      const reported = string(message.permissionMode);
      // Claude reports the launch mode on init; only a different mode means someone
      // changed it, which makes the note on how the launch mode was chosen stale.
      if (reported && reported !== this.launchedMode) this.state.permissionNote = undefined;
      this.state.permissionMode = reported || this.state.permissionMode;
    } else if (message.type === 'system' && message.subtype === 'commands_changed') {
      // Skills found mid-session, e.g. in a subdirectory the agent moved into.
      this.state.commands = chatCommands(message.commands);
    } else if (message.type === 'system' && message.subtype === 'task_started') {
      // The list names no command, so a server or monitor is known by the call that started it.
      if (!this.openEndedCallIds.has(string(message.tool_use_id))) return;
      this.openEndedTasks.add(string(message.task_id));
      if (!this.countBackgroundTasks()) return;
    } else if (message.type === 'system' && message.subtype === 'background_tasks_changed') {
      this.backgroundList = Array.isArray(message.tasks) ? message.tasks : [];
      // Each publish sends the whole conversation, so only a changed count or list is worth one.
      if (!this.countBackgroundTasks()) return;
    } else if (message.type === 'stream_event') {
      this.acceptSend();
      const event = record(message.event);
      if (event.type === 'message_start') this.streamId = string(record(event.message).id);
      if (
        event.type === 'content_block_delta' &&
        this.streamId &&
        record(event.delta).type === 'text_delta'
      ) {
        const id = `${this.streamId}:${event.index}`;
        this.streamed.add(id);
        const item = this.state.items.find((item) => item.id === id);
        this.upsert({
          id,
          kind: 'assistant',
          text: (item?.text ?? '') + string(record(event.delta).text),
        });
        this.schedulePatch();
        return;
      }
      // Tool input, thinking and block bounds stream many times a second and show
      // nothing; only a new turn or the prompt it accepted changes the view.
      if (live && (event.type === 'message_start' || this.changedItems.size > 0))
        this.schedulePatch();
      return;
    } else if (message.type === 'assistant' || message.type === 'user') {
      if (message.type === 'assistant' || message.uuid === this.pendingSend?.id) this.acceptSend();
      const superseded = this.removeSuperseded(message.supersedes);
      const body = record(message.message);
      const uuid = string(message.uuid);
      const id = string(body.id) || uuid;
      if (!id) return;
      // The CLI renames a reply it keeps after a broken connection (`msg_cut_` and the
      // streamed id), so its text completes the stream that was running instead.
      const reply = message.aborted && this.streamId ? this.streamId : id;
      const content = Array.isArray(body.content)
        ? body.content
        : [{ type: 'text', text: string(body.content) }];
      const userText = message.type === 'user' && !message.isSynthetic ? contentText(content) : '';
      const shell = userText ? shellTurn(userText) : undefined;
      if (shell) this.showShell(id, shell);
      else if (message.type === 'user' && !message.isSynthetic) {
        // A message this app already rendered stands as the user wrote it: the CLI
        // injects reminders and notifications into the turn it replays back, but a
        // user who types those tags themselves must still see their own words.
        const shown = this.state.items.some((item) => item.id === id && item.kind === 'user');
        const text = shown ? '' : visibleUserText(userText);
        if (text) {
          const images = content.flatMap<ChatImage>((part) => {
            const block = record(part),
              source = record(block.source);
            return block.type === 'image' &&
              source.type === 'base64' &&
              ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(
                string(source.media_type),
              ) &&
              typeof source.data === 'string'
              ? [
                  {
                    name: 'Attached image',
                    mediaType: source.media_type as ChatImage['mediaType'],
                    data: source.data,
                  },
                ]
              : [];
          });
          this.upsert({ id, kind: 'user', text, ...(images.length ? { images } : {}) });
        }
        if (!shown)
          taskNotifications(userText).forEach(({ summary, status }, index) =>
            this.upsert({
              id: `${id}:notification:${index}`,
              kind: 'tool',
              text: summary,
              activity: { type: 'tool', label: summary, status },
            }),
          );
        // Output answers the command, so it reads as a reply rather than as the user's words.
        const output = localCommandOutput(userText);
        if (output) this.upsert({ id: `${id}:output`, kind: 'assistant', text: output });
      }
      content.forEach((value, index) => {
        const block = record(value);
        if (message.type === 'assistant' && block.type === 'text') {
          this.own(uuid, this.showText(reply, `${id}:${uuid}:${index}`, string(block.text)));
          this.notePrUrl(string(block.text));
        }
        // Thinking arrives whole, as its own message, before the words it leads to.
        if (
          message.type === 'assistant' &&
          block.type === 'thinking' &&
          string(block.thinking).trim()
        ) {
          const thinkingId = `${id}:${uuid}:${index}`;
          this.upsert({ id: thinkingId, kind: 'thinking', text: string(block.thinking) });
          this.own(uuid, thinkingId);
        }
        if (block.type === 'tool_use') {
          this.own(uuid, string(block.id));
          const tool = string(block.name),
            input = record(block.input);
          const type =
            tool === 'Bash'
              ? 'command'
              : ['Edit', 'Write', 'MultiEdit'].includes(tool)
                ? 'files'
                : 'tool';
          const todos = tool === 'TodoWrite' ? parseTodoWriteInput(input) : undefined;
          if (todos) this.state.plan = todos;
          const diffs = proposedDiffs(tool, input);
          this.upsert({
            id: string(block.id),
            kind: 'tool',
            // Commands and edits have their own display; any other tool shows its call.
            text:
              type === 'tool' || (type === 'files' && !diffs)
                ? `${describeToolCall(tool, input)}\n\n${JSON.stringify(input, null, 2)}`
                : '',
            activity: {
              type,
              files: typeof input.file_path === 'string' ? [input.file_path] : undefined,
              // A sub-agent is told apart from its siblings by what it was asked to do.
              label:
                string(input.command) ||
                string(input.file_path) ||
                (SUBAGENT_TOOLS.has(tool) ? describeToolCall(tool, input) : tool),
              status: 'running',
              ...(type === 'command' ? { command: string(input.command) } : {}),
              ...(diffs ? { diffs } : {}),
            },
          });
        }
        if (block.type === 'tool_result') {
          const resultId = `${string(message.uuid)}:${string(block.tool_use_id)}`;
          if (this.seenToolResults.has(resultId)) return;
          this.seenToolResults.add(resultId);
          const toolId = string(block.tool_use_id);
          const previous = this.state.items.find((item) => item.id === toolId);
          // A decline with a note shows the note as what the user said, not the
          // refusal's boilerplate as the tool's output.
          const note = block.is_error ? declinedNote(contentText(block.content)) : '';
          const output = note ? '' : contentText(block.content);
          // A command such as `gh pr create` prints the task's PR; a file read or
          // search prints others', and the reply repeats a link any other tool made.
          if (previous?.activity?.command) this.notePrUrl(output);
          const diffs = block.is_error
            ? undefined
            : appliedDiffs(previous, message.tool_use_result);
          const shownAlone = !!previous?.activity?.command || !!previous?.activity?.diffs;
          this.upsert({
            id: toolId,
            kind: 'tool',
            // A command shows its output under the command line, and an edit its
            // diff, whose confirmation adds nothing; a failure's text is the point.
            // Otherwise a blank line keeps the call legible above its output.
            text: shownAlone
              ? previous?.activity?.diffs && !block.is_error
                ? ''
                : output
              : [previous?.text, output].filter(Boolean).join('\n\n'),
            activity: {
              ...previous?.activity,
              type: previous?.activity?.type ?? 'tool',
              label: previous?.activity?.label ?? 'Tool activity',
              status:
                this.toolDecisions.get(toolId) ??
                (note ? 'declined' : block.is_error ? 'failed' : 'completed'),
              ...(diffs ? { diffs } : {}),
            },
          });
          if (note) this.upsert({ id: `${toolId}:note`, kind: 'user', text: note });
        }
      });
      // Every item above changes through upsert, so a patch carries it: a long
      // conversation would otherwise be resent for each tool call and result.
      // A removal still sends the whole state.
      if (!superseded) {
        if (live) this.schedulePatch();
        return;
      }
    } else if (message.type === 'result') {
      // modelUsage is already cumulative across turns and includes subagents.
      // Summing result.usage would instead omit those calls and double-count replays.
      const models = Object.values(record(message.modelUsage));
      let inputTokens = 0;
      let outputTokens = 0;
      const valid =
        models.length > 0 &&
        models.every((value) => {
          const usage = record(value);
          const counts = [
            usage.inputTokens,
            usage.cacheReadInputTokens,
            usage.cacheCreationInputTokens,
            usage.outputTokens,
          ];
          if (
            !counts.every(
              (count) => typeof count === 'number' && Number.isSafeInteger(count) && count >= 0,
            )
          )
            return false;
          inputTokens +=
            Number(usage.inputTokens) +
            Number(usage.cacheReadInputTokens) +
            Number(usage.cacheCreationInputTokens);
          outputTokens += Number(usage.outputTokens);
          return true;
        });
      if (valid && Number.isSafeInteger(inputTokens + outputTokens))
        this.state.tokenUsage = {
          totalTokens: inputTokens + outputTokens,
          inputTokens,
          outputTokens,
          scope: 'connection',
        };
      // The CLI ends a turn the user stopped as an execution error whose text is an
      // internal diagnostic; the stop was intended, so it is not a failure to show.
      const stopped = this.state.interrupted && message.subtype === 'error_during_execution';
      if (message.is_error && !stopped) {
        const error =
          contentText(message.errors) ||
          (Array.isArray(message.errors) ? message.errors.join('\n') : '') ||
          // A 'success' subtype also sets is_error when the turn ended on an API or
          // billing failure; that cause is in `result`, and `errors` is absent.
          string(message.result) ||
          'Claude could not complete this turn.';
        this.pendingSend?.reject(new Error(error));
        this.pendingSend = undefined;
        this.state.error = error;
      } else this.acceptSend();
      this.state.status = 'ready';
      if (live) markTurnTook(this.state.items, Date.now(), { startedAt: this.state.startedAt });
      this.clearPermissions();
      this.settleActivities();
      this.seenToolResults.clear();
      this.streamed.clear();
      this.shownText.clear();
      this.toolDecisions.clear();
      this.subagentCalls.clear();
      void this.refreshContextUsage();
      if (live) requestClaudeUsageReport();
      // A turn may have been /model or /effort, which the CLI applies without telling us.
      void this.refreshAppliedModel();
    } else return;
    if (live) this.publish();
  }
}
