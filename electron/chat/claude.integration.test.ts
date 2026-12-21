import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import * as sdk from '@anthropic-ai/claude-agent-sdk';
import { ClaudeChat } from './claude.js';
import { resetClaudeUsage } from '../ipc/claude-usage.js';
import * as logger from '../log.js';

let directory: string | undefined;
let chat: ClaudeChat | undefined;
afterEach(async () => {
  chat?.stop();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  if (directory) await rm(directory, { recursive: true, force: true });
});

/** Runs the fixture in place of Claude Code, in a directory of its own. */
async function fixtureOptions(env: Record<string, string> = {}) {
  directory = await realpath(await mkdtemp(join(tmpdir(), 'claude-chat-sdk-')));
  vi.stubEnv('CLAUDE_CONFIG_DIR', directory);
  vi.stubEnv('CLAUDE_CODE_PROJECT_DIR_NAME', '');
  return {
    provider: 'claude' as const,
    agentId: 'a',
    command: fileURLToPath(new URL('./fixtures/claude-process.mjs', import.meta.url)),
    cwd: directory,
    env: { ...process.env, ...env } as Record<string, string>,
  };
}

it('uses the real SDK for streaming, approval, model controls, interruption and disk resume', async () => {
  const opts = await fixtureOptions();
  const log = join(opts.cwd, 'wire.log');
  opts.env.CLAUDE_FIXTURE_LOG = log;
  const diagnostics: string[] = [];
  const fixtureSdk = {
    ...sdk,
    query: (args: Parameters<typeof sdk.query>[0]) =>
      sdk.query({
        ...args,
        options: { ...args.options, stderr: (line) => diagnostics.push(line) },
      }),
  };
  chat = new ClaudeChat(fixtureSdk, opts, () => {});
  try {
    await chat.start();
  } catch (error) {
    throw new Error(
      `${String(error)}\n${chat.state.error}\n${diagnostics.join('')}\n${await readFile(log, 'utf8').catch(() => 'No wire log')}`,
    );
  }
  await vi.waitFor(() => expect(chat?.state.model).toBe('claude-fixture'));
  await vi.waitFor(() =>
    expect(chat?.state.contextUsage).toEqual({ usedTokens: 50000, maxTokens: 200000 }),
  );
  await chat.selectModel('claude-fixture', 'high');
  await chat.send('Hello');
  await vi.waitFor(() => expect(chat?.state.status).toBe('ready'));
  expect(
    chat.state.items.filter((item) => item.kind === 'assistant').map((item) => item.text),
  ).toEqual(['Hello from the Claude fixture.']);
  await chat.send('/approval');
  await vi.waitFor(() => expect(chat?.state.requests).toHaveLength(1));
  chat.respond(chat.state.requests[0].id, { decision: 'accept' });
  await vi.waitFor(() => expect(chat?.state.status).toBe('ready'));
  expect(chat.state.items.find((item) => item.kind === 'tool')?.text).toContain(
    'Approved fixture output',
  );
  await chat.send('/approval');
  await vi.waitFor(() => expect(chat?.state.requests).toHaveLength(1));
  chat.respond(chat.state.requests[0].id, { decision: 'decline' });
  await vi.waitFor(() => expect(chat?.state.status).toBe('ready'));
  expect(chat.state.items.filter((item) => item.kind === 'tool').pop()?.activity?.status).toBe(
    'declined',
  );
  await chat.send('/question');
  await vi.waitFor(() => expect(chat?.state.requests).toHaveLength(1));
  chat.respond(chat.state.requests[0].id, {
    decision: 'accept',
    answers: { 'Which features?': 'A, B' },
  });
  await vi.waitFor(() => expect(chat?.state.status).toBe('ready'));
  await chat.send('/slow');
  await chat.interrupt();
  await vi.waitFor(() => expect(chat?.state.status).toBe('ready'));
  await expect(chat.send('/error')).rejects.toThrow('Fixture rejected send');
  const sessionId = chat.state.threadId;

  const history = chat.state.items.filter((item) => item.kind !== 'tool').map((item) => item.text);
  chat.stop();
  chat = new ClaudeChat(sdk, { ...opts, threadId: sessionId }, () => {});
  await chat.start();
  expect(chat.state.threadId).toBe(sessionId);
  expect(chat.state.items.filter((item) => item.kind !== 'tool').map((item) => item.text)).toEqual(
    history,
  );
  await chat.send('After resume');
  await vi.waitFor(() => expect(chat?.state.status).toBe('ready'));
  const wire = (await readFile(log, 'utf8'))
    .trim()
    .split('\n')
    .map(
      (line) =>
        JSON.parse(line) as {
          type: string;
          request?: { subtype: string; settings?: unknown; detail?: string };
        },
    );
  expect(
    wire.find((message) => message.request?.subtype === 'apply_flag_settings')?.request?.settings,
  ).toEqual({ model: 'claude-fixture', effortLevel: 'high' });
  const summaries = wire.filter((message) => message.request?.subtype === 'get_context_usage');
  expect(summaries.length).toBeGreaterThan(1);
  expect(summaries.every((message) => message.request?.detail === 'summary')).toBe(true);
}, 20_000);

