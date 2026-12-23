import { PROJECT_CHAT_GUARD_MATCHER } from './project-chat-guard.js';

/**
 * Builds the `--settings` JSON handed to every Claude Code launch. Hooks from
 * a `--settings` file merge with the user's own hooks rather than replacing
 * them, so this never touches `~/.claude/settings.json`.
 */

/** Hook wall-clock budget. The script answers in milliseconds; this only caps a wedged curl. */
export const HOOK_TIMEOUT_SECONDS = 10;

/** Events that carry a `tool_name` and therefore need a matcher. */
const TOOL_EVENTS = ['PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest'];
const TURN_EVENTS = ['SessionStart', 'UserPromptSubmit', 'Stop', 'StopFailure'];
// Not status on their own: they tell a lead turn's end from a sub-agent still running.
const SUBAGENT_EVENTS = ['SubagentStart', 'SubagentStop'];
// idle_prompt is a turn boundary signal; the rest all mean "blocked on the human".
const NOTIFICATION_MATCHER =
  'permission_prompt|idle_prompt|agent_needs_input|elicitation_dialog|elicitation_url_dialog';

interface CommandHook {
  type: 'command';
  command: string;
  timeout: number;
}

interface HookGroup {
  matcher?: string;
  hooks: CommandHook[];
}

/** The `statusLine` setting; the keys other than `command` are the user's and pass through. */
export interface StatusLineSetting {
  type: 'command';
  command: string;
  padding?: number;
  refreshInterval?: number;
  hideVimModeIndicator?: boolean;
}

export interface ClaudeHookSettings {
  hooks: Record<string, HookGroup[]>;
  statusLine?: StatusLineSetting;
}

function commandHook(scriptPath: string): CommandHook {
  return {
    type: 'command',
    command: `/bin/sh ${shellQuote(scriptPath)}`,
    timeout: HOOK_TIMEOUT_SECONDS,
  };
}

/** Quote for `/bin/sh` so a userData path with spaces survives. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * The app's status line, running the user's own one (if any) after it. A
 * `--settings` file replaces the user's `statusLine` outright, display options
 * and all, so those are carried over with the command.
 */
export function buildStatusLineSetting(
  scriptPath: string,
  user: StatusLineSetting | null,
): StatusLineSetting {
  const script = `/bin/sh ${shellQuote(scriptPath)}`;
  if (!user) return { type: 'command', command: script };
  return { ...user, command: `${script} ${shellQuote(user.command)}` };
}

export function buildClaudeHookSettings(
  hookScriptPath: string,
  guardScriptPath: string,
  statusLine?: StatusLineSetting,
): ClaudeHookSettings {
  const hook = commandHook(hookScriptPath);
  const hooks: Record<string, HookGroup[]> = {};
  for (const event of [...TURN_EVENTS, ...SUBAGENT_EVENTS]) hooks[event] = [{ hooks: [hook] }];
  for (const event of TOOL_EVENTS) hooks[event] = [{ matcher: '*', hooks: [hook] }];
  // Every launch gets the guard; it refuses edits only in Project chat's session.
  hooks.PreToolUse.push({
    matcher: PROJECT_CHAT_GUARD_MATCHER,
    hooks: [commandHook(guardScriptPath)],
  });
  hooks.Notification = [{ matcher: NOTIFICATION_MATCHER, hooks: [hook] }];
  return statusLine ? { hooks, statusLine } : { hooks };
}
