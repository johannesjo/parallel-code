import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { lastPrintedPrUrl } from '../shared/printed-pr-url.js';
import { readContextUsage } from '../shared/agent-chat-types.js';
import { unifiedDiff, wholeFileDiff } from '../shared/chat-diffs.js';
import { elicitationResult, readElicitation } from './codex-elicitation.js';
import { markTurnTook } from '../shared/chat-turn-time.js';
import { describeToolCall } from '../chat/describe.js';
import { keepOutputEnd } from '../chat/output-limit.js';
import { chatStatePatch, type ChatStateMessage } from '../shared/chat-patch.js';
import type {
  ChatDiff,
  ChatItem,
  ChatImage,
  ChatModel,
  ChatCommand,
  ChatReply,
  AgentChatState,
} from '../shared/agent-chat-types.js';

type RecordValue = Record<string, unknown>;
const record = (value: unknown): RecordValue =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as RecordValue) : {};
const string = (value: unknown): string => (typeof value === 'string' ? value : '');
/** Codex times are whole seconds since the epoch; chat items count milliseconds. */
const seconds = (value: unknown): number | undefined =>
  typeof value === 'number' && value > 0 ? value * 1000 : undefined;

/** Codex sends a whole file for an add or delete and a unified diff for an update. */
function changeDiff(value: unknown): ChatDiff | undefined {
  const change = record(value);
  const path = string(change.path);
  if (!path) return undefined;
  const text = string(change.diff);
  const kind = string(record(change.kind).type) || string(change.kind);
  if (!/^@@ /m.test(text) && (kind === 'add' || kind === 'delete'))
    return wholeFileDiff(path, text, kind === 'add' ? '+' : '-');
  return unifiedDiff(path, text);
}

const paragraphs = (value: unknown): string =>
  (Array.isArray(value) ? value : []).map(string).filter(Boolean).join('\n\n');

const COLLAB_LABELS: Readonly<Record<string, string>> = {
  // Spawning returns at once, so its tick means the agent started, not finished.
  spawnAgent: 'Start agent',
  sendInput: 'Message agent',
  sendMessage: 'Message agent',
  followupTask: 'Message agent',
  wait: 'Waiting for agents',
  resumeAgent: 'Resume agent',
  interruptAgent: 'Stop agent',
  closeAgent: 'Close agent',
  listAgents: 'List agents',
};

/** How a sub-agent that ended without an answer ended, so it does not vanish unsaid. */
const SILENT_ENDS: Readonly<Record<string, string>> = {
  errored: 'An agent failed.',
  interrupted: 'An agent was stopped.',
  notFound: 'An agent was not found.',
};

/** A sub-agent call named the way Claude's are, such as `Start agent: Find callers`. */
function collabLabel(item: RecordValue): string {
  const name = COLLAB_LABELS[string(item.tool)] ?? 'Agent tool';
  return describeToolCall(name, { prompt: item.prompt });
}

