import type { AgentDef } from '../ipc/types';
import type { Task } from '../store/types';
import {
  missingSkipArgs,
  resolveSkipPermissionsArgs,
  stripPermissionBypassArgs,
} from '../../electron/shared/skip-permissions';
import { newSessionArgs, resumeSessionArgs } from '../../electron/shared/session-resume';
import { isHiddenAgentTaskId } from '../documents/task-id';
import { stripAnsi } from '../../electron/shared/prompt-detect';
import { extraFolderArgs } from './extra-folders';

export function isCodexCommand(command: string | undefined): boolean {
  return command?.split('/').pop()?.includes('codex') === true;
}

function isAntigravityCommand(command: string): boolean {
  return command.split('/').pop() === 'agy';
}

function isCopilotCommand(command: string): boolean {
  return command.split('/').pop() === 'copilot';
}

/**
 * Output that means "the session I was told to resume is not there", which the
 * exit handler turns into one silent retry from a fresh session.
 *
 * Both Claude strings are quoted from the installed CLI: the first is what
 * `--continue` says when the directory has no history, the second what
 * `--resume <id>` says for an id that is gone. The second matters now that
 * panes carry an explicit id — a pruned `~/.claude/projects`, a changed
 * `CLAUDE_CONFIG_DIR` or a session the agent never got round to writing would
 * otherwise wedge the pane at "Process exited" on every single launch.
 *
 * No Codex entry: its stale-id message is not verified here, and a wrong
 * pattern either never fires or fires on healthy output and discards a live
 * session. A missing pattern only costs the automatic retry.
 */
const RESUME_FAILURE_PATTERNS: Record<string, string[]> = {
  claude: ['No conversation found to continue', 'No conversation found with session ID'],
};

