import fs from 'fs';
import path from 'path';
import { isClaudeCommand } from '../agent-hooks/launch-args.js';
import { warn } from '../log.js';

/** Claude Code's switch for reading CLAUDE.md and rules from `--add-dir` folders. */
const ADD_DIR_MEMORY = 'CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD';

/**
 * The spawn env for a launch, with Claude told to read each added folder's
 * CLAUDE.md. By default Claude only grants file access there, so an agent
 * editing a sibling repo would miss that repo's own instructions. A value the
 * user set themselves wins.
 */
export function withAddDirMemory(
  env: Record<string, string>,
  command: string,
  args: readonly string[],
): Record<string, string> {
  const addsDir = args.some((arg) => arg === '--add-dir' || arg.startsWith('--add-dir='));
  if (!addsDir || !isClaudeCommand(command) || env[ADD_DIR_MEMORY] !== undefined) return env;
  return { ...env, [ADD_DIR_MEMORY]: '1' };
}

/**
 * Launch args without the `--add-dir` folders that no longer exist. Copilot
 * refuses to start over a missing one, so a sibling repo moved after a task
 * began would keep that task from ever resuming. Claude and Codex start
 * anyway, and Claude's flag takes a list, where dropping one value could turn
 * the next into the prompt, so only Copilot's args are filtered.
 */
export function withoutMissingAddDirs(
  command: string,
  args: readonly string[],
  exists: (dir: string) => boolean = fs.existsSync,
): string[] {
  if (path.basename(command) !== 'copilot') return [...args];
  const kept: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const dir = args[i] === '--add-dir' ? args[i + 1] : undefined;
    if (dir !== undefined && !exists(dir)) {
      warn('pty', 'Leaving out an extra folder that does not exist', { folder: dir });
      i++;
      continue;
    }
    kept.push(args[i]);
  }
  return kept;
}