function chatItem(item: RecordValue, completed: boolean): ChatItem | undefined {
  const id = string(item.id);
  if (!id) return;
  if (item.type === 'agentMessage') return { id, kind: 'assistant', text: string(item.text) };
  if (item.type === 'reasoning') {
    // The summary is what Codex means to show; raw reasoning comes only when configured.
    const text = paragraphs(item.summary) || paragraphs(item.content);
    return text ? { id, kind: 'thinking', text } : undefined;
  }
  if (item.type === 'userMessage') {
    const content = Array.isArray(item.content) ? item.content : [];
    const images = content.flatMap<ChatImage>((part) => {
      const input = record(part);
      if (input.type !== 'image') return [];
      const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+=*)$/.exec(
        string(input.url),
      );
      return match
        ? [
            {
              name: 'Attached image',
              mediaType: match[1] as ChatImage['mediaType'],
              data: match[2],
            },
          ]
        : [];
    });
    return {
      id,
      kind: 'user',
      text: content
        .map((part) => string(record(part).text))
        .filter(Boolean)
        .join('\n'),
      ...(images.length ? { images } : {}),
    };
  }
  let status: NonNullable<ChatItem['activity']>['status'] =
    item.status === 'inProgress' || !completed ? 'running' : 'completed';
  if (
    item.status === 'failed' ||
    item.error ||
    record(item.result).isError === true ||
    (typeof item.exitCode === 'number' && item.exitCode !== 0)
  )
    status = 'failed';
  if (item.status === 'declined') status = 'declined';
  // Only a sub-agent call reports this; Stop ended it, which is not success.
  if (item.status === 'interrupted') status = 'interrupted';
  if (item.type === 'commandExecution') {
    const userShell = item.source === 'userShell';
    // Codex reports an aborted shell as a failed command with a synthetic exit code.
    const aborted =
      userShell && item.exitCode === -1 && item.aggregatedOutput === 'command aborted by user';
    const files = (Array.isArray(item.commandActions) ? item.commandActions : []).flatMap(
      (action) =>
        record(action).type === 'read' && typeof record(action).path === 'string'
          ? [string(record(action).path)]
          : [],
    );
    return {
      id,
      kind: userShell ? 'shell' : 'tool',
      text: keepOutputEnd(string(item.aggregatedOutput)),
      activity: {
        type: 'command',
        command: string(item.command),
        ...(files.length ? { files } : {}),
        label: string(item.command) || 'Shell command',
        status: aborted ? 'interrupted' : status,
        ...(!aborted && typeof item.exitCode === 'number' ? { exitCode: item.exitCode } : {}),
      },
    };
  }
  if (item.type === 'fileChange') {
    const changes = Array.isArray(item.changes) ? item.changes : [];
    const diffs = changes.flatMap((change) => changeDiff(change) ?? []);
    return {
      id,
      kind: 'tool',
      text: '',
      activity: {
        type: 'files',
        files: diffs.map((diff) => diff.path),
        label: diffs.length === 1 ? diffs[0].path : `${diffs.length} files`,
        status,
        diffs,
      },
    };
  }
  if (item.type === 'collabAgentToolCall') {
    // What the sub-agents answered, on the call that waited for them. Other calls
    // repeat the agents' last state, which would show each answer twice.
    const states = item.tool === 'wait' ? record(item.agentsStates) : {};
    const answers = Object.values(states)
      .map((state) => string(record(state).message) || SILENT_ENDS[string(record(state).status)])
      .filter(Boolean);
    return {
      id,
      kind: 'tool',
      text: answers.join('\n\n'),
      activity: { type: 'tool', label: collabLabel(item), status },
    };
  }
  if (item.type === 'mcpToolCall') {
    // Retain only the app's task receipts for thread links, never arbitrary MCP output.
    const receipt =
      item.server === 'parallel-code' &&
      status === 'completed' &&
      (item.tool === 'create_task' || item.tool === 'send_agent_prompt');
    const content = record(item.result).content;
    const result = receipt && Array.isArray(content) ? string(record(content[0]).text) : '';
    return {
      id,
      kind: 'tool',
      text: [
        `${string(item.server)} / ${string(item.tool)}: ${string(item.status)}`,
        string(record(item.error).message),
        result && `\n${result}`,
      ]
        .filter(Boolean)
        .join('\n'),
      activity: {
        type: 'tool',
        label: `${string(item.server)} / ${string(item.tool)}`,
        status,
      },
    };
  }
}

/** Read tool results without scanning their arguments, which may cite unrelated PRs. */
function toolResultPrUrl(item: RecordValue): string | undefined {
  let content: unknown;
  if (item.type === 'functionCallOutput') content = item.output;
  else if (item.type === 'dynamicToolCall') content = item.contentItems;
  else if (item.type === 'mcpToolCall') {
    const result = record(item.result);
    const structured = record(result.structuredContent);
    const url =
      lastPrintedPrUrl(string(structured.html_url)) ?? lastPrintedPrUrl(string(structured.url));
    if (url) return url;
    content = result.content;
  }
  if (typeof content === 'string') return lastPrintedPrUrl(content);
  if (Array.isArray(content)) {
    for (let index = content.length - 1; index >= 0; index--) {
      const part = record(content[index]);
      const url = lastPrintedPrUrl(string(part.type === 'resource_link' ? part.uri : part.text));
      if (url) return url;
    }
  }
}