export function isResumeArgsFailure(command: string, lastOutput: string[]): boolean {
  const base = command.split('/').pop() ?? command;
  const patterns = RESUME_FAILURE_PATTERNS[base];
  if (!patterns || lastOutput.length === 0) return false;
  // When the message is wider than the pane, Claude wraps it and draws its
  // spaces as cursor-column moves (ESC [ n G), so compare words, not raw bytes.
  // eslint-disable-next-line no-control-regex
  const text = stripAnsi(lastOutput.join('\n').replace(/\x1b\[\d*G/g, ' ')).replace(/\s+/g, ' ');
  return patterns.some((pattern) => text.includes(pattern));
}

function legacyMcpConfigArgs(command: string, mcpConfigPath: string | undefined): string[] {
  // Codex and Antigravity have no `--mcp-config` flag; passing it would break launch.
  if (!mcpConfigPath || isCodexCommand(command) || isAntigravityCommand(command)) return [];
  // Copilot has no `--mcp-config` flag either — it exits with "unknown option" (#146).
  // Use its `--additional-mcp-config <@file>` flag, which takes the same config shape.
  if (isCopilotCommand(command)) return ['--additional-mcp-config', `@${mcpConfigPath}`];
  return ['--mcp-config', mcpConfigPath];
}

/** The session-id flags for this launch, or null when the CLI has none or this
 *  pane has no id yet. Naming the session supersedes every positional rule
 *  below it, including the document-workspace picker — both exist only because
 *  "the latest session here" can belong to another terminal. */
function explicitSessionArgs(
  agentDef: AgentDef,
  resumed: boolean,
  sessionId: string | undefined,
): string[] | null {
  if (!sessionId) return null;
  const sessionArgs = resumed
    ? resumeSessionArgs(agentDef.command, sessionId)
    : newSessionArgs(agentDef.command, sessionId);
  if (!sessionArgs) return null;

  const configured = resumed && agentDef.resume_args?.length ? agentDef.resume_args : agentDef.args;
  // Keep the configured model, permissions and other options. Only the
  // selectors that would compete with this pane's session are replaced.
  const remaining: string[] = [];
  const codex = isCodexCommand(agentDef.command);
  const resumeIndex = codex ? configured.indexOf('resume') : -1;
  for (let i = 0; i < configured.length; i++) {
    const arg = configured[i];
    if (arg === '--') {
      remaining.push(...configured.slice(i));
      break;
    }
    if (codex) {
      if (arg === '--last') continue;
      if (i === resumeIndex) {
        if (configured[i + 1] && !configured[i + 1].startsWith('-')) i++;
        continue;
      }
    } else {
      if (arg === '--continue' || arg === '-c') continue;
      if (/^--(?:resume|session-id)=/.test(arg)) continue;
      if (arg === '--resume' || arg === '-r' || arg === '--session-id') {
        if (configured[i + 1] && !configured[i + 1].startsWith('-')) i++;
        continue;
      }
    }
    remaining.push(arg);
  }
  return [...sessionArgs, ...remaining];
}

type AgentLaunchTask = Pick<Task, 'skipPermissions' | 'mcpConfigPath' | 'mcpLaunchArgs'> &
  Partial<
    Pick<
      Task,
      | 'id'
      | 'coordinatedBy'
      | 'extraFolders'
      | 'codexAutoReview'
      | 'agentIds'
      | 'codexChatThreadId'
      | 'codexChatHandoff'
      | 'claudeChatSessionId'
      | 'teleport'
    >
  >;

/** `--teleport [id]` for the first fresh launch of a task created from a Claude
 *  web session link, or from the sessions list (no id: the CLI's picker). The
 *  pane has no PC-assigned session id then (see initTaskInStore), so a later
 *  resume falls back to `--continue`, which in a fresh worktree is the
 *  teleported conversation; a fresh restart mints an id and starts a new
 *  session instead of teleporting twice. */
function teleportArgs(
  agentDef: AgentDef,
  task: AgentLaunchTask,
  launch: { resumed: boolean; agentId?: string; sessionId?: string },
): string[] | null {
  const teleport = task.teleport;
  if (!teleport || launch.resumed || launch.sessionId) return null;
  if (launch.agentId !== task.agentIds?.[0]) return null;
  if (agentDef.command.split('/').pop() !== 'claude') return null;
  const id = teleport.sessionId ? [teleport.sessionId] : [];
  return ['--teleport', ...id, ...agentDef.args];
}

function positionalAgentArgs(
  agentDef: AgentDef,
  task: AgentLaunchTask,
  resumed: boolean,
): string[] {
  let args = resumed && agentDef.resume_args?.length ? agentDef.resume_args : agentDef.args;
  // A task's separate chat may now be the newest conversation. Let the user
  // choose the terminal conversation instead of resuming the chat by accident.
  // Without a chat, "latest" stays the default: a picker on every pane that
  // has no saved session id would block restoring older tasks after restart.
  if (
    resumed &&
    task.codexChatThreadId &&
    isCodexCommand(agentDef.command) &&
    args.join(' ') === 'resume --last'
  ) {
    args = ['resume'];
  }
  if (
    resumed &&
    task.claudeChatSessionId &&
    agentDef.command.split('/').pop() === 'claude' &&
    args.join(' ') === '--continue'
  ) {
    args = ['--resume'];
  }
  if (resumed && isHiddenAgentTaskId(task.id ?? null)) {
    // Hidden agents share the project checkout. "Latest" may belong to another
    // terminal: use a picker, without rewriting explicit IDs or custom flags.
    const command = agentDef.command.split('/').pop();
    const resume = args.join(' ');
    if (isCodexCommand(agentDef.command) && resume === 'resume --last') args = ['resume'];
    if ((command === 'claude' || command === 'copilot') && resume === '--continue') {
      args = ['--resume'];
    }
    // These defaults have no verified CLI picker. A fresh session is safer
    // than silently continuing a different conversation; manual resume remains.
    if (
      (command === 'gemini' && resume === '--resume latest') ||
      (command === 'agy' && resume === '-c')
    ) {
      args = agentDef.args;
    }
  }
  return args;
}

/** The def a task launches with: a sub-task's configured args lose the permission
 *  bypass flags its coordinator did not propagate. Checked at launch because editing
 *  a custom agent writes its args back to the defs of existing sub-tasks. Flags the
 *  user typed into the pane (`extra_args`) stay. */
function launchDef(agentDef: AgentDef, task: AgentLaunchTask): AgentDef {
  if (!task.coordinatedBy || task.skipPermissions) return agentDef;
  const strip = (args: string[]) =>
    stripPermissionBypassArgs(agentDef.command, args, agentDef.skip_permissions_args);
  return {
    ...agentDef,
    args: strip(agentDef.args),
    // A def restored from an older profile can lack them.
    resume_args: strip(agentDef.resume_args ?? []),
  };
}

/**
 * Full argument list for a task's agent launch.
 *
 * `sessionId` names the conversation this pane owns, when the CLI supports it
 * (see session-resume.ts). Without one, resume stays positional ("the most
 * recent session in this directory"); Codex and Claude switch to their pickers
 * only where "latest" is ambiguous: a separate chat or a hidden agent.
 *
 * Codex calls `-c` deprecated, but its terminal UI has no other way in for these
 * settings: docs/codex-config-flag.md.
 */
export function buildTaskAgentArgs(
  configuredDef: AgentDef,
  task: AgentLaunchTask,
  resumed: boolean,
  agentId?: string,
  sessionId?: string,
): string[] {
  const agentDef = launchDef(configuredDef, task);
  let args =
    teleportArgs(agentDef, task, { resumed, agentId, sessionId }) ??
    explicitSessionArgs(agentDef, resumed, sessionId) ??
    positionalAgentArgs(agentDef, task, resumed);
  const session = task.codexChatHandoff;
  if (
    resumed &&
    agentId &&
    agentId === task.agentIds?.[0] &&
    session?.threadId &&
    isCodexCommand(agentDef.command)
  ) {
    args = [
      'resume',
      session.threadId,
      ...(session.model ? ['--model', session.model] : []),
      ...(session.reasoningEffort
        ? ['-c', `model_reasoning_effort=${JSON.stringify(session.reasoningEffort)}`]
        : []),
    ];
  }
  const paneFlags = agentDef.extra_args ?? [];
  // A model typed for the pane wins. Claude takes the last one; Codex refuses to start with two.
  if (isCodexCommand(agentDef.command) && modelInArgs(paneFlags)) {
    args = args.filter((_, index) => !isModelArg(args, index));
  }
  const ownArgs = [...args, ...paneFlags];
  return [
    ...ownArgs,
    ...extraFolderArgs(agentDef.command, task.extraFolders),
    // On resume too: a session keeps the reviewer it had.
    ...(task.codexAutoReview !== undefined && isCodexCommand(agentDef.command)
      ? ['-c', `approvals_reviewer="${task.codexAutoReview ? 'auto_review' : 'user'}"`]
      : []),
    // Resolved, not read straight off the def: a def restored from an older
    // profile or synthesised from a bare command carries no skip args, and
    // reading the field directly downgrades an explicit opt-in to a launch
    // that prompts on every tool call.
    ...(task.skipPermissions
      ? missingSkipArgs(agentDef.command, ownArgs, resolveSkipPermissionsArgs(agentDef))
      : []),
    ...(task.mcpLaunchArgs ?? legacyMcpConfigArgs(agentDef.command, task.mcpConfigPath)),
  ];
}

const MODEL_FLAGS = ['--model', '-m'];

/** Whether `args[index]` is part of a model flag (`--model x`, `-m x`, `--model=x`). */
export function isModelArg(args: readonly string[], index: number): boolean {
  const arg = args[index];
  return (
    MODEL_FLAGS.includes(arg) ||
    MODEL_FLAGS.includes(args[index - 1] ?? '') ||
    /^(?:--model|-m)=/.test(arg)
  );
}

/** Whether `args[index]` sets a reasoning level: Claude's `--effort`, Codex's config key. */
export function isEffortArg(args: readonly string[], index: number): boolean {
  const arg = args[index];
  const prev = args[index - 1] ?? '';
  const isConfig = (flag: string) => flag === '-c' || flag === '--config';
  const isEffortKey = (value = '') => value.startsWith('model_reasoning_effort=');
  return (
    arg === '--effort' ||
    prev === '--effort' ||
    arg.startsWith('--effort=') ||
    (isConfig(arg) && isEffortKey(args[index + 1])) ||
    (isConfig(prev) && isEffortKey(arg))
  );
}

/** Claude Code and Codex take a model and reasoning level; other agents keep their own args. */
export function modelProvider(agent: AgentDef): 'claude' | 'codex' | undefined {
  const name = agent.command.split('/').pop();
  return name === 'claude' || name === 'codex' ? name : undefined;
}

/** The model a launch's own args set, if any; the last flag wins, as in the CLIs. */
export function modelInArgs(args: readonly string[]): string {
  let model = '';
  args.forEach((arg, index) => {
    if (MODEL_FLAGS.includes(args[index - 1] ?? '')) model = arg;
    else model = /^(?:--model|-m)=(.+)$/.exec(arg)?.[1] ?? model;
  });
  return model;
}

/** The reasoning level a launch's own args set: Claude's flag or Codex's config key. */
export function effortInArgs(args: readonly string[]): string {
  let effort = '';
  args.forEach((arg, index) => {
    const prev = args[index - 1] ?? '';
    const key = /^model_reasoning_effort="?([^"]*)"?$/.exec(arg)?.[1];
    if (prev === '--effort') effort = arg;
    else if (arg.startsWith('--effort=')) effort = arg.slice('--effort='.length);
    else if ((prev === '-c' || prev === '--config') && key !== undefined) effort = key;
  });
  return effort;
}

/** Recognize the built-in picker launches without interpreting custom CLI options. */
export function taskAgentOpensSessionPicker(
  ...launch: Parameters<typeof buildTaskAgentArgs>
): boolean {
  const [agentDef, , resumed] = launch;
  if (!resumed) return false;
  const selector = isCodexCommand(agentDef.command)
    ? 'resume'
    : agentDef.command.split('/').pop() === 'claude'
      ? '--resume'
      : undefined;
  const configuredArgs = agentDef.resume_args?.length ? agentDef.resume_args : agentDef.args;
  // Reviewer model and reasoning overrides do not change whether the resume command opens a picker.
  const configured = configuredArgs
    .filter((_, index) => !isModelArg(configuredArgs, index) && !isEffortArg(configuredArgs, index))
    .join(' ');
  if (
    !selector ||
    (configured !== selector &&
      configured !== (selector === 'resume' ? 'resume --last' : '--continue'))
  ) {
    return false;
  }
  const args = buildTaskAgentArgs(...launch);
  return args[0] === selector && args[1] !== '--last' && (!args[1] || args[1].startsWith('-'));
}
