// The part of the user's Claude Code settings that logs the CLI in, for a run
// with `--restricted`, which loads no settings files: those that read files
// the repository or a Docker agent wrote, where settings could run code.

import { existsSync, readFileSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { warn as logWarn } from '../log.js';
import { ENV_BLOCK_LIST } from './pty.js';

// Only what logs the CLI in: the rest of the file could run code (hooks) or
// widen reads past the worktree (permissions.additionalDirectories).
const LOGIN_SETTINGS = ['apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readUserSettings(env: Record<string, string>): Record<string, unknown> {
  const file = join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'settings.json');
  if (!existsSync(file)) return {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    return isRecord(parsed) ? parsed : {};
  } catch (err) {
    logWarn('claudeLogin', 'Could not read the Claude settings for a restricted run', {
      file,
      err: String(err),
    });
    return {};
  }
}

/**
 * `--restricted` skips the user's settings file, where their Claude login or
 * endpoint may live, so its login part is passed back: the helper commands as
 * `--settings`, and its `env` through the environment, where an API key in it
 * stays out of the process list.
 * shortcut: project and local settings stay skipped — pass them too if a
 * project ever sets its login there.
 */
export function restrictedClaudeLogin(env: Record<string, string>): {
  args: string[];
  env: Record<string, string>;
} {
  const settings = readUserSettings(env);
  const helpers = Object.fromEntries(
    LOGIN_SETTINGS.filter((key) => typeof settings[key] === 'string').map((key) => [
      key,
      settings[key],
    ]),
  );
  const extra = isRecord(settings.env) ? settings.env : {};
  const loginEnv = { ...env };
  for (const [key, value] of Object.entries(extra)) {
    if (typeof value === 'string' && !ENV_BLOCK_LIST.has(key)) loginEnv[key] = value;
  }
  return {
    args: Object.keys(helpers).length > 0 ? ['--settings', JSON.stringify(helpers)] : [],
    env: loginEnv,
  };
}