/** One official Codex app-server process per chat. No credentials leave that process. */
export class CodexChat {
  readonly state: AgentChatState = { status: 'starting', items: [], requests: [] };
  private cwd?: string;
  private skills = new Map<string, string>();
  private sequence = 0;
  private turnId?: string;
  private interruptRequested = false;
  /** Whether Codex's automatic review answers its requests; unset, its own settings decide. */
  private autoReview?: boolean;
  /** The user stopped the running turn; one interrupted without that was ended by Codex. */
  private stopAsked = false;
  /** Why Codex's automatic review refused steps of the running turn, by item. */
  private refusals = new Map<string, string>();
  private stopped = false;
  /** Ids of pending MCP elicitations, which take a different answer shape. */
  private elicitations = new Set<string | number>();
  private pending = new Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private publishTimer?: ReturnType<typeof setTimeout>;
  /** Items streamed into since the last state sent; a streaming tick sends only these. */
  private changedItems = new Set<string>();
  private sendState: (state: ChatStateMessage) => void;
  private observers = new Set<(state: AgentChatState) => void>();

  constructor(
    private proc: ChildProcessWithoutNullStreams,
    publish: (state: ChatStateMessage) => void,
  ) {
    this.sendState = publish;
    const lines = createInterface({ input: proc.stdout });
    lines.on('line', (line) => {
      try {
        this.receive(record(JSON.parse(line)));
      } catch {
        this.fail('Codex sent an invalid app-server message. Update Codex and try again.');
        this.stop();
      }
    });
    // Drain stderr; it may contain credentials or other private diagnostics.
    proc.stderr.resume();
    proc.stdin.on('error', (err) => {
      this.fail(err.message);
      this.stop();
    });
    proc.on('error', (err) => {
      this.fail(err.message);
      this.stop();
    });
    proc.on('exit', () => {
      lines.close();
      this.fail('Codex chat disconnected. Reopen Chat to reconnect.');
      this.stop();
    });
  }

  subscribe(publish: (state: ChatStateMessage) => void): void {
    this.sendState = publish;
    this.publish();
  }

  observe(listener: (state: AgentChatState) => void): () => void {
    this.observers.add(listener);
    return () => this.observers.delete(listener);
  }

  async start(
    cwd: string,
    threadId?: string,
    skipPermissions = false,
    launch: {
      model?: string;
      effort?: string;
      extraFolders?: string[];
      autoReview?: boolean;
      mcpServers?: object;
    } = {},
  ): Promise<void> {
    this.cwd = cwd;
    this.autoReview = launch.autoReview;
    await this.rpc('initialize', {
      clientInfo: { name: 'parallel_code', title: 'Parallel Code', version: '2.0.0' },
      capabilities: { experimentalApi: true },
    });
    this.write({ method: 'initialized' });
    if (this.autoReview !== undefined && !(await this.reviewerAllowed(this.autoReview)))
      this.autoReview = undefined;
    const result = record(
      await this.rpc(threadId ? 'thread/resume' : 'thread/start', {
        ...(threadId ? { threadId } : { historyMode: 'legacy' }),
        cwd,
        ...(!threadId || skipPermissions
          ? {
              approvalPolicy: skipPermissions ? 'never' : 'on-request',
              sandbox: skipPermissions ? 'danger-full-access' : 'workspace-write',
            }
          : {}),
        ...this.reviewer(),
        // Codex's counterpart of `--add-dir`: workspace-write may edit every root, on top of
        // the user's own writable_roots, which a `config` override would replace. The list
        // replaces the thread's roots, so it repeats the worktree; left out, a resume keeps
        // the roots it saved.
        ...(launch.extraFolders?.length
          ? { runtimeWorkspaceRoots: [cwd, ...launch.extraFolders] }
          : {}),
        // Counts like `-c` on the command line: on top of the user's own config, and only here.
        ...(launch.mcpServers ? { config: { mcp_servers: launch.mcpServers } } : {}),
      }),
    );
    const thread = record(result.thread);
    // Each turn sends the state's model and level, so a launch choice applies from the first.
    this.state.model = launch.model || string(result.model) || undefined;
    this.state.reasoningEffort = launch.effort || string(result.reasoningEffort) || undefined;
    if (this.stopped) throw new Error('Codex chat stopped while connecting.');
    this.state.threadId = string(thread.id);
    if (!this.state.threadId) throw new Error('Codex did not return a conversation ID.');
    for (const value of Array.isArray(thread.turns) ? thread.turns : []) {
      const turn = record(value);
      // History keeps times per turn, in seconds, not per item.
      const startedAt = seconds(turn.startedAt);
      for (const item of Array.isArray(turn.items) ? (turn.items as unknown[]) : [])
        this.upsert(item, true, startedAt);
      const endedAt = seconds(turn.completedAt);
      if (endedAt) markTurnTook(this.state.items, endedAt);
    }
    this.interruptActivities();
    this.publish();
    await this.loadModels();
    await this.loadSkills();
    // It may have stopped, or started a turn, meanwhile.
    if (this.state.status !== 'starting') return;
    // Only now: a message that waited for this goes at once, and may start with a skill.
    this.state.status = 'ready';
    this.publish();
  }

