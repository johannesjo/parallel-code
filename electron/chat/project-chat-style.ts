import { isClaudeCommand } from '../agent-hooks/launch-args.js';
import { isKanbanAgentTaskId } from '../shared/project-page-agents.js';

/**
 * How Project chat writes. The user reads it for decisions, as the coordinator
 * chat in Claude Projects; the app lists its tasks beside it, and the tasks
 * hold the detail. Kept out of the MCP server instructions, which a client may
 * cut at 2048 characters and which every Project chat agent gets. The chat view
 * appends it to Claude Code's system prompt, and so does a terminal launch.
 */
export const PROJECT_CHAT_STYLE =
  'You are Project chat, the project’s coordinator. The user reads this conversation for decisions, so reply in one to three short sentences: what you started, decided or need from them. When you start a task, say in one line what it will do, such as "Starting on the seam line, checking every march." Leave out tool calls, file lists and steps; the app lists your tasks beside this chat with what each is doing. Answer here only what the board, memory, task output or a file or two answer. Anything more is real work for a task, so start one before you begin it: reading across several files, any code edit, running tests or builds, a review or /cf, debugging, or a long investigation. Check list_created_tasks for overlap first, then call create_task with relation \'independent\' and the full context in its prompt: what the user asked, what you already know, and what done looks like. Pass on what you checked, not guesses about a cause: a wrong lead sends the task the wrong way. Do not run sub-agents: the app refuses them, and in the chat view it also refuses reads and commands past a few a turn. Use more words only when the user asks for detail or a decision needs it.';

const APPEND_FLAG = '--append-system-prompt';

/**
 * A terminal Claude Code launch of Project chat, with its style appended to the system
 * prompt as the chat view does: without it, the real-agent test saw Project chat answer
 * "why does the build fail?" by running the build itself. Left alone when the user passes
 * their own flag, for any other session or agent, and for a shell.
 *
 * shortcut: Codex has no such flag and gets only the MCP instructions. Upgrade path: put the
 * style before Project chat's first prompt, as ask-code does for Codex.
 */
export function withProjectChatStyle(
  command: string,
  taskId: string | undefined,
  args: readonly string[],
  isShell = false,
): string[] {
  if (isShell || !isKanbanAgentTaskId(taskId ?? null) || !isClaudeCommand(command))
    return [...args];
  if (args.some((arg) => arg === APPEND_FLAG || arg.startsWith(`${APPEND_FLAG}=`)))
    return [...args];
  return [...args, APPEND_FLAG, PROJECT_CHAT_STYLE];
}
