import { EventEmitter } from 'events';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { spawn } from 'child_process';
import type { ChildProcess } from 'child_process';
import type { BrowserWindow } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHANGE_TOUR_TIMEOUT_MS, CHANGE_TOUR_PROMPT_LIMIT } from '../shared/change-tour-limits.js';
import {
  UNDERSTANDING_TIMEOUT_MS,
  UNDERSTANDING_PROMPT_LIMIT,
} from '../shared/understanding-limits.js';

vi.mock('child_process', async (original) => ({
  ...(await original<typeof import('child_process')>()),
  spawn: vi.fn(),
}));
// The pids of the spawn mock are made up: lowering one would lower a process of the user's.
vi.mock('node:os', async (original) => ({
  ...(await original<typeof import('node:os')>()),
  setPriority: vi.fn(),
}));
vi.mock('./pty.js', () => ({ validateCommand: vi.fn(), ENV_BLOCK_LIST: new Set(['PATH']) }));
vi.mock('./env-file.js', () => ({
  loadEnvFile: vi.fn(() => ({})),
  expandHome: (value: string) => value,
}));
vi.mock('./codex-models.js', () => ({
  listCodexModels: () => [],
  defaultCodexModel: () => 'gpt-6-astra',
  defaultCodexEffort: (model: string) => (model === 'gpt-6-astra' ? 'medium' : ''),
}));
/** Whether the Codex under test has flags for its settings, as 0.180.0 does. */
const codexHasFlags = vi.hoisted(() => vi.fn(async (_command: string, _cwd: string) => true));
/** Stands for the flags that keep the user's MCP servers out; codex-cli-flags.test.ts has the real ones. */
const NO_MCP_SERVERS = vi.hoisted(() => ['-c', 'mcp_servers={…all off…}']);
const codexNoMcpServers = vi.hoisted(() =>
  vi.fn(
    async (_command: string, _run: { cwd: string; env: NodeJS.ProcessEnv; signal?: AbortSignal }) =>
      NO_MCP_SERVERS,
  ),
);
vi.mock('./codex-cli-flags.js', async (original) => ({
  ...(await original<typeof import('./codex-cli-flags.js')>()),
  codexExecHasFlags: codexHasFlags,
  codexWithoutMcpServers: codexNoMcpServers,
}));
vi.mock('./ask-code-minimax.js', () => ({
  askAboutCodeMinimax: vi.fn(),
  cancelAskAboutCodeMinimax: vi.fn(),
  isMinimaxRequestActive: () => false,
}));
/** Folders under /docker/ stand for ones a Docker agent writes. */
vi.mock('./sandboxed-worktrees.js', () => ({
  sandboxedWorktreeOf: (dir: string) => (dir.startsWith('/docker/') ? '/docker/wt' : null),
  neutralFolder: () => '/app-data/helper-cwd',
  neutralFolderEnv: () => ({ GIT_CEILING_DIRECTORIES: '/app-data' }),
}));
import {
  askAboutCode,
  askCodeEnv,
  cancelAllAskCode,
  cancelAskAboutCode,
  cancelConsult,
  runConsult,
} from './ask-code.js';
import { isStructuredPurpose, type AskCodePurpose } from './ask-code-purpose.js';
import { cancelTaskRuns } from './card-check.js';
import { loadEnvFile } from './env-file.js';
import { getOwnedProcessRoots } from './process-owners.js';
import { setProjectAgentEnv } from './project-env.js';

/** Every purpose, with the system prompt, deadline and prompt budget it must get. */
const PURPOSES = [
  {
    purpose: undefined,
    systemPrompt: 'Answer concisely about the selected code. Use markdown.',
    timeoutMs: 120_000,
    promptLimit: 50_000,
  },
  {
    purpose: 'tour',
    systemPrompt:
      'Return exactly one JSON object matching the requested tour schema. No markdown, commentary, or additional JSON objects.',
    timeoutMs: CHANGE_TOUR_TIMEOUT_MS,
    promptLimit: CHANGE_TOUR_PROMPT_LIMIT,
  },
  {
    purpose: 'understand',
    systemPrompt:
      'Return exactly one JSON object matching the requested understanding tour schema. No markdown, commentary, or additional JSON objects.',
    timeoutMs: UNDERSTANDING_TIMEOUT_MS,
    promptLimit: UNDERSTANDING_PROMPT_LIMIT,
  },
] as const;

const STRUCTURED = PURPOSES.filter((entry) => entry.purpose !== undefined);

/** Codex is asked for its flags and MCP servers before it starts; this lets the answers through. */
const codexAnswered = () => new Promise((resolve) => setImmediate(resolve));

/** Takes the signals to the runs, whose pids are made up. None of them outlives one. */
const kill = vi.spyOn(process, 'kill').mockImplementation((_pid, signal) => {
  if (signal === 0) throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
  return true;
});
/** No system gives out pids this high. */
let nextPid = 2 ** 31;

function mockProc() {
  const proc = Object.assign(new EventEmitter(), {
    pid: nextPid++,
    exitCode: null as number | null,
    signalCode: null,
    stdin: Object.assign(new EventEmitter(), { end: vi.fn() }),
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
  });
  vi.mocked(spawn).mockReturnValue(proc as unknown as ChildProcess);
  return proc;
}