  private async loadSkills(): Promise<void> {
    try {
      const result = record(await this.rpc('skills/list', { cwds: [this.cwd] }));
      if (!Array.isArray(result.data)) throw new Error('Invalid skill list.');
      const skills = new Map<string, string>();
      const commands: ChatCommand[] = [];
      for (const entry of result.data) {
        const group = record(entry);
        if (group.cwd !== this.cwd || !Array.isArray(group.skills)) continue;
        for (const value of group.skills) {
          const skill = record(value);
          const name = string(skill.name);
          const path = string(skill.path);
          if (!name || !path || skill.enabled === false || skills.has(name)) continue;
          skills.set(name, path);
          commands.push({
            name,
            description: string(skill.description),
            argumentHint: '',
            prefix: '$',
          });
        }
      }
      this.skills = skills;
      this.state.commands = commands;
    } catch {
      // Older app-servers may not support discovery; chat remains usable.
      this.skills.clear();
      this.state.commands = undefined;
    }
    this.publish();
  }

  async loadModels(): Promise<void> {
    try {
      const models: ChatModel[] = [];
      const cursors = new Set<string>();
      let cursor: string | undefined;
      do {
        const result = record(
          await this.rpc('model/list', {
            limit: 100,
            includeHidden: false,
            ...(cursor ? { cursor } : {}),
          }),
        );
        if (!Array.isArray(result.data)) throw new Error('Codex returned an invalid model list.');
        for (const value of result.data) {
          const model = record(value);
          if (!string(model.model) || model.hidden === true) continue;
          models.push({
            model: string(model.model),
            displayName: string(model.displayName) || string(model.model),
            defaultReasoningEffort: string(model.defaultReasoningEffort),
            supportedReasoningEfforts: (Array.isArray(model.supportedReasoningEfforts)
              ? model.supportedReasoningEfforts
              : []
            )
              .map(record)
              .filter((effort) => string(effort.reasoningEffort))
              .map((effort) => ({
                reasoningEffort: string(effort.reasoningEffort),
                description: string(effort.description),
              })),
          });
        }
        cursor = string(result.nextCursor) || undefined;
        if (cursor && cursors.has(cursor)) throw new Error('Codex repeated a model-list page.');
        if (cursor) cursors.add(cursor);
      } while (cursor);
      if (!models.length) throw new Error('Codex returned no selectable models.');
      this.state.models = models;
      this.state.modelsError = undefined;
    } catch (error) {
      this.state.modelsError = error instanceof Error ? error.message : String(error);
    }
    this.publish();
  }

  selectModel(model: string, reasoningEffort?: string): void {
    if (this.state.status !== 'ready')
      throw new Error('Wait for Codex to finish before changing models.');
    const choice = this.state.models?.find((option) => option.model === model);
    if (!choice)
      throw new Error('This model is not available. Refresh the model list and try again.');
    const effort = reasoningEffort ?? choice.defaultReasoningEffort;
    if (
      effort &&
      !choice.supportedReasoningEfforts.some((option) => option.reasoningEffort === effort)
    )
      throw new Error('This reasoning effort is not supported by the selected model.');
    if (this.state.model !== model) this.state.contextUsage = undefined;
    this.state.model = model;
    this.state.reasoningEffort = effort || undefined;
    this.publish();
  }

