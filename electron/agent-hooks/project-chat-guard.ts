import path from 'node:path';
import { HOOK_ENV_TASK_ID } from './hook-script.js';
import { KANBAN_AGENT_PREFIX, isKanbanAgentTaskId } from '../shared/project-page-agents.js';

/**
 * Project chat runs in the project's main checkout, so it must not change code there:
 * code changes go to tasks with their own worktrees. Its board, KANBAN.md in the project
 * root, is the one file it edits itself.
 *
 * shortcut: only Claude Code's file-editing tools are refused. A shell command can still
 * write files, and the terminal guard is skipped wherever the app's hook settings are: in
 * Docker, for another agent (Codex, Gemini) or a wrapper command, when the user passes their
 * own --settings, or when the hook server failed to start. The server instructions are the
 * only guard there. Upgrade path: run Project
 * chat's shell in a read-only sandbox, and add Codex's own hook.
 */

/** Claude Code tools that write files; the matcher is a regex over the tool name. */
export const PROJECT_CHAT_GUARD_MATCHER = 'Edit|Write|MultiEdit|NotebookEdit';

export const PROJECT_CHAT_EDIT_REFUSAL =
  'Project chat may not change files in the project checkout; only KANBAN.md is allowed. ' +
  'Hand this change to a task with create_task, or ask the user to start one.';

const BOARD_FILE = 'KANBAN.md';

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
 * Project chat through at once, and refuses (exit 2, reason on stderr) any edit by Project
 * chat that does not name KANBAN.md in CLAUDE_PROJECT_DIR. Unlike the status hook it fails
 * closed: a payload it cannot read, or one naming a path key more than once (so it cannot
 * tell which one the tool uses), is refused. The path is compared as JSON-escaped text
 * with only `\\` unescaped, so anything unusual in it is refused rather than misread.
 */
export function buildProjectChatGuardScript(): string {
  const extract = (key: string) =>
    `sed -n -E 's/.*"${key}"[[:space:]]*:[[:space:]]*"(([^"\\\\]|\\\\.)*)".*/\\1/p' | sed 's/\\\\\\\\/\\\\/g'`;
  return `#!/bin/sh
# Parallel Code: Project chat may edit only KANBAN.md; code changes go to tasks.
case "\${${HOOK_ENV_TASK_ID}-}" in
  ${KANBAN_AGENT_PREFIX}*) ;;
  *) cat >/dev/null; exit 0 ;;
esac
payload=$(tr '\\n' ' ')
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