/** Whether a run was stopped with everything it started, in the way of this system. */
function isStopped({ pid }: { pid: number }): boolean {
  return process.platform === 'win32'
    ? vi.mocked(spawn).mock.calls.some(([command, args]) => {
        return command === 'taskkill' && args.includes('/T') && args.includes(String(pid));
      })
    : kill.mock.calls.some(([target, signal]) => target === -pid && signal === 'SIGTERM');
}

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('Claude code Q&A deadlines', () => {
  it.each(PURPOSES)(
    'uses the correct deadline and system prompt for purpose $purpose',
    ({ purpose, systemPrompt, timeoutMs }) => {
      vi.useFakeTimers();
      const proc = mockProc();
      const send = vi.fn();
      const win = { isDestroyed: () => false, webContents: { send } } as unknown as BrowserWindow;
      askAboutCode(win, {
        requestId: purpose ?? 'question',
        channelId: 'test',
        prompt: 'Explain this code',
        cwd: '/tmp',
        provider: 'claude',
        purpose,
      });
      expect(proc.stdin.end).toHaveBeenCalledTimes(purpose ? 1 : 0);
      expect(spawn).toHaveBeenCalledWith(
        'claude',
        expect.arrayContaining([systemPrompt]),
        expect.any(Object),
      );
      vi.advanceTimersByTime(120_000);
      if (timeoutMs > 120_000) {
        expect(send).not.toHaveBeenCalled();
        expect(isStopped(proc)).toBe(false);
        vi.advanceTimersByTime(timeoutMs - 120_000);
      }
      expect(send).toHaveBeenCalledWith('channel:test', {
        type: 'error',
        text: `Request timed out after ${timeoutMs / 60_000} minutes.`,
      });
      expect(isStopped(proc)).toBe(true);
      proc.emit('close', null);
      expect(send.mock.calls.filter(([, message]) => message.type === 'done')).toHaveLength(1);
    },
  );

  it.each(STRUCTURED)(
    'pipes a large $purpose prompt to Claude and handles an early stdin failure once',
    ({ purpose, promptLimit }) => {
      const proc = mockProc();
      const send = vi.fn();
      const win = { isDestroyed: () => false, webContents: { send } } as unknown as BrowserWindow;
      const prompt = 'x'.repeat(promptLimit);
      askAboutCode(win, {
        requestId: `large-${purpose}`,
        channelId: 'test',
        prompt,
        cwd: '/tmp',
        purpose,
      });
      expect(spawn).toHaveBeenCalledWith(
        'claude',
        expect.not.arrayContaining([prompt]),
        expect.objectContaining({ stdio: ['pipe', 'pipe', 'pipe'] }),
      );
      expect(proc.stdin.end).toHaveBeenCalledExactlyOnceWith(prompt);
      proc.stdin.emit('error', new Error('broken pipe'));
      proc.emit('close', 1);
      expect(send).toHaveBeenCalledWith('channel:test', {
        type: 'error',
        text: 'Could not send the prompt: broken pipe',
      });
      expect(send.mock.calls.filter(([, message]) => message.type === 'done')).toHaveLength(1);
      expect(isStopped(proc)).toBe(true);
    },
  );

  it.each(PURPOSES)(
    'rejects oversized prompts for purpose $purpose before spawning',
    ({ purpose, promptLimit }) => {
      const win = { isDestroyed: () => false } as unknown as BrowserWindow;
      expect(() =>
        askAboutCode(win, {
          requestId: 'too-large',
          channelId: 'test',
          prompt: 'x'.repeat(promptLimit + 1),
          cwd: '/tmp',
          purpose,
        }),
      ).toThrow(/Prompt too long/);
      expect(spawn).not.toHaveBeenCalled();
    },
  );
});