  /** Applies from the next turn; a request already waiting stays with the user. */
  async setAutoReview(on: boolean): Promise<void> {
    if (!(await this.reviewerAllowed(on)))
      throw new Error('Your organization’s Codex policy does not allow it.');
    this.autoReview = on;
  }

  /**
   * An organization's policy can rule a reviewer out. A conversation then starts with the one it
   * allows, but a turn that asks for the other is refused, or in older versions let through.
   */
  private async reviewerAllowed(on: boolean): Promise<boolean> {
    const read = this.rpc('configRequirements/read', {}).catch(() => undefined);
    const allowed = record(record(await read).requirements).allowedApprovalsReviewers;
    // Anything but the user is the automatic review, which older versions name otherwise.
    return !Array.isArray(allowed) || allowed.some((name) => (name !== 'user') === on);
  }

  /** Codex keeps the last reviewer it was given, across a resume too, so both answers are sent. */
  private reviewer(): RecordValue {
    if (this.autoReview === undefined) return {};
    return { approvalsReviewer: this.autoReview ? 'auto_review' : 'user' };
  }

  send(text: string, images: ChatImage[] = []): Promise<void> {
    return this.startTurn('turn/start', {
      ...(this.state.model ? { model: this.state.model } : {}),
      ...(this.state.reasoningEffort ? { effort: this.state.reasoningEffort } : {}),
      ...this.reviewer(),
      input: [
        { type: 'text', text },
        ...this.skillInput(text),
        ...images.map((image) => ({
          type: 'image',
          url: `data:${image.mediaType};base64,${image.data}`,
        })),
      ],
    });
  }

  runShell(command: string): Promise<void> {
    return this.startTurn('thread/shellCommand', { command });
  }

  private async startTurn(
    method: 'turn/start' | 'thread/shellCommand',
    params: RecordValue,
  ): Promise<void> {
    if (this.state.status !== 'ready')
      throw new Error('Wait for Codex to finish or stop the current response.');
    this.state.status = 'working';
    this.interruptRequested = false;
    this.stopAsked = false;
    this.refusals.clear();
    this.state.startedAt = Date.now();
    this.state.interrupted = false;
    this.state.plan = undefined;
    this.state.error = undefined;
    this.publish();
    try {
      const result = record(await this.rpc(method, { threadId: this.state.threadId, ...params }));
      // Shell commands acknowledge with {} and deliver their turn ID in turn/started.
      const id = string(record(result.turn).id);
      if (id && this.state.status === 'working') this.trackTurn(id);
    } catch (err) {
      if (!this.stopped) this.state.status = 'ready';
      this.state.error = err instanceof Error ? err.message : String(err);
      this.publish();
      throw err;
    }
  }

  private skillInput(text: string): { type: 'skill'; name: string; path: string }[] {
    const name = /^\$(\S+)(?:\s|$)/.exec(text)?.[1];
    const path = name ? this.skills.get(name) : undefined;
    return name && path ? [{ type: 'skill', name, path }] : [];
  }

  private trackTurn(id: string): void {
    this.turnId = id;
    if (this.interruptRequested)
      void this.interrupt().catch((err: unknown) => {
        this.state.error = err instanceof Error ? err.message : String(err);
        this.publish();
      });
  }

  async interrupt(): Promise<void> {
    if (this.state.status !== 'working') return;
    this.stopAsked = true;
    if (!this.turnId) {
      this.interruptRequested = true;
      return;
    }
    this.interruptRequested = false;
    await this.rpc('turn/interrupt', { threadId: this.state.threadId, turnId: this.turnId });
  }

