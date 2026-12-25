import path from 'node:path';
import { HOOK_ENV_TASK_ID } from './hook-script.js';
import { KANBAN_AGENT_PREFIX, isKanbanAgentTaskId } from '../shared/project-page-agents.js';

/**
 * Project chat runs in the project's main checkout, so it must not change code there:
 * code changes go to tasks with their own worktrees. Its board, KANBAN.md in the project
 * root, is the one file it edits itself. Nor does it do real work in the chat: it may not
 * start a native sub-agent, and in the chat view a turn's investigation tools (reads,
 * searches, shell commands) run out after a few calls, so that it hands the work to a task.
 *
 * shortcut: the turn budget is kept only in the chat view, where the app runs the hook in
 * process; the terminal guard is a stateless script. A shell command can still
 * write files, and the terminal guard is skipped wherever the app's hook settings are: in
 * Docker, for another agent (Codex, Gemini) or a wrapper command, when the user passes their
 * own --settings, or when the hook server failed to start. The server instructions are the
 * only guard there. Upgrade path: run Project
 * chat's shell in a read-only sandbox, and add Codex's own hook.
 */

/** Claude Code tools that write files. */
const EDIT_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'];
/** The tools that start a native sub-agent; older Claude Code versions name it Task. */
const SUBAGENT_TOOLS = ['Agent', 'Task'];
/** Tools that read or run things in the checkout: the start of real work when repeated. */
const INVESTIGATION_TOOLS = ['Read', 'Grep', 'Glob', 'LS', 'Bash', 'BashOutput'];

/** The guard's tools; the matcher is a regex over the tool name. */
export const PROJECT_CHAT_GUARD_MATCHER = [...EDIT_TOOLS, ...SUBAGENT_TOOLS].join('|');
/** The chat view's guard also counts investigation tools toward the turn's budget. */
export const PROJECT_CHAT_CHAT_GUARD_MATCHER = [
  ...EDIT_TOOLS,
  ...SUBAGENT_TOOLS,
  ...INVESTIGATION_TOOLS,
].join('|');

/** How the refusals tell Project chat to hand work over. */
const HAND_OFF =
  "Check list_created_tasks for overlap, then call create_task now with relation 'independent' " +
  'and full context in its prompt: what the user asked, what you learned so far, and what done looks like.';

export const PROJECT_CHAT_EDIT_REFUSAL =
  'Project chat may not change files in the project checkout; only KANBAN.md is allowed. ' +
  'Hand this change to a task with create_task, or ask the user to start one.';

export const PROJECT_CHAT_SUBAGENT_REFUSAL =
  'Project chat does not run sub-agents: work that needs one is real work for a task. ' + HAND_OFF;

/**
 * Investigation tool calls Project chat may make in one turn: enough to check the board, a
 * file or a task's output for a quick answer, too few for a code review or a debugging run.
 */
export const PROJECT_CHAT_TURN_BUDGET = 6;

export const PROJECT_CHAT_BUDGET_REFUSAL =
  'This is no longer a quick question: reading on, running commands or tests here is real ' +
  'work for a task. Stop investigating in Project chat. ' +
  HAND_OFF;

const BOARD_FILE = 'KANBAN.md';

/** Why Project chat may not run this tool call at all, or null when the guard lets it through. */
export function projectChatToolRefusal(
  taskId: string | undefined,
  toolName: string,
  input: unknown,
  projectRoot: string,
): string | null {
  if (!isKanbanAgentTaskId(taskId ?? null)) return null;
  if (SUBAGENT_TOOLS.includes(toolName)) return PROJECT_CHAT_SUBAGENT_REFUSAL;
  if (EDIT_TOOLS.includes(toolName)) return projectChatEditRefusal(taskId, input, projectRoot);
  return null;
}

/**
 * Counts Project chat's investigation tool calls in a turn and refuses them past
 * PROJECT_CHAT_TURN_BUDGET. Reading the board is free. Call reset when a turn starts.
 */