describe('Claude code Q&A model', () => {
  function spawnArgs(
    model?: string,
    effort?: string,
    purpose?:
      | 'review'
      | 'task-name'
      | 'card-layout'
      | 'understand'
      | 'understand-code'
      | 'tour'
      | 'tour-code',
  ): string[] {
    mockProc();
    const win = {
      isDestroyed: () => false,
      webContents: { send: vi.fn() },
    } as unknown as BrowserWindow;
    askAboutCode(win, {
      requestId: `model-${model ?? 'default'}`,
      channelId: 'test',
      prompt: 'Explain this code',
      cwd: '/tmp',
      provider: 'claude',
      model,
      effort,
      purpose,
    });
    // A run with the id of an earlier one stops that first, on Windows by starting taskkill.
    return vi.mocked(spawn).mock.calls.find(([command]) => command === 'claude')?.[1] as string[];
  }

  it('lets only a review read, confined to the worktree and with no MCP servers', () => {
    const answer = spawnArgs('opus');
    expect(answer[answer.indexOf('--tools') + 1]).toBe('');
    expect(answer).not.toContain('--strict-mcp-config');
    expect(answer).not.toContain('--restricted');
    vi.mocked(spawn).mockClear();
    const review = spawnArgs('opus', undefined, 'review');
    expect(review[review.indexOf('--tools') + 1]).toBe('Read,Grep,Glob');
    expect(review).toContain('--strict-mcp-config');
    expect(review).toContain('--restricted');
  });

  it('lets a tour read the repository only when it checks the document against the code', () => {
    const tour = spawnArgs('opus', undefined, 'understand');
    expect(tour[tour.indexOf('--tools') + 1]).toBe('');
    expect(tour).not.toContain('--restricted');
    vi.mocked(spawn).mockClear();
    // Read-only, inside the worktree, and out of reach of any MCP server.
    const check = spawnArgs('opus', undefined, 'understand-code');
    expect(check[check.indexOf('--tools') + 1]).toBe('Read,Grep,Glob');
    expect(check).toContain('--strict-mcp-config');
    expect(check).toContain('--restricted');
  });

  it('lets a change tour read the code around its diff only when asked to', () => {
    const tour = spawnArgs('opus', undefined, 'tour');
    expect(tour[tour.indexOf('--tools') + 1]).toBe('');
    expect(tour).not.toContain('--restricted');
    vi.mocked(spawn).mockClear();
    const reading = spawnArgs('opus', undefined, 'tour-code');
    expect(reading[reading.indexOf('--tools') + 1]).toBe('Read,Grep,Glob');
    expect(reading).toContain('--strict-mcp-config');
    expect(reading).toContain('--restricted');
  });

  it('refuses a code check from a provider that cannot read the repository', () => {
    const win = { isDestroyed: () => false } as unknown as BrowserWindow;
    for (const purpose of ['understand-code', 'tour-code'] as const)
      expect(() =>
        askAboutCode(win, {
          requestId: `minimax-${purpose}`,
          channelId: 'test',
          prompt: 'Check this document',
          cwd: '/tmp',
          provider: 'minimax',
          purpose,
        }),
      ).toThrow(/needs Claude Code or Codex/);
  });

  it('names a task without the Claude Code prompt and its repository context', () => {
    // Appended to that prompt, a vague task prompt reads as a question about the repo.
    const naming = spawnArgs('haiku', undefined, 'task-name');
    expect(naming).toContain('--system-prompt');
    expect(naming).not.toContain('--append-system-prompt');
    vi.mocked(spawn).mockClear();
    // Drafting a card sends the user's description only, not the first project's git status.
    const layout = spawnArgs('haiku', undefined, 'card-layout');
    expect(layout).toContain('--system-prompt');
    expect(layout).not.toContain('--append-system-prompt');
    vi.mocked(spawn).mockClear();
    const answer = spawnArgs('opus');
    expect(answer).toContain('--append-system-prompt');
    expect(answer).not.toContain('--system-prompt');
  });

  it("gives a review only the login part of the user's Claude settings, which --restricted skips", () => {
    const dir = mkdtempSync(join(tmpdir(), 'claude-config-'));
    // Set by the agent's env file, not the app's own environment.
    vi.mocked(loadEnvFile).mockReturnValue({ CLAUDE_CONFIG_DIR: dir });
    const run = (purpose?: 'review') => {
      mockProc();
      const win = {
        isDestroyed: () => false,
        webContents: { send: vi.fn() },
      } as unknown as BrowserWindow;
      const requestId = `settings-${purpose ?? 'qa'}`;
      askAboutCode(win, {
        requestId,
        channelId: 'test',
        prompt: 'Explain this code',
        cwd: '/tmp',
        provider: 'claude',
        purpose,
        envFile: '/agent.env',
      });
      const { calls } = vi.mocked(spawn).mock;
      const [, args, options] = calls[calls.length - 1] ?? [];
      cancelAskAboutCode(requestId);
      return { args: args as string[], env: (options as { env: Record<string, string> }).env };
    };
    try {
      expect(run('review').args).not.toContain('--settings');
      writeFileSync(
        join(dir, 'settings.json'),
        JSON.stringify({
          apiKeyHelper: '/bin/key',
          env: { ANTHROPIC_BASE_URL: 'https://proxy.example' },
          hooks: { PreToolUse: [] },
          permissions: { additionalDirectories: ['/'] },
        }),
      );
      const review = run('review');
      // Hooks would run code and additionalDirectories would widen reads past the worktree.
      expect(JSON.parse(review.args[review.args.indexOf('--settings') + 1] ?? '')).toEqual({
        apiKeyHelper: '/bin/key',
      });
      // Through the environment, not argv, where a key in it would show in a process list.
      expect(review.env.ANTHROPIC_BASE_URL).toBe('https://proxy.example');
      const plain = run();
      expect(plain.args).not.toContain('--settings');
      // The app's own value, if any, not the settings file's.
      expect(plain.env.ANTHROPIC_BASE_URL).toBe(process.env.ANTHROPIC_BASE_URL);
    } finally {
      vi.mocked(loadEnvFile).mockReturnValue({});
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('passes the chosen reasoning level, else names the one the app shows', () => {
    const args = spawnArgs('opus', 'high');
    expect(args[args.indexOf('--effort') + 1]).toBe('high');
    vi.mocked(spawn).mockClear();
    const fallback = spawnArgs('opus');
    expect(fallback[fallback.indexOf('--effort') + 1]).toBe('medium');
  });

  it('passes the chosen model to the CLI', () => {
    const args = spawnArgs('opus');
    expect(args[args.indexOf('--model') + 1]).toBe('opus');
  });

  it('falls back to sonnet when no model is chosen', () => {
    const args = spawnArgs();
    expect(args[args.indexOf('--model') + 1]).toBe('sonnet');
  });
});

describe('helper runs in a folder a Docker agent writes', () => {
  const started: string[] = [];
  afterEach(() => {
    for (const requestId of started.splice(0)) cancelAskAboutCode(requestId);
  });

  async function run(provider: 'claude' | 'codex', cwd: string, purpose?: AskCodePurpose) {
    mockProc();
    const win = {
      isDestroyed: () => false,
      webContents: { send: vi.fn() },
    } as unknown as BrowserWindow;
    const requestId = `docker-${provider}-${purpose ?? 'answer'}-${cwd}`;
    started.push(requestId);
    askAboutCode(win, {
      requestId,
      channelId: 'test',
      prompt: 'Describe this change',
      cwd,
      provider,
      purpose,
    });
    await codexAnswered();
    const [, args, options] = vi.mocked(spawn).mock.calls[0] as [
      string,
      string[],
      { cwd: string; env: Record<string, string> },
    ];
    return { args, options };
  }

  it("runs a Claude helper that answers from its prompt in the app's folder, with the user's settings only", async () => {
    for (const purpose of ['pr-description', 'task-name', 'card', undefined] as const) {
      for (const requestId of started.splice(0)) cancelAskAboutCode(requestId);
      vi.mocked(spawn).mockClear();
      const { args, options } = await run('claude', '/docker/wt', purpose);
      expect(options.cwd).toBe('/app-data/helper-cwd');
      expect(options.env.GIT_CEILING_DIRECTORIES).toBe('/app-data');
      expect(args.join(' ')).toContain('--setting-sources user --strict-mcp-config');
      expect(args).not.toContain('--restricted');
    }
  });

  it('keeps a Claude review in the worktree, where --restricted loads no settings at all', async () => {
    const { args, options } = await run('claude', '/docker/wt', 'review');
    expect(options.cwd).toBe('/docker/wt');
    expect(args).toContain('--restricted');
    expect(args).not.toContain('--setting-sources');
  });

  it('changes nothing in other folders', async () => {
    const { args, options } = await run('claude', '/repo/wt', 'pr-description');
    expect(options.cwd).toBe('/repo/wt');
    expect(options.env).not.toHaveProperty('GIT_CEILING_DIRECTORIES');
    expect(args).not.toContain('--setting-sources');
    vi.mocked(spawn).mockClear();
    expect((await run('codex', '/repo/wt', 'review')).options.cwd).toBe('/repo/wt');
  });

  it("runs a Codex helper that answers from its prompt in the app's folder", async () => {
    const { options } = await run('codex', '/docker/wt', 'pr-description');
    expect(options.cwd).toBe('/app-data/helper-cwd');
    expect(options.env.GIT_CEILING_DIRECTORIES).toBe('/app-data');
    // Codex is asked for its flags and MCP servers there as well.
    expect(codexHasFlags).toHaveBeenCalledWith('codex', '/app-data/helper-cwd');
    expect(codexNoMcpServers).toHaveBeenCalledWith(
      'codex',
      expect.objectContaining({ cwd: '/app-data/helper-cwd', env: options.env }),
    );
  });

  it('refuses a Codex run that reads the worktree, as its sandbox lets it read any file', () => {
    for (const purpose of ['review', 'understand-code', 'tour-code'] as const) {
      mockProc();
      const win = {
        isDestroyed: () => false,
        webContents: { send: vi.fn() },
      } as unknown as BrowserWindow;
      expect(() =>
        askAboutCode(win, {
          requestId: `docker-codex-${purpose}`,
          channelId: 'test',
          prompt: 'Review this change',
          cwd: '/docker/wt/src',
          provider: 'codex',
          purpose,
        }),
      ).toThrow(/does not read a Docker task's files/);
    }
    expect(spawn).not.toHaveBeenCalled();
  });
});

describe('Claude code Q&A output', () => {
  // As Claude Code prints it with an API key in the environment.
  it.each([
    [0, []],
    [1, [{ type: 'error', text: '⚠ claude.ai connectors are disabled' }]],
  ])('reports what is on stderr only if the run fails (exit code %i)', (exitCode, errors) => {
    const proc = mockProc();
    const send = vi.fn();
    const win = { isDestroyed: () => false, webContents: { send } } as unknown as BrowserWindow;
    askAboutCode(win, {
      requestId: 'claude-stderr',
      channelId: 'test',
      prompt: 'Explain this code',
      cwd: '/tmp',
      provider: 'claude',
    });
    proc.stderr.emit('data', Buffer.from('⚠ claude.ai connectors are disabled\n'));
    proc.stdout.emit('data', Buffer.from('It adds two numbers.'));
    proc.emit('close', exitCode);
    expect(send.mock.calls.map(([, message]) => message)).toEqual([
      { type: 'chunk', text: 'It adds two numbers.' },
      ...errors,
      { type: 'done', exitCode },
    ]);
  });

  it('keeps every character whole, however the output is cut into chunks', () => {
    const proc = mockProc();
    const send = vi.fn();
    const win = { isDestroyed: () => false, webContents: { send } } as unknown as BrowserWindow;
    askAboutCode(win, {
      requestId: 'claude-utf8',
      channelId: 'test',
      prompt: 'Explain this code',
      cwd: '/tmp',
      provider: 'claude',
    });
    try {
      const answer = Buffer.from('Ça marche — 日本語 👍');
      for (let i = 0; i < answer.length; i++) proc.stdout.emit('data', answer.subarray(i, i + 1));
      const chunks = send.mock.calls
        .map(([, message]) => message)
        .filter((message) => message.type === 'chunk');
      expect(chunks.map((message) => message.text).join('')).toBe('Ça marche — 日本語 👍');
    } finally {
      cancelAskAboutCode('claude-utf8');
    }
  });
});

describe('askCodeEnv', () => {
  afterEach(() => {
    setProjectAgentEnv('project-1', {});
    vi.mocked(loadEnvFile).mockReturnValue({});
  });

  it("layers the project's env vars over the agent env file", () => {
    vi.mocked(loadEnvFile).mockReturnValue({ CLAUDE_CONFIG_DIR: '/file', FROM_FILE: '1' });
    setProjectAgentEnv('project-1', { CLAUDE_CONFIG_DIR: '/work', PATH: '/evil' });
    const env = askCodeEnv('/agent.env', 'project-1');
    expect(env.CLAUDE_CONFIG_DIR).toBe('/work');
    expect(env.FROM_FILE).toBe('1');
    // Blocked keys keep the app's own value, as they do for agent terminals.
    expect(env.PATH).toBe(process.env.PATH);
  });

  it('adds nothing for an unknown or missing project', () => {
    setProjectAgentEnv('project-1', { ONLY_HERE: '1' });
    expect(askCodeEnv(undefined, 'other').ONLY_HERE).toBeUndefined();
    expect(askCodeEnv().ONLY_HERE).toBeUndefined();
  });

  it('reaches the Codex CLI too', async () => {
    setProjectAgentEnv('project-1', { CODEX_HOME: '/work-codex' });
    mockProc();
    const win = { isDestroyed: () => false, webContents: { send: vi.fn() } };
    askAboutCode(win as unknown as BrowserWindow, {
      requestId: 'codex-project-env',
      channelId: 'test',
      prompt: 'Explain this code',
      cwd: '/tmp',
      provider: 'codex',
      projectId: 'project-1',
    });
    await codexAnswered();
    cancelAskAboutCode('codex-project-env');
    const options = vi.mocked(spawn).mock.calls[0][2] as { env: Record<string, string> };
    expect(options.env.CODEX_HOME).toBe('/work-codex');
    // The MCP servers to keep off are the ones of that home.
    expect(codexNoMcpServers).toHaveBeenCalledWith(
      'codex',
      expect.objectContaining({ cwd: '/tmp', env: options.env }),
    );
  });
});

describe('model requests of a task that is being closed', () => {
  const started: string[] = [];
  afterEach(() => {
    for (const requestId of started.splice(0)) cancelAskAboutCode(requestId);
  });

  function ask(taskId: string, purpose: AskCodePurpose, provider: 'claude' | 'codex' = 'claude') {
    const proc = mockProc();
    const send = vi.fn();
    const win = { isDestroyed: () => false, webContents: { send } } as unknown as BrowserWindow;
    const requestId = `${taskId}-${purpose}-${provider}`;
    started.push(requestId);
    askAboutCode(win, {
      requestId,
      channelId: 'test',
      prompt: 'List the risks.',
      cwd: '/repo/wt',
      provider,
      purpose,
      taskId,
    });
    return { proc, sent: () => send.mock.calls.map(([, message]) => message) };
  }
  const close = (taskId: string) =>
    cancelTaskRuns({ cancel: () => false, cancelPrefix: () => false }, taskId);
  const STOPPED = [
    { type: 'error', text: 'Stopped: the task is being closed.' },
    { type: 'done', exitCode: 1 },
  ];

  it('stops a card request and says why, whatever the CLI prints', () => {
    const { proc, sent } = ask('t1', 'card');

    close('t1');

    expect(isStopped(proc)).toBe(true);
    expect(sent().slice(0, 2)).toEqual(STOPPED);
  });

  it('never starts Codex for a card that is stopped while it is asked for its flags', async () => {
    const { sent } = ask('t1', 'card', 'codex');

    close('t1');
    await codexAnswered();

    expect(spawn).not.toHaveBeenCalled();
    expect(sent().slice(0, 2)).toEqual(STOPPED);
  });

  // They run in the worktree like a card does, whoever asked for them.
  it.each<AskCodePurpose>(['review', 'understand-code', 'tour-code'])(
    'stops a %s request and says why',
    (purpose) => {
      const { proc, sent } = ask('t1', purpose);

      close('t1');

      expect(isStopped(proc)).toBe(true);
      expect(sent().slice(0, 2)).toEqual(STOPPED);
    },
  );

  it("leaves other tasks' requests running", () => {
    const others = [ask('t10', 'card'), ask('t10', 'review')];

    close('t1');

    for (const { proc, sent } of others) {
      expect(isStopped(proc)).toBe(false);
      expect(sent()).toEqual([]);
    }
  });

  it('adds nothing to a card request that has answered', () => {
    const { proc, sent } = ask('t1', 'card');
    proc.stdout.emit('data', Buffer.from('{}'));
    proc.emit('close', 0);
    const answered = sent();

    close('t1');

    expect(answered).toContainEqual({ type: 'done', exitCode: 0 });
    expect(sent()).toEqual(answered);
  });
});

describe('Codex code Q&A', () => {
  /** Each start holds a slot in the concurrency registry until it is released. */
  const started: string[] = [];
  afterEach(() => {
    for (const requestId of started.splice(0)) cancelAskAboutCode(requestId);
  });

  function ask(model?: string, effort?: string) {
    const proc = mockProc();
    const send = vi.fn();
    const win = { isDestroyed: () => false, webContents: { send } } as unknown as BrowserWindow;
    askAboutCode(win, {
      requestId: `codex-${model ?? 'default'}`,
      channelId: 'test',
      prompt: 'Explain this code',
      cwd: '/tmp',
      provider: 'codex',
      model,
      effort,
      purpose: 'understand',
    });
    started.push(`codex-${model ?? 'default'}`);
    return { proc, send, sent: () => send.mock.calls.map(([, message]) => message) };
  }

  async function start(model?: string, effort?: string) {
    const run = ask(model, effort);
    await codexAnswered();
    return { ...run, args: vi.mocked(spawn).mock.calls[0][1] as string[] };
  }

  it('runs a read-only codex exec without web search or MCP servers and sends the system prompt with the prompt on stdin', async () => {
    const { proc, args } = await start('gpt-5.6-luna', 'high');

    expect(vi.mocked(spawn).mock.calls[0][0]).toBe('codex');
    expect(args).toEqual([
      'exec',
      '--json',
      '--sandbox',
      'read-only',
      '--skip-git-repo-check',
      // Nobody is there to approve anything.
      '-c',
      'approval_policy="never"',
      // The answer comes from the supplied context.
      '--web-search',
      'disabled',
      ...NO_MCP_SERVERS,
      '-m',
      'gpt-5.6-luna',
      '--effort',
      'high',
      '-',
    ]);
    expect(codexHasFlags).toHaveBeenCalledWith('codex', '/tmp');
    // The prompt never reaches argv, so a tour-sized diff cannot overflow it.
    expect(args).not.toContain('Explain this code');
    const written = vi.mocked(proc.stdin.end).mock.calls[0][0] as string;
    expect(written.endsWith('\n\nExplain this code')).toBe(true);
    expect(written).toContain('Return exactly one JSON object');
  });

  it('passes the same settings as config overrides to a Codex without flags for them', async () => {
    codexHasFlags.mockResolvedValueOnce(false);
    const { args } = await start('gpt-5.6-luna', 'high');
    expect(args.slice(args.indexOf('--skip-git-repo-check') + 1)).toEqual([
      '-c',
      'approval_policy="never"',
      // Older versions know the first key for web search, newer ones the second.
      '-c',
      'tools.web_search=false',
      '-c',
      'web_search="disabled"',
      ...NO_MCP_SERVERS,
      '-m',
      'gpt-5.6-luna',
      '-c',
      'model_reasoning_effort="high"',
      '-',
    ]);
  });

  describe('stopped while Codex is asked for its flags', () => {
    let answer: (hasFlags: boolean) => void;
    beforeEach(() => {
      codexHasFlags.mockReturnValueOnce(new Promise<boolean>((resolve) => (answer = resolve)));
    });

    it('never starts a cancelled run', async () => {
      const { sent } = ask('gpt-5.5');
      cancelAskAboutCode('codex-gpt-5.5');
      answer(true);
      await codexAnswered();
      expect(spawn).not.toHaveBeenCalled();
      expect(sent()).toEqual([{ type: 'done', exitCode: null }]);
    });

    it('stops asking for its MCP servers, which can take a minute, and reports no error', async () => {
      codexNoMcpServers.mockImplementationOnce(
        (_command, { signal }) =>
          new Promise((_, reject) => {
            signal?.addEventListener('abort', () => reject(new Error('stopped asking')));
          }),
      );
      const { sent } = ask('gpt-5.5');
      cancelAskAboutCode('codex-gpt-5.5');
      await codexAnswered();
      expect(sent()).toEqual([{ type: 'done', exitCode: null }]);
    });

    it('starts only the later of two asks under one id', async () => {
      const first = ask('gpt-5.5');
      const second = ask('gpt-5.5');
      answer(true);
      await codexAnswered();
      expect(spawn).toHaveBeenCalledOnce();
      second.proc.emit('close', 0);
      expect(first.sent()).toEqual([{ type: 'done', exitCode: null }]);
      expect(second.sent()).toEqual([{ type: 'done', exitCode: 0 }]);
    });

    it('never starts a run whose time is up', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { sent } = ask('gpt-5.5');
      vi.advanceTimersByTime(UNDERSTANDING_TIMEOUT_MS);
      answer(true);
      await codexAnswered();
      expect(spawn).not.toHaveBeenCalled();
      expect(sent()).toEqual([
        { type: 'error', text: expect.stringContaining('timed out') },
        { type: 'done', exitCode: 1 },
      ]);
    });
  });

  it('reports a CLI that cannot be started and frees its slot', async () => {
    const { sent } = ask('gpt-5.5');
    vi.mocked(spawn).mockImplementationOnce(() => {
      throw new Error('spawn EMFILE');
    });
    await codexAnswered();
    expect(sent()).toEqual([
      { type: 'error', text: 'spawn EMFILE' },
      { type: 'done', exitCode: 1 },
    ]);
    // A slot still held would answer this with another `done`.
    cancelAskAboutCode('codex-gpt-5.5');
    expect(sent()).toHaveLength(2);
  });

  it('starts nothing when Codex does not say which MCP servers to keep off', async () => {
    codexNoMcpServers.mockRejectedValueOnce(new Error('Codex was not started, because …'));
    const { sent } = ask('gpt-5.5');
    await codexAnswered();
    expect(spawn).not.toHaveBeenCalled();
    expect(sent()).toEqual([
      { type: 'error', text: 'Codex was not started, because …' },
      { type: 'done', exitCode: 1 },
    ]);
  });

  it("names the CLI's own model when none is chosen, so the app can show which runs", async () => {
    const { args } = await start();
    expect(args[args.indexOf('-m') + 1]).toBe('gpt-6-astra');
    expect(args[args.indexOf('--effort') + 1]).toBe('medium');
  });

  it('turns JSONL agent messages into chunks', async () => {
    const { proc, sent } = await start('gpt-5.5');

    proc.stdout.emit(
      'data',
      Buffer.from(
        [
          '{"type":"thread.started","thread_id":"t1"}',
          '{"type":"item.completed","item":{"type":"command_execution","command":"ls"}}',
          '{"type":"item.completed","item":{"type":"agent_message","text":"First half "}}',
          'not json at all',
          '{"type":"item.completed","item":{"type":"agent_mess',
        ].join('\n'),
      ),
    );
    expect(sent()).toEqual([{ type: 'chunk', text: 'First half ' }]);

    // The split line is completed by the next chunk, and the last line on close.
    proc.stdout.emit(
      'data',
      Buffer.from(
        'age","text":"second half"}}\n{"type":"item.completed","item":{"type":"agent_message","text":"."}}',
      ),
    );
    proc.emit('close', 0);
    expect(sent()).toEqual([
      { type: 'chunk', text: 'First half ' },
      { type: 'chunk', text: 'second half' },
      { type: 'chunk', text: '.' },
      { type: 'done', exitCode: 0 },
    ]);
  });

  it('keeps a character whole when the output splits it between two chunks', async () => {
    const { proc, send } = await start();
    const line = Buffer.from(
      '{"type":"item.completed","item":{"type":"agent_message","text":"café"}}\n',
    );
    const cut = line.indexOf(Buffer.from('é')) + 1;
    proc.stdout.emit('data', line.subarray(0, cut));
    proc.stdout.emit('data', line.subarray(cut));
    expect(send.mock.calls.map(([, message]) => message)).toEqual([
      { type: 'chunk', text: 'café' },
    ]);
  });

  describe('what it prints besides the answer', () => {
    // As 0.180.0 prints it where a company's rules forbid switching approvals off.
    const NOTICE = 'WARNING: This thread is configured to ask a human for approval.\n';
    const UNKNOWN_MODEL =
      '{"type":"item.completed","item":{"type":"error","message":"Model metadata not found."}}';
    const RETRY = '{"type":"error","message":"Reconnecting... 1/5 (stream disconnected)"}';
    const ANSWER = '{"type":"item.completed","item":{"type":"agent_message","text":"Yes."}}';

    /** What the app gets from a run that printed this. */
    async function run(exitCode: number, stdout: string[], stderr = NOTICE) {
      const { proc, sent } = await start();
      proc.stderr.emit('data', Buffer.from(stderr));
      proc.stdout.emit('data', Buffer.from(stdout.join('\n')));
      proc.emit('close', exitCode);
      return sent();
    }

    it('is no error when the run answers', async () => {
      expect(await run(0, [UNKNOWN_MODEL, RETRY, ANSWER, '{"type":"turn.completed"}'])).toEqual([
        { type: 'chunk', text: 'Yes.' },
        { type: 'done', exitCode: 0 },
      ]);
    });

    it('leaves only the reason, on one line, when the run fails', async () => {
      const reason = '{\n  "error": "No such model"\n}';
      const failed = JSON.stringify({ type: 'turn.failed', error: { message: reason } });
      expect(await run(1, [UNKNOWN_MODEL, RETRY, failed])).toEqual([
        { type: 'error', text: '{ "error": "No such model" }' },
        { type: 'done', exitCode: 1 },
      ]);
    });

    it('is the reason when the run fails without naming one', async () => {
      expect(await run(2, [], "error: unexpected argument '--effort' found\n")).toEqual([
        { type: 'error', text: "error: unexpected argument '--effort' found" },
        { type: 'done', exitCode: 2 },
      ]);
    });

    it('is shown when the run ends well but without an answer', async () => {
      expect(await run(0, [RETRY])).toEqual([
        { type: 'error', text: 'Reconnecting... 1/5 (stream disconnected)' },
        { type: 'done', exitCode: 0 },
      ]);
    });

    it('is named when the time runs out', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { proc, sent } = await start();
      proc.stdout.emit('data', Buffer.from(`${RETRY}\n`));
      vi.advanceTimersByTime(UNDERSTANDING_TIMEOUT_MS);
      expect(sent()).toEqual([
        {
          type: 'error',
          text: expect.stringMatching(/timed out .* Last error: Reconnecting\.\.\. 1\/5/),
        },
        { type: 'done', exitCode: 1 },
      ]);
    });

    it('explains a prompt that Codex did not take', async () => {
      const { proc, sent } = await start();
      proc.stdin.emit('error', new Error('write EPIPE'));
      proc.stderr.emit('data', Buffer.from('Error: no space left on device\n'));
      proc.emit('close', 1);
      expect(sent()).toEqual([
        { type: 'error', text: 'Error: no space left on device' },
        { type: 'done', exitCode: 1 },
      ]);
    });
  });
});

describe('consult runs', () => {
  afterEach(() => cancelConsult('consult-1'));

  async function consult(
    provider: 'claude' | 'codex',
    chosen: { model?: string; effort?: string } = {},
  ) {
    const proc = mockProc();
    const send = vi.fn();
    runConsult(
      {
        requestId: 'consult-1',
        taskId: 't1',
        prompt: 'Is this plan sound?',
        cwd: '/tmp',
        provider,
        ...chosen,
      },
      send,
    );
    await codexAnswered();
    const args = vi.mocked(spawn).mock.calls[0][1] as string[];
    const written = vi.mocked(proc.stdin.end).mock.calls[0][0] as string;
    return { proc, send, args, written };
  }

  it("runs Codex read-only with the CLI's own model, no MCP servers and no session to resume", async () => {
    const { args, written } = await consult('codex');
    expect(args).toEqual([
      'exec',
      '--json',
      '--ephemeral',
      '--sandbox',
      'read-only',
      '--skip-git-repo-check',
      '-c',
      'approval_policy="never"',
      '--web-search',
      'disabled',
      ...NO_MCP_SERVERS,
      '-',
    ]);
    expect(written.endsWith('\n\nIs this plan sound?')).toBe(true);
    expect(written).toContain('Another coding agent working in this repository is consulting you.');
  });

  it("runs Claude with read tools only, the CLI's own model and no saved session", async () => {
    const { args, proc } = await consult('claude');
    expect(args).toEqual(expect.arrayContaining(['-p', '--no-session-persistence']));
    expect(args[args.indexOf('--tools') + 1]).toBe('Read,Grep,Glob');
    expect(args).not.toContain('--model');
    expect(args).not.toContain('--effort');
    expect(args).not.toContain('Is this plan sound?');
    expect(vi.mocked(proc.stdin.end).mock.calls[0][0]).toBe('Is this plan sound?');
    expect(args[args.indexOf('--append-system-prompt') + 1]).toContain('change nothing');
  });

  it("runs Project chat's strategist on the model and level it names", async () => {
    const claude = (await consult('claude', { model: 'opus', effort: 'high' })).args;
    expect(claude.slice(claude.indexOf('--model'), claude.indexOf('--model') + 4)).toEqual([
      '--model',
      'opus',
      '--effort',
      'high',
    ]);
    cancelConsult('consult-1');
    vi.mocked(spawn).mockClear();
    const codex = (await consult('codex', { model: 'gpt-6.2-astra', effort: 'xhigh' })).args;
    expect(codex[codex.indexOf('-m') + 1]).toBe('gpt-6.2-astra');
    expect(codex[codex.indexOf('--effort') + 1]).toBe('xhigh');
  });

  it("answers with Codex's final message only, not its progress notes", async () => {
    const { proc, send } = await consult('codex');
    proc.stdout.emit(
      'data',
      Buffer.from(
        [
          '{"type":"item.completed","item":{"type":"agent_message","text":"I will read the tests first."}}',
          '{"type":"item.completed","item":{"type":"command_execution","command":"rg plan"}}',
          '{"type":"item.completed","item":{"type":"agent_message","text":"The plan is sound."}}',
          '',
        ].join('\n'),
      ),
    );
    expect(send).not.toHaveBeenCalled();
    proc.emit('close', 0);
    expect(send.mock.calls.map(([message]) => message)).toEqual([
      { type: 'chunk', text: 'The plan is sound.' },
      { type: 'done', exitCode: 0 },
    ]);
  });

  it('stops a run on cancel', async () => {
    const { proc } = await consult('codex');
    cancelConsult('consult-1');
    expect(isStopped(proc)).toBe(true);
  });

  it('stops with every other run when the app quits', async () => {
    const { proc } = await consult('claude');
    const question = mockProc();
    askAboutCode({ isDestroyed: () => true } as unknown as BrowserWindow, {
      requestId: 'question',
      channelId: 'test',
      prompt: 'Explain this code',
      cwd: '/tmp',
    });
    cancelAllAskCode();
    expect([proc, question].map(isStopped)).toEqual([true, true]);
  });
});

describe('stopping a run with everything it started', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  afterEach(() => {
    if (platform) Object.defineProperty(process, 'platform', platform);
  });

  /** Runs and cancels a consult. Returns the CLI's pid and the options it was started with. */
  async function cancelledOn(system: NodeJS.Platform, provider: 'claude' | 'codex') {
    Object.defineProperty(process, 'platform', { value: system });
    const { pid } = mockProc();
    const requestId = `cancelled-${provider}`;
    runConsult({ requestId, taskId: 't1', prompt: 'Why?', cwd: '/tmp', provider }, vi.fn());
    await codexAnswered();
    const options = vi.mocked(spawn).mock.calls[0][2];
    vi.mocked(spawn).mockClear();
    cancelConsult(requestId);
    return { pid, options };
  }

  it.each(['claude', 'codex'] as const)(
    'has Windows end the whole process tree of %s',
    async (cli) => {
      const { pid, options } = await cancelledOn('win32', cli);
      expect(spawn).toHaveBeenCalledExactlyOnceWith(
        'taskkill',
        ['/pid', String(pid), '/T', '/F'],
        expect.any(Object),
      );
      expect(kill).not.toHaveBeenCalled();
      // On Windows this would open a console window.
      expect(options.detached).toBe(false);
    },
  );

  it('leaves the pid of a CLI that has exited alone on Windows, which may have given it away', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const proc = mockProc();
    runConsult(
      { requestId: 'exited', taskId: 't1', prompt: 'Why?', cwd: '/tmp', provider: 'claude' },
      vi.fn(),
    );
    // Something it started still holds its output open, so the run is not over.
    proc.exitCode = 0;
    cancelConsult('exited');
    expect(vi.mocked(spawn).mock.calls.map(([command]) => command)).toEqual(['claude']);
  });

  it.each(['claude', 'codex'] as const)(
    'signals the process group of %s elsewhere',
    async (cli) => {
      const { pid, options } = await cancelledOn('darwin', cli);
      expect(kill).toHaveBeenCalledWith(-pid, 'SIGTERM');
      // Without a group of its own, the signal would reach nothing.
      expect(options.detached).toBe(true);
      expect(spawn).not.toHaveBeenCalled();
    },
  );
});