// The chat relies on how the SDK words its message and which part of a long output it keeps.
it('shows the end of a long output once when the CLI fails to launch with the real SDK', async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), 'claude-chat-sdk-')));
  vi.stubEnv('CLAUDE_CONFIG_DIR', directory);
  const command = join(directory, 'claude.mjs');
  await writeFile(
    command,
    "process.stderr.write('x'.repeat(5000) + ' No config found', () => process.exit(1));",
  );
  const env = { ...process.env } as Record<string, string>;
  const opts = { provider: 'claude' as const, agentId: 'a', command, cwd: directory, env };
  chat = new ClaudeChat(sdk, opts, () => {});
  const error = String(await chat.start().catch((reason: unknown) => reason));
  expect(error.match(/No config found/g)).toHaveLength(1);
}, 20_000);

/** What the fixture writes to stderr as it crashes. */
const CRASH_OUTPUT = 'tool argument: PRIVATE-MARKER';

/** What the user sees after a crash: the rejected action, then the chat's own error. */
async function shownAfterCrash(
  env: Record<string, string>,
  act: (chat: ClaudeChat) => Promise<unknown>,
) {
  const crashed = new ClaudeChat(sdk, await fixtureOptions(env), () => {});
  chat = crashed;
  await crashed.start();
  const rejected = await act(crashed).then(() => 'accepted', String);
  await vi.waitFor(() => expect(crashed.state.status).toBe('closed'), { timeout: 10_000 });
  return [rejected, crashed.state.error];
}

it.each<[string, (chat: ClaudeChat) => Promise<unknown>]>([
  ['user', (chat) => chat.send('Hello')],
  ['apply_flag_settings', (chat) => chat.selectModel('claude-fixture', 'high')],
  ['set_permission_mode', (chat) => chat.setPermissionMode('plan')],
  ['side_question', (chat) => chat.sideQuestion('Why?', [])],
  ['interrupt', (chat) => chat.send('/slow').then(() => chat.interrupt())],
])(
  'shows the exit code but not the output of a CLI that crashes on %s',
  async (crashOn, act) => {
    for (const shown of await shownAfterCrash({ CLAUDE_FIXTURE_CRASH_ON: crashOn }, act)) {
      expect(shown).toContain('exited with code 1');
      expect(shown).not.toContain(CRASH_OUTPUT);
    }
  },
  20_000,
);

it('shows the signal but not the output of a CLI that was killed', async () => {
  const env = { CLAUDE_FIXTURE_CRASH_ON: 'user', CLAUDE_FIXTURE_CRASH_SIGNAL: 'SIGKILL' };
  for (const shown of await shownAfterCrash(env, (chat) => chat.send('Hello'))) {
    expect(shown).toContain('terminated by signal SIGKILL');
    expect(shown).not.toContain(CRASH_OUTPUT);
  }
}, 20_000);

it('keeps the output of a crashed CLI out of the log', async () => {
  resetClaudeUsage();
  const debug = vi.spyOn(logger, 'debug');
  const env = { CLAUDE_FIXTURE_CRASH_ON: 'get_usage' };
  await shownAfterCrash(env, () => Promise.resolve());
  expect(debug).toHaveBeenCalledWith('claude-chat', 'usage report unavailable', {
    error: expect.stringContaining('exited with code 1'),
  });
  expect(JSON.stringify(debug.mock.calls)).not.toContain(CRASH_OUTPUT);
}, 20_000);

// The first and the last request of a launch.
it.each(['initialize', 'get_settings'])(
  'shows the output when the launch fails on %s, where it explains the failure',
  async (crashOn) => {
    const failed = new ClaudeChat(
      sdk,
      await fixtureOptions({ CLAUDE_FIXTURE_CRASH_ON: crashOn }),
      () => {},
    );
    chat = failed;
    await expect(failed.start()).rejects.toThrow(CRASH_OUTPUT);
    await vi.waitFor(() => expect(failed.state.error).toContain(CRASH_OUTPUT));
  },
  20_000,
);
