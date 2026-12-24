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

vi.mock('child_process', () => ({ spawn: vi.fn() }));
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
  vi.fn(async (_command: string, _cwd: string, _env: NodeJS.ProcessEnv) => NO_MCP_SERVERS),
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
  cancelAskAboutCode,
  cancelConsult,
  runConsult,
} from './ask-code.js';
import { isStructuredPurpose, type AskCodePurpose } from './ask-code-purpose.js';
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

function mockProc() {
  const proc = Object.assign(new EventEmitter(), {
    stdin: Object.assign(new EventEmitter(), { end: vi.fn() }),
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    kill: vi.fn(),
  });
  vi.mocked(spawn).mockReturnValue(proc as unknown as ChildProcess);
  return proc;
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
        expect(proc.kill).not.toHaveBeenCalled();
        vi.advanceTimersByTime(timeoutMs - 120_000);
      }
      expect(send).toHaveBeenCalledWith('channel:test', {
        type: 'error',
        text: `Request timed out after ${timeoutMs / 60_000} minutes.`,
      });
      expect(proc.kill).toHaveBeenCalledWith('SIGTERM');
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
      expect(proc.kill).toHaveBeenCalledWith('SIGTERM');
      proc.emit('close', null);
      expect(send.mock.calls.map(([, message]) => message)).toEqual([
        { type: 'error', text: 'Could not send the prompt: broken pipe' },
        { type: 'done', exitCode: 1 },
      ]);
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
    return vi.mocked(spawn).mock.calls[0][1] as string[];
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
      cancelAskAboutCode(requestId);
      const { calls } = vi.mocked(spawn).mock;
      const [, args, options] = calls[calls.length - 1] ?? [];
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
    expect(codexNoMcpServers).toHaveBeenCalledWith('codex', '/app-data/helper-cwd', options.env);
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

describe.each(['claude', 'codex'] as const)('what %s prints to stderr', (provider) => {
  afterEach(() => cancelAskAboutCode('stderr'));

  async function run() {
    const proc = mockProc();
    const send = vi.fn();
    const win = { isDestroyed: () => false, webContents: { send } } as unknown as BrowserWindow;
    askAboutCode(win, {
      requestId: 'stderr',
      channelId: 'test',
      prompt: 'Explain this code',
      cwd: '/tmp',
      provider,
      purpose: 'understand',
    });
    await codexAnswered();
    return { proc, sent: () => send.mock.calls.map(([, message]) => message) };
  }

  it('is dropped when the run worked', async () => {
    const { proc, sent } = await run();
    proc.stderr.emit('data', Buffer.from('Warning: a setting is deprecated.\n'));
    proc.emit('close', 0);
    expect(sent()).toEqual([{ type: 'done', exitCode: 0 }]);
  });

  it('is the reason when the run failed', async () => {
    const { proc, sent } = await run();
    proc.stderr.emit('data', Buffer.from(`${'x'.repeat(5_000)}\nError loading `));
    proc.stderr.emit('data', Buffer.from('config.toml: unknown key\n'));
    expect(sent()).toEqual([]);
    proc.emit('close', 1);
    expect(sent()).toEqual([
      {
        type: 'error',
        text: expect.stringMatching(/^x+\nError loading config\.toml: unknown key$/),
      },
      { type: 'done', exitCode: 1 },
    ]);
    // Only its end is kept, where the reason is.
    expect(sent()[0].text.length).toBeLessThanOrEqual(4_000);
  });

  it('says why the CLI left a large prompt unread', async () => {
    const { proc, sent } = await run();
    proc.stdin.emit('error', new Error('write EPIPE'));
    proc.stderr.emit('data', Buffer.from('Error loading config.toml: unknown key\n'));
    proc.emit('close', 1);
    expect(sent()).toEqual([
      { type: 'error', text: 'Error loading config.toml: unknown key' },
      { type: 'done', exitCode: 1 },
    ]);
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
    expect(codexNoMcpServers).toHaveBeenCalledWith('codex', '/tmp', options.env);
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
      '-c',
      'approval_policy="never"',
      '--sandbox',
      'read-only',
      '--skip-git-repo-check',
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

  it('turns JSONL agent messages into chunks and reports errors', async () => {
    const { proc, send } = await start('gpt-5.5');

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
    expect(send.mock.calls.map(([, message]) => message)).toEqual([
      { type: 'chunk', text: 'First half ' },
    ]);

    // The split line is completed by the next chunk, and the last line on close.
    proc.stdout.emit(
      'data',
      Buffer.from('age","text":"second half"}}\n{"type":"error","message":"rate limited"}'),
    );
    proc.emit('close', 1);
    expect(send.mock.calls.map(([, message]) => message)).toEqual([
      { type: 'chunk', text: 'First half ' },
      { type: 'chunk', text: 'second half' },
      { type: 'error', text: 'rate limited' },
      { type: 'done', exitCode: 1 },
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

  describe('what Codex reports on the way', () => {
    /** Printed by 0.180.0 in each run that may ask for approvals. */
    const NOTICE = [
      'WARNING: This thread is configured to ask a human for approval. `codex exec` runs non-interactively and immediately rejects approval requests it receives.',
      '- To review requests yourself, run this turn from the TUI.',
      '',
    ].join('\n');
    const WARNING = {
      type: 'item.completed',
      item: { type: 'error', message: 'Model metadata for `gpt-7` not found.' },
    };
    const RECONNECT = { type: 'error', message: 'Reconnecting... 1/5 (stream disconnected)' };

    async function finish(events: object[], exitCode: number) {
      const { proc, sent } = await start();
      proc.stderr.emit('data', Buffer.from(NOTICE));
      proc.stdout.emit(
        'data',
        Buffer.from(events.map((event) => `${JSON.stringify(event)}\n`).join('')),
      );
      proc.emit('close', exitCode);
      return sent();
    }

    it('stays out of an answer it got to', async () => {
      const answer = {
        type: 'item.completed',
        item: { type: 'agent_message', text: 'The answer.' },
      };
      const events = [WARNING, RECONNECT, answer, { type: 'turn.completed' }];
      expect(await finish(events, 0)).toEqual([
        { type: 'chunk', text: 'The answer.' },
        { type: 'done', exitCode: 0 },
      ]);
    });

    it('gives way to why the turn failed, on one line', async () => {
      const message = '{\n    "error": {\n        "message": "No such model."\n    }\n}';
      const events = [WARNING, RECONNECT, { type: 'turn.failed', error: { message } }];
      expect(await finish(events, 1)).toEqual([
        { type: 'error', text: '{ "error": { "message": "No such model." } }' },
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
      '-c',
      'approval_policy="never"',
      '--ephemeral',
      '--sandbox',
      'read-only',
      '--skip-git-repo-check',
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
    expect(proc.kill).toHaveBeenCalled();
  });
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
      const proc = Object.assign(mockProc(), { pid: 4242 });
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
      expect(getOwnedProcessRoots()).toEqual([
        { pid: 4242, owner: { kind: 'task', taskId: 'task-1' } },
      ]);
      proc.emit('exit', 0, null);
      proc.emit('close', 0);
      expect(getOwnedProcessRoots()).toEqual([]);
    },
  );
});