  respond(id: string | number, { decision, answers, note }: ChatReply): void {
    const request = this.state.requests.find((r) => r.id === id);
    if (!request) throw new Error('This request is no longer pending.');
    // Codex requests never offer to be remembered, so an "always" can only reach here
    // from a stale card; answer the one ask rather than send the app-server a word it
    // does not know.
    const answer = decision === 'decline' ? 'decline' : 'accept';
    const result = this.elicitations.has(id)
      ? elicitationResult(decision)
      : request.kind === 'question'
        ? {
            answers: Object.fromEntries(
              (request.questions ?? []).map((q) => [q.id, { answers: [answers?.[q.id] ?? ''] }]),
            ),
          }
        : { decision: answer };
    this.write({ id, result });
    this.elicitations.delete(id);
    this.state.requests = this.state.requests.filter((r) => r.id !== id);
    this.publish();
    if (decision === 'decline' && note) void this.steer(note);
  }

  /**
   * Codex's approval answer has no room for words, so a decline's note joins the
   * running turn as user input, which the agent reads before its next step.
   */
  private async steer(text: string): Promise<void> {
    try {
      if (!this.turnId) throw new Error('The response has already finished.');
      await this.rpc('turn/steer', {
        threadId: this.state.threadId,
        expectedTurnId: this.turnId,
        input: [{ type: 'text', text }],
      });
    } catch (err) {
      // The turn can end on the decline before the note arrives; the note then
      // starts the next one, as if the user had sent it.
      // startTurn shows its own failure in the chat, so nothing is left to report.
      if (this.state.status === 'ready') return this.send(text).catch(() => undefined);
      this.state.error = `Codex did not get your note: ${err instanceof Error ? err.message : String(err)}`;
      this.publish();
    }
  }

