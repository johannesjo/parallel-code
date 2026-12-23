/** Readable renderings of agent traffic: the chat view shows prose, not protocol. */
import type { PermissionUpdate } from '@anthropic-ai/claude-agent-sdk';

const string = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Arguments that read as a headline, in the order a person would look for them. */
const HEADLINE_KEYS = ['command', 'file_path', 'path', 'pattern', 'url', 'description', 'prompt'];
const HEADLINE_LENGTH = 200;

/**
 * One line naming what a tool call does, such as `Bash: npm test`. A tool whose
 * arguments carry no headline is named on its own; the raw arguments stay available
 * separately for anyone who wants them.
 *
 * What it leaves out, it says it left out: this line heads an approval card, and a
 * summary that reads like the whole call would have the user approve the part they
 * cannot see.
 */
export function describeToolCall(tool: string, input: Record<string, unknown>): string {
  const key = HEADLINE_KEYS.find((key) => string(input[key]).trim());
  const [first = '', ...rest] = key ? string(input[key]).trim().split('\n') : [];
  if (!first) return tool;
  const dropped = rest.filter((line) => line.trim()).length;
  const short =
    first.length > HEADLINE_LENGTH ? `${first.slice(0, HEADLINE_LENGTH).trim()}…` : first;
  const more = dropped ? ` … (+${dropped} more ${dropped === 1 ? 'line' : 'lines'})` : '';
  return `${tool}: ${short}${more}`;
}

/** What an edit's diff shows of its call. */
const DIFFED = new Set(['file_path', 'content', 'old_string', 'new_string', 'edits']);
/** What a shell call says about its command without changing what that does. */
const SHELL_ASIDES = new Set(['description', 'timeout']);

/** Whether an approval card with this text, and a diff or not, leaves out part of the call. */
export function leavesOutArguments(
  tool: string,
  input: Record<string, unknown>,
  shown: { text: string; diff: boolean },
): boolean {
  return Object.entries(input).some(([key, value]) => {
    // An option that is off asks for nothing.
    if (value === false || value === null || value === undefined) return false;
    if ((shown.diff && DIFFED.has(key)) || (tool === 'Bash' && SHELL_ASIDES.has(key))) return false;
    return typeof value !== 'string' || !shown.text.includes(value);
  });
}

/**
 * The whole call: the tool and its arguments as JSON or, once one spans several lines,
 * written out. As JSON a script would be one long line, which nobody can check. Its lines
 * are indented so that none reads as another argument.
 */
export function callDetails(tool: string, input: Record<string, unknown>): string {
  const entries = Object.entries(input);
  const isBlock = (value: unknown): value is string =>
    typeof value === 'string' && value.includes('\n');
  if (!entries.some(([, value]) => isBlock(value)))
    return `${tool}\n${JSON.stringify(input, null, 2)}`;
  const lines = entries.map(([key, value]) =>
    isBlock(value)
      ? `${key}:\n${value.replace(/^/gm, '  ')}`
      : `${key}: ${JSON.stringify(value, null, 2)}`,
  );
  return [tool, ...lines].join('\n');
}

const DESTINATIONS: Record<PermissionUpdate['destination'], string> = {
  userSettings: 'your user settings',
  projectSettings: 'this project’s settings',
  localSettings: 'this checkout’s local settings',
  session: 'this session',
  cliArg: 'this session',
};
const RULE_VERBS = { allow: 'allow', deny: 'deny', ask: 'ask about' };
const ruleText = (rules: { toolName: string; ruleContent?: string }[]): string =>
  rules
    .map((rule) => (rule.ruleContent ? `${rule.toolName}(${rule.ruleContent})` : rule.toolName))
    .join(', ');

/**
 * What approving for good would actually change. The agent's suggestion can reach
 * past this one call — into a settings file that outlives the session, or into a
 * permission mode covering every later call — so the card has to say which.
 */
export function describePermissionUpdates(updates: PermissionUpdate[]): string {
  return updates
    .map((update) => {
      const where = DESTINATIONS[update.destination];
      if (update.type === 'setMode') return `switch to ${update.mode} for ${where}`;
      if (update.type === 'addDirectories')
        return `add ${update.directories.join(', ')} to ${where}`;
      if (update.type === 'removeDirectories')
        return `remove ${update.directories.join(', ')} from ${where}`;
      const verb = RULE_VERBS[update.behavior];
      return update.type === 'removeRules'
        ? `drop the ${verb} rule for ${ruleText(update.rules)} in ${where}`
        : `always ${verb} ${ruleText(update.rules)} in ${where}`;
    })
    .join('; ');
}

const REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>/g;
const NOTIFICATION = /<task-notification>[\s\S]*?<\/task-notification>/g;
const tag = (block: string, name: string): string =>
  new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(block)?.[1]?.trim() ?? '';
// A slash command run in the session leaves three user turns behind: a caveat for
// the model, the command itself, and whatever it printed.
const LOCAL_COMMAND =
  /<local-command-(?:caveat|stdout|stderr)>[\s\S]*?<\/local-command-(?:caveat|stdout|stderr)>/g;

/**
 * The part of a user turn the user would recognise as theirs. The CLI injects
 * machine-readable blocks alongside it: reminders nobody typed, and background-task
 * notifications, which `taskNotifications` reads separately.
 */
export function visibleUserText(text: string): string {
  const visible = text.replace(REMINDER, '').replace(LOCAL_COMMAND, '').replace(NOTIFICATION, '');
  if (visible.includes('<command-name>'))
    return `${tag(visible, 'command-name')} ${tag(visible, 'command-args')}`.trim();
  return visible.trim();
}

interface TaskNotification {
  summary: string;
  status: 'completed' | 'failed' | 'interrupted';
}

/**
 * The background tasks a user turn reports on, such as a sub-agent that finished.
 * The CLI delivers them as user turns, but the user did not write them.
 */
export function taskNotifications(text: string): TaskNotification[] {
  const visible = text.replace(REMINDER, '').replace(LOCAL_COMMAND, '');
  return (visible.match(NOTIFICATION) ?? []).flatMap((block) => {
    const status = tag(block, 'status');
    const summary = tag(block, 'summary');
    if (!summary && !status) return [];
    return {
      summary: summary || `Background task ${status}`,
      status:
        status === 'failed'
          ? 'failed'
          : status === 'stopped' || status === 'killed'
            ? 'interrupted'
            : 'completed',
    };
  });
}

// How Chat ends stderr for a command that did not succeed; see shell-command.ts.
const SHELL_STATUS = /\n?(?:Exit code (\d+|unknown)|(Stopped by the user\.))$/;

/**
 * A `!` command the user ran, as the CLI records it: the terminal writes the
 * command and its output as two user turns, Chat writes both in one. Undefined
 * for any other turn.
 */
export function shellTurn(
  text: string,
):
  | { command?: string; output: string; exitCode?: number; failed?: boolean; stopped?: boolean }
  | undefined {
  const trimmed = text.trim();
  if (!trimmed.startsWith('<bash-input>') && !trimmed.startsWith('<bash-stdout>')) return undefined;
  const stderr = tag(text, 'bash-stderr');
  const status = SHELL_STATUS.exec(stderr);
  const output = [tag(text, 'bash-stdout'), stderr.replace(SHELL_STATUS, '')]
    .filter(Boolean)
    .join('\n');
  return {
    ...(trimmed.startsWith('<bash-input>') ? { command: tag(text, 'bash-input') } : {}),
    output,
    ...(status?.[1] ? { failed: true } : {}),
    ...(status?.[1] && status[1] !== 'unknown' ? { exitCode: Number(status[1]) } : {}),
    ...(status?.[2] ? { stopped: true } : {}),
  };
}

/** What a slash command printed, which the CLI records as a user turn. */
export function localCommandOutput(text: string): string {
  return [tag(text, 'local-command-stdout'), tag(text, 'local-command-stderr')]
    .filter(Boolean)
    .join('\n');
}

/**
 * The refusal Claude Code itself sends when the user declines a tool and says what to
 * do instead. Reusing its words keeps Claude's reply the same as in the terminal, and
 * lets a transcript show the user's note whichever of the two declined.
 */
const DECLINE_WITH_NOTE =
  "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). To tell you how to proceed, the user said:\n";

export function declineWithNote(note: string): string {
  return DECLINE_WITH_NOTE + note;
}

/** The user's words in a refusal from `declineWithNote`, or '' for any other tool result. */
export function declinedNote(output: string): string {
  return output.startsWith(DECLINE_WITH_NOTE) ? output.slice(DECLINE_WITH_NOTE.length).trim() : '';
}
