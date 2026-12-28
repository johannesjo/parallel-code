// What Claude Code would run a new task with when the app names no model or reasoning
// level. Only the CLI knows: it weighs flags, the environment, managed and user settings,
// the account's own default and each model's. So this asks it, without sending a prompt.

import { execFile } from 'child_process';
import { readFile } from 'fs/promises';
import path from 'path';
import type { ClaudeLaunchModel } from '../shared/ask-code-models.js';
import { askCodeEnv } from './ask-code.js';
import { validateCommand } from './pty.js';

/** It takes about a second; one that hangs must not stay around. */
const ANSWER_TIMEOUT_MS = 15_000;
const MAX_ANSWER_BYTES = 8 * 1024 * 1024;

const MODEL_SETTINGS = ['model', 'effortLevel', 'maxEffortLevel', 'modelSettings'];
const MODEL_ENV =
  /^(?:ANTHROPIC_MODEL|ANTHROPIC_DEFAULT_\w+_MODEL|CLAUDE_CODE_EFFORT_LEVEL|CLAUDE_CODE_USE_(?:BEDROCK|VERTEX))$/;
/** Only shown, never passed on, so it may be a Bedrock or Vertex id (`…-v1:0`, `…@20250805`). */
const SHOWN_MODEL = /^[A-Za-z0-9][\w.:@/[\]-]{0,199}$/;

const SETTINGS_REQUEST_ID = 'settings';
const REQUESTS = [
  { id: 'initialize', subtype: 'initialize' },
  { id: SETTINGS_REQUEST_ID, subtype: 'get_settings' },
]
  .map(({ id, subtype }) =>
    JSON.stringify({ type: 'control_request', request_id: id, request: { subtype } }),
  )
  .join('\n');

interface ClaudeLaunchRequest {
  command: string;
  cwd: string;
  /** The model picked for the task or set in the agent's args; without it, the CLI's default. */
  model?: string;
  envFile?: string;
  projectId?: string;
}

export async function readClaudeLaunchModel(
  request: ClaudeLaunchRequest,
): Promise<ClaudeLaunchModel> {
  validateCommand(request.command);
  const args = [
    ...['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'],
    '--no-session-persistence',
    // Nobody asked to run anything yet, so nothing the project brings may run: no hooks or
    // MCP servers, and none of its settings files, whose `apiKeyHelper` is a command.
    ...['--safe-mode', '--strict-mcp-config', '--setting-sources', 'user'],
    ...['--settings', JSON.stringify(await projectModelSettings(request.cwd))],
    ...(request.model ? ['--model', request.model] : []),
  ];
  return parseLaunchModel(await askClaude(request, args));
}

function askClaude(request: ClaudeLaunchRequest, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      request.command,
      args,
      {
        cwd: request.cwd,
        env: askCodeEnv(request.envFile, request.projectId),
        timeout: ANSWER_TIMEOUT_MS,
        killSignal: 'SIGKILL',
        maxBuffer: MAX_ANSWER_BYTES,
        windowsHide: true,
      },
      // The command line and output stay out of the message: they can quote settings.
      (error, stdout) =>
        error ? reject(new Error('Claude Code did not name its default model')) : resolve(stdout),
    );
    // A CLI that exits before reading this fails above, with its exit code.
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(`${REQUESTS}\n`);
  });
}

function parseLaunchModel(output: string): ClaudeLaunchModel {
  for (const line of output.split('\n')) {
    const response = record(record(parseJson(line)).response);
    if (response.request_id !== SETTINGS_REQUEST_ID) continue;
    const applied = record(record(response.response).applied);
    if (typeof applied.model !== 'string' || !SHOWN_MODEL.test(applied.model)) break;
    // No level is sent for a model that has none.
    return {
      model: applied.model,
      effort: typeof applied.effort === 'string' ? applied.effort : '',
    };
  }
  throw new Error('This Claude Code does not name its default model');
}

/**
 * The part of the project's Claude settings that chooses a model, local over shared.
 * Passed as data, since loading the files would also load the commands in them.
 * Read from the project folder: the task's worktree, whose base branch may have
 * committed other settings, does not exist yet.
 */
async function projectModelSettings(projectRoot: string): Promise<Record<string, unknown>> {
  const [shared, local] = await Promise.all(
    ['settings.json', 'settings.local.json'].map((name) =>
      readSettings(path.join(projectRoot, '.claude', name)),
    ),
  );
  const merged = { ...shared, ...local };
  const env = { ...record(shared.env), ...record(local.env) };
  return {
    ...Object.fromEntries(Object.entries(merged).filter(([key]) => MODEL_SETTINGS.includes(key))),
    env: Object.fromEntries(Object.entries(env).filter(([key]) => MODEL_ENV.test(key))),
  };
}

/** Most projects have no such file, and Claude Code itself ignores one it cannot parse. */
async function readSettings(file: string): Promise<Record<string, unknown>> {
  return record(parseJson(await readFile(file, 'utf8').catch(() => '')));
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