  async release(): Promise<Pick<AgentChatState, 'threadId' | 'model' | 'reasoningEffort'>> {
    if (!['ready', 'closed'].includes(this.state.status) || this.state.requests.length)
      throw new Error(
        'Finish or stop the response and resolve pending requests before switching views.',
      );
    const session = {
      threadId: this.state.threadId,
      model: this.state.model,
      reasoningEffort: this.state.reasoningEffort,
    };
    await new Promise<void>((resolve, reject) => {
      if (typeof this.proc.exitCode === 'number' || typeof this.proc.signalCode === 'string') {
        resolve();
        return;
      }
      const closed = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        this.proc.removeListener('close', closed);
        reject(new Error('Codex has not stopped yet. Try switching again.'));
      }, 5000);
      this.proc.once('close', closed);
      this.stop();
    });
    return session;
  }

  stop(immediate = false): void {
    if (this.stopped) return;
    this.stopped = true;
    this.fail('Codex chat stopped.');
    // Own process group includes commands launched by the agent.
    const pid = this.proc.pid;
    const signalGroup = (signal: NodeJS.Signals) => {
      try {
        if (pid) process.kill(-pid, signal);
        else this.proc.kill(signal);
      } catch {
        /* The process group has already exited. */
      }
    };
    signalGroup('SIGTERM');
    // Electron exits well before a 2 s timer fires on quit, and an unref'd timer cannot
    // hold the loop open, so a group ignoring SIGTERM would outlive the app with no owner.
    if (immediate) {
      signalGroup('SIGKILL');
      return;
    }
    const hardKill = setTimeout(() => signalGroup('SIGKILL'), 2_000);
    hardKill.unref?.();
    this.proc.once('close', () => clearTimeout(hardKill));
  }

  private fail(message: string): void {
    if (this.state.status === 'closed') return;
    this.state.status = 'closed';
    this.state.error = message;
    this.state.requests = [];
    this.elicitations.clear();
    this.interruptActivities();
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error(message));
    }
    this.pending.clear();
    this.publish();
  }

  private write(message: unknown): void {
    if (this.state.status === 'closed') throw new Error('Codex chat is disconnected.');
    this.proc.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private rpc(method: string, params: RecordValue): Promise<unknown> {
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex timed out during ${method}.`));
        this.stop();
      }, 60_000);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.write({ id, method, params });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  private publish(): void {
    if (this.publishTimer) clearTimeout(this.publishTimer);
    this.publishTimer = undefined;
    this.changedItems.clear();
    this.sendState(this.state);
    for (const observer of this.observers) observer(this.state);
  }

  /** Coalesces streamed text; the renderer gets only the items that changed. */
  private schedulePatch(id: string): void {
    this.changedItems.add(id);
    this.publishTimer ??= setTimeout(() => {
      this.publishTimer = undefined;
      const patch = chatStatePatch(this.state, this.changedItems);
      this.changedItems.clear();
      this.sendState(patch);
      for (const observer of this.observers) observer(this.state);
    }, 50);
  }

  /** `at` is when the turn the item belongs to started, which dates the user's message. */
  private upsert(value: unknown, completed: boolean, at: number | undefined): void {
    const raw = record(value);
    const item = chatItem(raw, completed);
    const index = item ? this.state.items.findIndex((i) => i.id === item.id) : -1;
    const previous = this.state.items[index];
    if (item) {
      const sentAt = previous?.at ?? at;
      if ((item.kind === 'user' || item.kind === 'shell') && sentAt) item.at = sentAt;
      // On Stop, Codex replaces the command's output with an abort notice.
      if (item.kind === 'shell' && item.activity?.status === 'interrupted')
        item.text = previous?.text || item.text;
      const refusal = this.refusals.get(item.id);
      if (item.activity?.status === 'declined' && refusal)
        item.text ||= `Codex’s automatic review refused this: ${refusal}`;
      if (previous) this.state.items[index] = item;
      else this.state.items.push(item);
    }
    if (completed && raw.status !== 'inProgress') {
      const url =
        item?.kind === 'assistant' || item?.activity?.type === 'command'
          ? // The whole output first: the link may stand in the part the item leaves out.
            (lastPrintedPrUrl(string(raw.aggregatedOutput)) ??
            lastPrintedPrUrl(item.text || previous?.text || ''))
          : toolResultPrUrl(raw);
      if (url) this.state.printedPrUrl = url;
    }
  }

  private interruptActivities(): void {
    for (const item of this.state.items) {
      if (item.activity?.status === 'running')
        item.activity = { ...item.activity, status: 'interrupted' };
    }
  }

  private receive(message: RecordValue): void {
    if (this.stopped) return;
    const method = string(message.method);
    if (!method && typeof message.id === 'number') {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error)
        pending.reject(new Error(string(record(message.error).message) || 'Codex request failed.'));
      else pending.resolve(message.result);
      return;
    }
    const params = record(message.params);
    if (typeof message.id === 'string' || typeof message.id === 'number') {
      const id = message.id;
      if (
        method === 'item/commandExecution/requestApproval' ||
        method === 'item/fileChange/requestApproval'
      ) {
        const item = this.state.items.find((i) => i.id === params.itemId);
        this.state.requests.push({
          id,
          since: Date.now(),
          kind: 'approval',
          text:
            [
              string(params.reason),
              string(params.command) || item?.text,
              params.networkApprovalContext || params.additionalPermissions
                ? JSON.stringify(params.networkApprovalContext ?? params.additionalPermissions)
                : '',
              string(params.cwd),
              string(params.grantRoot),
            ]
              .filter(Boolean)
              .join('\n') || 'Allow these file changes?',
          diffs: item?.activity?.diffs,
          callId: string(params.itemId) || undefined,
        });
      } else if (method === 'item/tool/requestUserInput') {
        const questions = Array.isArray(params.questions) ? params.questions : [];
        this.state.requests.push({
          id,
          since: Date.now(),
          kind: 'question',
          text: 'Codex needs your input',
          questions: questions.map((value) => {
            const q = record(value);
            return {
              id: string(q.id),
              question: string(q.question),
              isSecret: q.isSecret === true,
              options: (Array.isArray(q.options) ? q.options : []).map((o) => ({
                label: string(record(o).label),
                description: string(record(o).description),
              })),
            };
          }),
        });
      } else if (method === 'mcpServer/elicitation/request') {
        const request = readElicitation(id, params);
        if (!request) {
          // Cancel rather than error: the MCP server gets a normal "user dismissed" answer.
          this.write({ id, result: { action: 'cancel' } });
          this.state.error = `Codex relayed an MCP request Parallel Code chat cannot show (${string(params.serverName) || 'unknown server'}); it was cancelled.`;
          this.publish();
          return;
        }
        this.elicitations.add(id);
        this.state.requests.push(request);
      } else {
        // Never leave an unsupported server request hanging or silently approve it.
        this.write({
          id,
          error: { code: -32601, message: 'This request is not supported by Parallel Code chat.' },
        });
        this.state.error = `Codex requested an unsupported interaction (${method}).`;
        this.publish();
        return;
      }
    } else if (method === 'serverRequest/resolved') {
      // Requests from child threads are shown too; resolve them by request ID
      // before filtering conversation-specific notifications.
      this.state.requests = this.state.requests.filter((r) => r.id !== params.requestId);
      this.elicitations.delete(params.requestId as string | number);
    } else if (params.threadId && params.threadId !== this.state.threadId) {
      // Notifications for another thread must not change this conversation's
      // transcript or make its working indicator start or stop.
      return;
    } else if (method === 'item/started' || method === 'item/completed') {
      this.upsert(params.item, method === 'item/completed', Date.now());
    } else if (method === 'item/autoApprovalReview/completed') {
      // It comes just before its step ends. Codex calls its shape unstable, so it only explains.
      const review = record(params.review);
      const reason = string(review.rationale);
      if (review.status !== 'approved' && reason)
        this.refusals.set(string(params.targetItemId), reason);
      return;
    } else if (
      method === 'item/agentMessage/delta' ||
      method === 'item/commandExecution/outputDelta'
    ) {
      const id = string(params.itemId);
      const reply = method === 'item/agentMessage/delta';
      let item = this.state.items.find((i) => i.id === id);
      if (!item) {
        item = { id, kind: reply ? 'assistant' : 'tool', text: '' };
        this.state.items.push(item);
      }
      const text = item.text + string(params.delta);
      item.text = reply ? text : keepOutputEnd(text);
      this.schedulePatch(id);
      return;
    } else if (method === 'thread/tokenUsage/updated') {
      if (params.threadId !== this.state.threadId) return;
      const total = record(record(params.tokenUsage).total);
      const { totalTokens, inputTokens, outputTokens } = total;
      if (
        typeof totalTokens !== 'number' ||
        !Number.isSafeInteger(totalTokens) ||
        totalTokens < 0 ||
        typeof inputTokens !== 'number' ||
        !Number.isSafeInteger(inputTokens) ||
        inputTokens < 0 ||
        typeof outputTokens !== 'number' ||
        !Number.isSafeInteger(outputTokens) ||
        outputTokens < 0
      )
        return;
      this.state.tokenUsage = { totalTokens, inputTokens, outputTokens, scope: 'conversation' };
      const usage = record(params.tokenUsage);
      this.state.contextUsage = readContextUsage(
        record(usage.last).totalTokens,
        usage.modelContextWindow,
      );
    } else if (method === 'turn/plan/updated') {
      this.state.plan = (Array.isArray(params.plan) ? params.plan : []).map((value) => {
        const entry = record(value);
        return {
          step: string(entry.step),
          status:
            entry.status === 'completed'
              ? 'completed'
              : entry.status === 'inProgress' || entry.status === 'in_progress'
                ? 'in_progress'
                : 'pending',
        };
      });
    } else if (method === 'turn/started') {
      this.state.status = 'working';
      this.trackTurn(string(record(params.turn).id));
    } else if (method === 'turn/completed') {
      const completedId = string(record(params.turn).id);
      if (this.turnId && completedId && completedId !== this.turnId) return;
      this.state.interrupted = record(params.turn).status === 'interrupted';
      markTurnTook(this.state.items, Date.now());
      this.interruptActivities();
      this.turnId = undefined;
      this.state.status = 'ready';
      this.state.requests = [];
      this.elicitations.clear();
      const error = record(record(params.turn).error);
      if (error.message) this.state.error = string(error.message);
      // Codex names no error when its review gives up on a turn, which leaves the work undone.
      const refusal = [...this.refusals.values()].pop();
      if (this.state.interrupted && !this.stopAsked && refusal)
        this.state.error = `Codex’s automatic review ended this turn after refusing several steps. The last reason it gave: ${refusal}`;
    } else if (method === 'skills/changed') {
      void this.loadSkills();
      return;
    } else if (method === 'error') {
      if (params.willRetry === true) return;
      this.state.error = string(record(params.error).message) || 'Codex encountered an error.';
    } else return;
    this.publish();
  }
}