describe('isStructuredPurpose', () => {
  it('accepts only the JSON-schema purposes the AskAboutCode handler allows', () => {
    expect(isStructuredPurpose('tour')).toBe(true);
    expect(isStructuredPurpose('understand')).toBe(true);
    expect(isStructuredPurpose('evidence')).toBe(false);
    expect(isStructuredPurpose('task-name')).toBe(true);
    expect(isStructuredPurpose('brief')).toBe(false);
    expect(isStructuredPurpose('review')).toBe(true);
    expect(isStructuredPurpose('understand-code')).toBe(true);
    expect(isStructuredPurpose('tour-code')).toBe(true);
    expect(isStructuredPurpose('card')).toBe(true);
    expect(isStructuredPurpose('card-layout')).toBe(true);
    expect(isStructuredPurpose('resources')).toBe(true);
    expect(isStructuredPurpose('plan')).toBe(false);
    expect(isStructuredPurpose(undefined)).toBe(false);
  });
});

describe('Resources panel attribution', () => {
  it.each(['claude', 'codex'] as const)(
    'counts a %s helper toward its task until it exits',
    async (provider) => {
      const proc = mockProc();
      const win = {
        isDestroyed: () => false,
        webContents: { send: vi.fn() },
      } as unknown as BrowserWindow;
      askAboutCode(win, {
        requestId: `owned-${provider}`,
        channelId: 'test',
        prompt: 'Explain this code',
        cwd: '/tmp',
        provider,
        taskId: 'task-1',
      });
      await codexAnswered();
      const ofTheRun = () => getOwnedProcessRoots().filter(({ pid }) => pid === proc.pid);
      expect(ofTheRun()).toEqual([{ pid: proc.pid, owner: { kind: 'task', taskId: 'task-1' } }]);
      proc.emit('exit', 0, null);
      proc.emit('close', 0);
      expect(ofTheRun()).toEqual([]);
    },
  );
});