export function createProjectChatTurnBudget(taskId: string | undefined, projectRoot: string) {
  let used = 0;
  let refused = 0;
  const board = path.resolve(projectRoot, BOARD_FILE);
  return {
    /** Starts a new turn; returns what the last one used and was refused, to tune the budget. */
    reset(): { used: number; refused: number } {
      const last = { used, refused };
      used = 0;
      refused = 0;
      return last;
    },
    /** Why this call is refused, or null; a call it lets through counts. */
    refusal(toolName: string, input: unknown): string | null {
      if (!isKanbanAgentTaskId(taskId ?? null) || !INVESTIGATION_TOOLS.includes(toolName))
        return null;
      const file =
        typeof input === 'object' && input !== null && 'file_path' in input
          ? input.file_path
          : undefined;
      if (toolName === 'Read' && typeof file === 'string' && path.isAbsolute(file))
        if (path.resolve(file) === board) return null;
      if (used >= PROJECT_CHAT_TURN_BUDGET) {
        refused += 1;
        return PROJECT_CHAT_BUDGET_REFUSAL;
      }
      used += 1;
      return null;
    },
  };
}

/** Why Project chat may not run this tool call, or null when it may. */
export function projectChatEditRefusal(
  taskId: string | undefined,
  input: unknown,
  projectRoot: string,
): string | null {
  if (!isKanbanAgentTaskId(taskId ?? null)) return null;
  const fields = typeof input === 'object' && input !== null ? input : {};
  const target =
    'file_path' in fields
      ? fields.file_path
      : 'notebook_path' in fields
        ? fields.notebook_path
        : '';
  if (typeof target !== 'string' || !path.isAbsolute(target)) return PROJECT_CHAT_EDIT_REFUSAL;
  // Resolve both sides so a drive-less root matches on Windows, where resolve adds the drive.
  const board = path.resolve(projectRoot, BOARD_FILE);
  return path.resolve(target) === board ? null : PROJECT_CHAT_EDIT_REFUSAL;
}

/**
 * The PreToolUse hook Claude Code runs for terminal sessions. It lets every session but
 * Project chat through at once, and refuses (exit 2, reason on stderr) Project chat's
 * sub-agents and any edit by it that does not name KANBAN.md in CLAUDE_PROJECT_DIR. Unlike
 * the status hook it fails closed: a payload it cannot read, or one naming a path key more than once (so it cannot
 * tell which one the tool uses), is refused. The path is compared as JSON-escaped text
 * with only `\\` unescaped, so anything unusual in it is refused rather than misread.
 */
export function buildProjectChatGuardScript(): string {
  const extract = (key: string) =>
    `sed -n -E 's/.*"${key}"[[:space:]]*:[[:space:]]*"(([^"\\\\]|\\\\.)*)".*/\\1/p' | sed 's/\\\\\\\\/\\\\/g'`;
  return `#!/bin/sh
# Parallel Code: Project chat may edit only KANBAN.md and runs no sub-agents; work goes to tasks.
case "\${${HOOK_ENV_TASK_ID}-}" in
  ${KANBAN_AGENT_PREFIX}*) ;;
  *) cat >/dev/null; exit 0 ;;
esac
payload=$(tr '\\n' ' ')
if printf '%s' "$payload" | grep -q -E '"tool_name"[[:space:]]*:[[:space:]]*"(${SUBAGENT_TOOLS.join('|')})"'; then
  printf '%s\\n' "${PROJECT_CHAT_SUBAGENT_REFUSAL}" >&2
  exit 2
fi
keys=$(printf '%s' "$payload" | grep -o -E '"(file_path|notebook_path)"[[:space:]]*:' | wc -l)
[ "$keys" -eq 1 ] || { printf '%s\\n' '${PROJECT_CHAT_EDIT_REFUSAL}' >&2; exit 2; }
file=$(printf '%s' "$payload" | ${extract('file_path')})
[ -n "$file" ] || file=$(printf '%s' "$payload" | ${extract('notebook_path')})
root="\${CLAUDE_PROJECT_DIR-}"
if [ -n "$root" ] && [ -n "$file" ]; then
  [ "$file" = "$root/${BOARD_FILE}" ] && exit 0
  [ "$file" = "$root\\\\${BOARD_FILE}" ] && exit 0
fi
printf '%s\\n' '${PROJECT_CHAT_EDIT_REFUSAL}' >&2
exit 2
`;
}
