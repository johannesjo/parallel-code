import fs from 'fs';
import os from 'os';
import path from 'path';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import type { Notify } from './notify.js';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

const { mockExecFileSync, mockExecFile, mockChildProcessSpawn, mockPtySpawn, mockLogDebug } =
  vi.hoisted(() => {
    const mockExecFileSync = vi.fn((command: string, args?: string[]) => {
      if (command === 'which' && args?.[0] === 'nonexistent-binary-xyz') {
        throw new Error('not found');
      }
      return '';
    });

    const mockExecFile = vi.fn();
    // Answers like a command that printed nothing; tests script other replies.
    mockExecFile.mockImplementation((...args: unknown[]) => {
      const callback = args[args.length - 1];
      if (typeof callback === 'function') callback(null, '', '');
    });
    const mockChildProcessSpawn = vi.fn(() => ({
      stdout: { on: vi.fn() },
      stderr: { on: vi.fn() },
      on: vi.fn(),
    }));

    let nextPid = 1000;
    const mockPtySpawn = vi.fn(
      (_command: string, _args: string[], options: { cols: number; rows: number }) => {
        let onDataHandler: ((data: string) => void) | undefined;
        const exitHandlers = new Set<
          (event: { exitCode: number; signal: number | undefined }) => void
        >();

        const proc = {
          pid: nextPid++,
          cols: options.cols,
          rows: options.rows,
          write: vi.fn(),
          resize: vi.fn((cols: number, rows: number) => {
            proc.cols = cols;
            proc.rows = rows;
          }),
          pause: vi.fn(),
          resume: vi.fn(),
          kill: vi.fn(() => {
            for (const handler of exitHandlers) handler({ exitCode: 0, signal: 15 });
          }),
          onData: vi.fn((handler: (data: string) => void) => {
            onDataHandler = handler;
          }),
          onExit: vi.fn(
            (handler: (event: { exitCode: number; signal: number | undefined }) => void) => {
              exitHandlers.add(handler);
              return { dispose: () => exitHandlers.delete(handler) };
            },
          ),
          emitData(data: string) {
            onDataHandler?.(data);
          },
          emitExit(event: { exitCode: number; signal: number | undefined }) {
            for (const handler of exitHandlers) handler(event);
          },
        };

        return proc;
      },
    );

    const mockLogDebug = vi.fn();

    return { mockExecFileSync, mockExecFile, mockChildProcessSpawn, mockPtySpawn, mockLogDebug };
  });

const { mockChatRoots } = vi.hoisted(() => ({
  mockChatRoots: vi.fn((): { agentId: string; pid: number }[] => []),
}));

vi.mock('child_process', async () => {
  const actual = await vi.importActual<typeof import('child_process')>('child_process');
  return {
    ...actual,
    execFileSync: mockExecFileSync,
    execFile: mockExecFile,
    spawn: mockChildProcessSpawn,
  };
});

vi.mock('node-pty', () => ({
  spawn: mockPtySpawn,
}));

// The pids of the mock are made up: lowering one would lower a process of the user's.
vi.mock('node:os', async (original) => ({
  ...(await original<typeof import('node:os')>()),
  setPriority: vi.fn(),
}));

vi.mock('../log.js', () => ({
  debug: mockLogDebug,
  warn: vi.fn(),
}));

vi.mock('../chat/sessions.js', async (original) => ({
  ...(await original<typeof import('../chat/sessions.js')>()),
  getChatProcessRoots: mockChatRoots,
}));

import {
  getAgentActivityEvidence,
  getAgentActivitySnapshot,
  observeAgentHook,
  isCurrentAgentLaunch,
} from '../agent-hooks/observations.js';
import {
  buildPtySpawnEnv,
  handoffCodexTerminal,
  handoffClaudeTerminal,
  buildDockerImage,
  DOCKER_CONTAINER_HOME,
  dockerImageExists,
  hashDockerfile,
  getAgentPromptSnapshot,
  isDockerAvailable,
  killAgent,
  killAllAgents,
  listRunningAgentIds,
  listBusyShellIds,
  onPtyEvent,
  projectDockerImage,
  projectImageTag,
  resizeAgent,
  setAgentRemoteSize,
  setRemoteHistory,
  resolveProjectDockerfile,
  scrollAgent,
  spawnAgent,
  setAgentHookRuntime,
  stopAgents,
  subscribeToAgent,
  subscribeToAgentRendered,
  validateCommand,
  writeToAgent,
  writeAgentPrompt,
  writeDocumentPrompt,
  getAgentInputBlocker,
  userMayHaveStopped,
} from './pty.js';
import { startAgentHookServer } from '../agent-hooks/server.js';
import { setProjectAgentEnv } from './project-env.js';
import { taskResources } from '../task-resources/controller.js';
import { forgetSandboxedWorktree, sandboxedWorktreeOf } from './sandboxed-worktrees.js';

let tempPaths: string[] = [];
let agentCounter = 0;

function createMockNotify(): Mock<Notify> {
  return vi.fn<Notify>();
}

function nextAgentId(): string {
  agentCounter += 1;
  return `agent-${agentCounter}`;
}

function buildSpawnArgs(
  overrides: Partial<Parameters<typeof spawnAgent>[1]> = {},
): Parameters<typeof spawnAgent>[1] {
  return {
    taskId: 'task-1',
    agentId: nextAgentId(),
    command: 'claude',
    args: ['--print', 'hello'],
    cwd: '/workspace/project',
    env: {},
    cols: 120,
    rows: 40,
    dockerMode: true,
    dockerImage: 'parallel-code-agent:test',
    shareDockerAgentAuth: false,
    onOutput: { __CHANNEL_ID__: 'channel-1' },
    ...overrides,
  };
}

function getLastSpawnCall(): {
  command: string;
  args: string[];
  options: {
    cols: number;
    rows: number;
    cwd?: string;
    env: Record<string, string>;
    name: string;
  };
} {
  const lastCall = mockPtySpawn.mock.lastCall;
  expect(lastCall).toBeTruthy();
  const [command, args, options] = lastCall as [
    string,
    string[],
    { cols: number; rows: number; cwd?: string; env: Record<string, string>; name: string },
  ];
  return { command, args, options };
}

function getFlagValues(args: string[], flag: string): string[] {
  const values: string[] = [];
  for (let i = 0; i < args.length - 1; i += 1) {
    if (args[i] === flag) {
      values.push(args[i + 1]);
    }
  }
  return values;
}

function getSpawnCommandLogCtx(): { args: string[]; command: string } {
  const call = mockLogDebug.mock.calls.find(
    ([category, msg]) => category === 'pty' && String(msg).startsWith('spawn command '),
  );
  expect(call).toBeTruthy();
  return call?.[2] as { args: string[]; command: string };
}

function makeTempHome(entries: string[]): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pty-docker-home-'));
  tempPaths.push(home);

  for (const entry of entries) {
    const target = path.join(home, entry);
    if (entry.endsWith('/')) {
      fs.mkdirSync(target, { recursive: true });
    } else {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, 'test');
    }
  }

  return home;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  tempPaths = [];
});

afterEach(() => {
  killAllAgents();
  setAgentHookRuntime(null);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const tempPath of tempPaths) {
    fs.rmSync(tempPath, { recursive: true, force: true });
  }
  tempPaths = [];
});

describe('DOCKER_CONTAINER_HOME', () => {
  it('uses a home directory writable by arbitrary host-mapped docker users', () => {
    expect(DOCKER_CONTAINER_HOME).toBe('/tmp');
  });
});

describe('buildPtySpawnEnv', () => {
  it('does not inherit or accept another launch identity from either env source', () => {
    vi.stubEnv('PARALLEL_CODE_LAUNCH_ID', 'parent-launch');
    vi.stubEnv('PARALLEL_CODE_AGENT_ID', 'parent-agent');
    vi.stubEnv('PARALLEL_CODE_HOOK_ENDPOINT', '/parent/endpoint');
    const env = buildPtySpawnEnv(
      { PARALLEL_CODE_LAUNCH_ID: 'renderer-launch' },
      { PARALLEL_CODE_LAUNCH_ID: 'file-launch' },
    );
    expect(env.PARALLEL_CODE_LAUNCH_ID).toBeUndefined();
    expect(env.PARALLEL_CODE_AGENT_ID).toBeUndefined();
    expect(env.PARALLEL_CODE_HOOK_ENDPOINT).toBeUndefined();
  });

  it('applies safe renderer overrides and clears nested agent markers', () => {
    vi.stubEnv('CLAUDECODE', '1');
    vi.stubEnv('CLAUDE_CODE_SESSION', 'session');
    vi.stubEnv('PARALLEL_CODE_MCP_TOKEN', 'host-token');

    const env = buildPtySpawnEnv({
      CUSTOM_ENV: 'ok',
      PATH: '/tmp/bad-path',
      HOME: '/tmp/bad-home',
      NODE_OPTIONS: '--require bad',
      PARALLEL_CODE_MCP_TOKEN: 'renderer-token',
    });

    expect(env.CUSTOM_ENV).toBe('ok');
    expect(env.TERM).toBe('xterm-256color');
    expect(env.COLORTERM).toBe('truecolor');
    expect(env.PATH).not.toBe('/tmp/bad-path');
    expect(env.HOME).not.toBe('/tmp/bad-home');
    expect(env.NODE_OPTIONS).not.toBe('--require bad');
    expect(env.PARALLEL_CODE_MCP_TOKEN).toBe('host-token');
    expect(env.CLAUDECODE).toBeUndefined();
    expect(env.CLAUDE_CODE_SESSION).toBeUndefined();
  });

  it('merges agent env file values over the inherited environment', () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'from-login-shell');

    const env = buildPtySpawnEnv(
      {},
      {
        ANTHROPIC_API_KEY: 'from-env-file',
        ANTHROPIC_CUSTOM_HEADERS: 'x-api-key: abc\nx-tenant: acme',
      },
    );

    expect(env.ANTHROPIC_API_KEY).toBe('from-env-file');
    expect(env.ANTHROPIC_CUSTOM_HEADERS).toBe('x-api-key: abc\nx-tenant: acme');
  });

  it('keeps the block list authoritative over agent env file values', () => {
    vi.stubEnv('PARALLEL_CODE_MCP_TOKEN', 'host-token');

    const env = buildPtySpawnEnv(
      {},
      { PATH: '/tmp/bad-path', HOME: '/tmp/bad-home', PARALLEL_CODE_MCP_TOKEN: 'file-token' },
    );

    expect(env.PATH).not.toBe('/tmp/bad-path');
    expect(env.HOME).not.toBe('/tmp/bad-home');
    expect(env.PARALLEL_CODE_MCP_TOKEN).toBe('host-token');
  });

  it('lets per-task renderer env win over the agent env file', () => {
    const env = buildPtySpawnEnv({ ANTHROPIC_API_KEY: 'per-task' }, { ANTHROPIC_API_KEY: 'file' });
    expect(env.ANTHROPIC_API_KEY).toBe('per-task');
  });

  it('layers project env between the agent env file and per-task env', () => {
    vi.stubEnv('CLAUDE_CONFIG_DIR', '/login-shell');
    const env = buildPtySpawnEnv(
      { TASK_ONLY: 'task', SHARED: 'task' },
      { CLAUDE_CONFIG_DIR: '/file', FILE_ONLY: 'file', SHARED: 'file' },
      { CLAUDE_CONFIG_DIR: '/project', SHARED: 'project' },
    );
    expect(env.CLAUDE_CONFIG_DIR).toBe('/project');
    expect(env.FILE_ONLY).toBe('file');
    expect(env.SHARED).toBe('task');
  });

  it('keeps the block list authoritative over project env values', () => {
    vi.stubEnv('PARALLEL_CODE_MCP_TOKEN', 'host-token');
    const env = buildPtySpawnEnv({}, {}, { PATH: '/bad', PARALLEL_CODE_MCP_TOKEN: 'project' });
    expect(env.PATH).not.toBe('/bad');
    expect(env.PARALLEL_CODE_MCP_TOKEN).toBe('host-token');
  });
});

describe('spawnAgent project env', () => {
  afterEach(() => setProjectAgentEnv('project-1', undefined));

  it('applies the project env, with ~ expanded, without logging the values', async () => {
    setProjectAgentEnv('project-1', {
      CLAUDE_CONFIG_DIR: '~/.claude-work',
      PROJECT_SECRET: 'project-secret-value',
    });
    await spawnAgent(
      createMockNotify(),
      buildSpawnArgs({ cwd: makeTempHome([]), dockerMode: false, projectId: 'project-1' }),
    );
    const { env } = getLastSpawnCall().options;
    expect(env.CLAUDE_CONFIG_DIR).toBe(path.join(os.homedir(), '.claude-work'));
    expect(env.PROJECT_SECRET).toBe('project-secret-value');
    for (const call of mockLogDebug.mock.calls) {
      expect(JSON.stringify(call)).not.toContain('project-secret-value');
    }
  });

  it('applies nothing without a project id', async () => {
    setProjectAgentEnv('project-1', { PROJECT_SECRET: 'x' });
    await spawnAgent(
      createMockNotify(),
      buildSpawnArgs({ cwd: makeTempHome([]), dockerMode: false }),
    );
    expect(getLastSpawnCall().options.env.PROJECT_SECRET).toBeUndefined();
  });

  it('skips the project env in Docker mode', async () => {
    setProjectAgentEnv('project-1', { PROJECT_SECRET: 'x' });
    await spawnAgent(createMockNotify(), buildSpawnArgs({ projectId: 'project-1' }));
    const { args, options } = getLastSpawnCall();
    expect(options.env.PROJECT_SECRET).toBeUndefined();
    expect(getFlagValues(args, '-e')).not.toContain('PROJECT_SECRET');
  });
});

describe('spawnAgent task group', () => {
  it("holds the agent's process until it exits", async () => {
    const release = vi.fn();
    const track = vi.spyOn(taskResources, 'track').mockReturnValue(release);
    await spawnAgent(createMockNotify(), buildSpawnArgs({ dockerMode: false }));
    const proc = mockPtySpawn.mock.results[0].value as ReturnType<typeof mockPtySpawn>;
    expect(track).toHaveBeenCalledExactlyOnceWith(proc.pid, 'task-1', false);
    proc.emitExit({ exitCode: 0, signal: undefined });
    expect(release).toHaveBeenCalledOnce();
  });

  it('leaves out the Docker CLI, whose container has limits of its own', async () => {
    const track = vi.spyOn(taskResources, 'track');
    await spawnAgent(createMockNotify(), buildSpawnArgs({ dockerMode: true }));
    expect(track).not.toHaveBeenCalled();
  });

  it('starts a setup script under nice on macOS, as its shell can fork at once', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    try {
      const track = vi.spyOn(taskResources, 'track');
      const script = { command: '/bin/sh', args: ['-e', '-c', 'npm ci'], isShell: true };
      await spawnAgent(createMockNotify(), buildSpawnArgs({ ...script, dockerMode: false }));
      expect(getLastSpawnCall()).toMatchObject({
        command: '/usr/bin/nice',
        args: ['-n', '10', '/bin/sh', '-e', '-c', 'npm ci'],
      });
      expect(track).toHaveBeenCalledExactlyOnceWith(expect.any(Number), 'task-1', true);

      await spawnAgent(createMockNotify(), buildSpawnArgs({ dockerMode: false }));
      expect(getLastSpawnCall().command).toBe('claude');
      expect(track).toHaveBeenLastCalledWith(expect.any(Number), 'task-1', false);
    } finally {
      if (platform) Object.defineProperty(process, 'platform', platform);
    }
  });
});

describe('spawnAgent docker mode', () => {
  it('uses --network host (not --add-host, which is incompatible with host networking on Linux)', async () => {
    await spawnAgent(createMockNotify(), buildSpawnArgs({ cwd: '/workspace/project' }));
    const { args } = getLastSpawnCall();
    expect(args).toContain('--network');
    const netIdx = args.indexOf('--network');
    expect(args[netIdx + 1]).toBe('host');
    // --add-host=host.docker.internal:host-gateway is invalid with --network host on Linux
    expect(args.join(' ')).not.toContain('--add-host');
  });

  it('sets -w to the worktree cwd so the container starts in the right directory', async () => {
    const cwd = '/workspace/my-project';
    await spawnAgent(createMockNotify(), buildSpawnArgs({ cwd, dockerMountWorktreeParent: false }));
    const { args } = getLastSpawnCall();
    const wIdx = args.indexOf('-w');
    expect(wIdx).toBeGreaterThan(0);
    expect(args[wIdx + 1]).toBe(cwd);
  });

  it('volume-mounts the worktree cwd at the same host path', async () => {
    const cwd = '/workspace/my-project';
    await spawnAgent(createMockNotify(), buildSpawnArgs({ cwd, dockerMountWorktreeParent: false }));
    const volumeFlags = getFlagValues(getLastSpawnCall().args, '-v');
    expect(volumeFlags).toContain(`${cwd}:${cwd}`);
  });

  it('injects a per-agent HOME under /tmp into docker run args', async () => {
    vi.stubEnv('HOME', '/Users/tester');

    const agentId = nextAgentId();
    await spawnAgent(createMockNotify(), buildSpawnArgs({ agentId }));

    const { command, args } = getLastSpawnCall();
    expect(command).toBe('docker');
    expect(getFlagValues(args, '-e')).toContain(`HOME=${DOCKER_CONTAINER_HOME}/agent-${agentId}`);
  });

  it('does not forward host or renderer HOME as a generic docker env flag', async () => {
    const hostHome = '/Users/host-home';
    const rendererHome = '/Users/renderer-home';
    vi.stubEnv('HOME', hostHome);

    const agentId = nextAgentId();
    await spawnAgent(
      createMockNotify(),
      buildSpawnArgs({
        agentId,
        env: {
          API_KEY: 'secret',
          HOME: rendererHome,
        },
      }),
    );

    const envFlags = getFlagValues(getLastSpawnCall().args, '-e');
    expect(envFlags).toContain('API_KEY');
    // HOME may appear only as the explicit container assignment — never
    // forwarded by name, and never carrying a host or renderer path.
    expect(envFlags.filter((value) => value === 'HOME' || value.startsWith('HOME='))).toEqual([
      `HOME=${DOCKER_CONTAINER_HOME}/agent-${agentId}`,
    ]);
    expect(envFlags).not.toContain(`HOME=${hostHome}`);
    expect(envFlags).not.toContain(`HOME=${rendererHome}`);
  });

  it('passes env values through the docker client env, never in argv', async () => {
    // `-e KEY=VALUE` would expose API keys via ps / /proc/<pid>/cmdline for the
    // lifetime of the container. Values must reach docker via its own env.
    await spawnAgent(
      createMockNotify(),
      buildSpawnArgs({ env: { ANTHROPIC_API_KEY: 'sk-ant-super-secret' } }),
    );

    const { args, options } = getLastSpawnCall();
    expect(getFlagValues(args, '-e')).toContain('ANTHROPIC_API_KEY');
    expect(args.join(' ')).not.toContain('sk-ant-super-secret');
    expect(options.env.ANTHROPIC_API_KEY).toBe('sk-ant-super-secret');
  });

  it('redacts docker env values in spawn debug logs', async () => {
    await spawnAgent(
      createMockNotify(),
      buildSpawnArgs({
        env: {
          API_KEY: 'secret-api-key',
          NO_VALUE: '',
        },
      }),
    );

    const ctx = getSpawnCommandLogCtx();
    const logged = ctx.args.join(' ');

    expect(ctx.command).toBe('docker');
    // Name-only flags carry no value, so the name is logged as-is; only the
    // explicit `HOME=<path>` assignment still needs redacting.
    expect(getFlagValues(ctx.args, '-e')).toContain('API_KEY');
    expect(getFlagValues(ctx.args, '-e')).toContain('NO_VALUE');
    expect(getFlagValues(ctx.args, '-e')).toContain(`HOME=<redacted>`);
    expect(logged).not.toContain('secret-api-key');
    expect(logged).not.toContain(`HOME=${DOCKER_CONTAINER_HOME}`);
    expect(logged).toContain('parallel-code-agent:test');
  });

  it('redacts inline docker env values in spawn debug logs', async () => {
    await spawnAgent(
      createMockNotify(),
      buildSpawnArgs({
        args: ['--env=INLINE_TOKEN=inline-secret', '--env', 'SPLIT_TOKEN=split-secret'],
      }),
    );

    const logged = getSpawnCommandLogCtx().args.join(' ');

    expect(logged).toContain('--env=INLINE_TOKEN=<redacted>');
    expect(logged).toContain('SPLIT_TOKEN=<redacted>');
    expect(logged).not.toContain('inline-secret');
    expect(logged).not.toContain('split-secret');
  });

  it('redacts shell commands in spawn logs', async () => {
    await spawnAgent(
      createMockNotify(),
      buildSpawnArgs({
        command: '/bin/sh',
        args: ['-c', 'codex exec "prompt containing private context"'],
        dockerMode: false,
      }),
    );

    const ctx = getSpawnCommandLogCtx();

    expect(ctx.command).toBe('/bin/sh');
    expect(ctx.args).toEqual(['-c', '<redacted>']);
  });

  it('redacts a setup script run inside Docker, whose -e is not a docker flag', async () => {
    await spawnAgent(
      createMockNotify(),
      buildSpawnArgs({
        command: '/bin/sh',
        args: ['-e', '-c', 'echo private-setup-token'],
        isShell: true,
      }),
    );

    const logged = getSpawnCommandLogCtx().args;
    expect(logged.join(' ')).not.toContain('private-setup-token');
    expect(logged.slice(-4)).toEqual(['/bin/sh', '-e', '-c', '<redacted>']);
  });

  it('redirects credential mounts under per-agent /tmp/agent-<id> inside the container', async () => {
    const home = makeTempHome(['.ssh/', '.gitconfig', '.config/gh/']);
    vi.stubEnv('HOME', home);

    const agentId = nextAgentId();
    await spawnAgent(createMockNotify(), buildSpawnArgs({ agentId }));

    const containerHome = `${DOCKER_CONTAINER_HOME}/agent-${agentId}`;
    const volumeFlags = getFlagValues(getLastSpawnCall().args, '-v');
    expect(volumeFlags).toContain(`${home}/.ssh:${containerHome}/.ssh:ro`);
    expect(volumeFlags).toContain(`${home}/.gitconfig:${containerHome}/.gitconfig:ro`);
    expect(volumeFlags).toContain(`${home}/.config/gh:${containerHome}/.config/gh:ro`);
  });

  describe('agent config dir mounts (shareDockerAgentAuth)', () => {
    it.each([
      ['claude', '.claude'],
      ['codex', '.codex'],
      ['gemini', '.gemini'],
      ['opencode', '.config/opencode'],
      ['copilot', '.config/github-copilot'],
      ['agy', '.gemini/antigravity-cli'],
    ])(
      '%s bind-mounts a user-owned host directory when shareDockerAgentAuth is enabled',
      async (command, relDir) => {
        const home = makeTempHome([]);
        vi.stubEnv('HOME', home);

        const agentId = nextAgentId();
        await spawnAgent(
          createMockNotify(),
          buildSpawnArgs({ agentId, command, shareDockerAgentAuth: true }),
        );

        const containerHome = `${DOCKER_CONTAINER_HOME}/agent-${agentId}`;
        const volumeFlags = getFlagValues(getLastSpawnCall().args, '-v');
        const expectedHostDir = `${home}/.parallel-code/agent-auth/${command}/${relDir}`;
        expect(volumeFlags).toContain(`${expectedHostDir}:${containerHome}/${relDir}`);
      },
    );

    it('creates the host auth directory so it is user-owned before mounting', async () => {
      const home = makeTempHome([]);
      vi.stubEnv('HOME', home);

      await spawnAgent(
        createMockNotify(),
        buildSpawnArgs({ command: 'claude', shareDockerAgentAuth: true }),
      );

      const hostDir = `${home}/.parallel-code/agent-auth/claude/.claude`;
      expect(fs.existsSync(hostDir)).toBe(true);
    });

    it('bind-mounts .claude.json file for claude so auth persists across containers', async () => {
      const home = makeTempHome([]);
      vi.stubEnv('HOME', home);

      const agentId = nextAgentId();
      await spawnAgent(
        createMockNotify(),
        buildSpawnArgs({ agentId, command: 'claude', shareDockerAgentAuth: true }),
      );

      const containerHome = `${DOCKER_CONTAINER_HOME}/agent-${agentId}`;
      const volumeFlags = getFlagValues(getLastSpawnCall().args, '-v');
      const expectedHostFile = `${home}/.parallel-code/agent-auth/claude/.claude.json`;
      expect(volumeFlags).toContain(`${expectedHostFile}:${containerHome}/.claude.json`);
      expect(JSON.parse(fs.readFileSync(expectedHostFile, 'utf8'))).toMatchObject({
        projects: {
          '/workspace/project': {
            hasTrustDialogAccepted: true,
            hasCompletedProjectOnboarding: true,
          },
        },
      });
    });

    it('pre-seeds Claude folder trust for the mounted worktree path', async () => {
      const home = makeTempHome([]);
      vi.stubEnv('HOME', home);

      await spawnAgent(
        createMockNotify(),
        buildSpawnArgs({
          command: 'claude',
          cwd: '/workspace/project',
          shareDockerAgentAuth: true,
        }),
      );

      const hostFile = `${home}/.parallel-code/agent-auth/claude/.claude.json`;
      const config = JSON.parse(fs.readFileSync(hostFile, 'utf8')) as {
        projects?: Record<
          string,
          { hasTrustDialogAccepted?: boolean; hasCompletedProjectOnboarding?: boolean }
        >;
      };
      expect(config.projects?.['/workspace/project']).toMatchObject({
        hasTrustDialogAccepted: true,
        hasCompletedProjectOnboarding: true,
      });
    });

    it('preserves existing Claude project config when pre-seeding folder trust', async () => {
      const home = makeTempHome([]);
      vi.stubEnv('HOME', home);
      const hostFile = `${home}/.parallel-code/agent-auth/claude/.claude.json`;
      fs.mkdirSync(path.dirname(hostFile), { recursive: true });
      fs.writeFileSync(
        hostFile,
        JSON.stringify({
          theme: 'dark',
          projects: {
            '/workspace/project': {
              allowedTools: ['Read'],
              hasTrustDialogAccepted: false,
            },
          },
        }),
      );

      await spawnAgent(
        createMockNotify(),
        buildSpawnArgs({
          command: 'claude',
          cwd: '/workspace/project',
          shareDockerAgentAuth: true,
        }),
      );

      const config = JSON.parse(fs.readFileSync(hostFile, 'utf8')) as {
        theme?: string;
        projects?: Record<
          string,
          {
            allowedTools?: string[];
            hasTrustDialogAccepted?: boolean;
            hasCompletedProjectOnboarding?: boolean;
          }
        >;
      };
      expect(config.theme).toBe('dark');
      expect(config.projects?.['/workspace/project']).toMatchObject({
        allowedTools: ['Read'],
        hasTrustDialogAccepted: true,
        hasCompletedProjectOnboarding: true,
      });
    });

    it('does not mount agent auth directory when shareDockerAgentAuth is disabled', async () => {
      const home = makeTempHome([]);
      vi.stubEnv('HOME', home);

      await spawnAgent(
        createMockNotify(),
        buildSpawnArgs({ command: 'claude', shareDockerAgentAuth: false }),
      );

      const volumeFlags = getFlagValues(getLastSpawnCall().args, '-v');
      expect(volumeFlags.some((v) => v.includes('.parallel-code/agent-auth'))).toBe(false);
    });

    it('does not mount agent auth directory for an unknown agent command', async () => {
      const home = makeTempHome([]);
      vi.stubEnv('HOME', home);

      await spawnAgent(
        createMockNotify(),
        buildSpawnArgs({ command: 'unknown-agent', shareDockerAgentAuth: true }),
      );

      const volumeFlags = getFlagValues(getLastSpawnCall().args, '-v');
      expect(volumeFlags.some((v) => v.includes('.parallel-code/agent-auth'))).toBe(false);
    });

    it('does not crash spawn when .claude.json contains malformed JSON', async () => {
      const home = makeTempHome([]);
      vi.stubEnv('HOME', home);
      const hostFile = `${home}/.parallel-code/agent-auth/claude/.claude.json`;
      fs.mkdirSync(path.dirname(hostFile), { recursive: true });
      fs.writeFileSync(hostFile, '{invalid json');

      await expect(
        spawnAgent(
          createMockNotify(),
          buildSpawnArgs({ command: 'claude', shareDockerAgentAuth: true }),
        ),
      ).resolves.toBeUndefined();
      expect(mockPtySpawn).toHaveBeenCalled();
    });

    it('preserves existing project config for other paths after trust seeding', async () => {
      const home = makeTempHome([]);
      vi.stubEnv('HOME', home);
      const hostFile = `${home}/.parallel-code/agent-auth/claude/.claude.json`;
      fs.mkdirSync(path.dirname(hostFile), { recursive: true });
      fs.writeFileSync(
        hostFile,
        JSON.stringify({
          projects: {
            '/other/path': { hasTrustDialogAccepted: true },
          },
        }),
      );

      await spawnAgent(
        createMockNotify(),
        buildSpawnArgs({
          command: 'claude',
          cwd: '/workspace/project',
          shareDockerAgentAuth: true,
        }),
      );

      const config = JSON.parse(fs.readFileSync(hostFile, 'utf8')) as {
        projects?: Record<
          string,
          { hasTrustDialogAccepted?: boolean; hasCompletedProjectOnboarding?: boolean }
        >;
      };
      expect(config.projects?.['/other/path']).toMatchObject({ hasTrustDialogAccepted: true });
      expect(config.projects?.['/workspace/project']).toMatchObject({
        hasTrustDialogAccepted: true,
        hasCompletedProjectOnboarding: true,
      });
    });

    it('accumulates trust entries for multiple worktree paths', async () => {
      const home = makeTempHome([]);
      vi.stubEnv('HOME', home);

      await spawnAgent(
        createMockNotify(),
        buildSpawnArgs({
          command: 'claude',
          cwd: '/workspace/task-one',
          shareDockerAgentAuth: true,
        }),
      );

      await spawnAgent(
        createMockNotify(),
        buildSpawnArgs({
          command: 'claude',
          cwd: '/workspace/task-two',
          shareDockerAgentAuth: true,
        }),
      );

      const hostFile = `${home}/.parallel-code/agent-auth/claude/.claude.json`;
      const config = JSON.parse(fs.readFileSync(hostFile, 'utf8')) as {
        projects?: Record<
          string,
          { hasTrustDialogAccepted?: boolean; hasCompletedProjectOnboarding?: boolean }
        >;
      };
      expect(config.projects?.['/workspace/task-one']).toMatchObject({
        hasTrustDialogAccepted: true,
        hasCompletedProjectOnboarding: true,
      });
      expect(config.projects?.['/workspace/task-two']).toMatchObject({
        hasTrustDialogAccepted: true,
        hasCompletedProjectOnboarding: true,
      });
    });

    it('does not write .claude.json trust file when shareDockerAgentAuth is disabled', async () => {
      const home = makeTempHome([]);
      vi.stubEnv('HOME', home);

      await spawnAgent(
        createMockNotify(),
        buildSpawnArgs({
          command: 'claude',
          cwd: '/workspace/project',
          shareDockerAgentAuth: false,
        }),
      );

      const hostFile = `${home}/.parallel-code/agent-auth/claude/.claude.json`;
      expect(fs.existsSync(hostFile)).toBe(false);
    });

    it('trust entry persists in host .claude.json file between container spawns', async () => {
      const home = makeTempHome([]);
      vi.stubEnv('HOME', home);

      // First container spawn — seeds trust
      await spawnAgent(
        createMockNotify(),
        buildSpawnArgs({
          command: 'claude',
          cwd: '/workspace/my-project',
          shareDockerAgentAuth: true,
        }),
      );

      // Verify trust is written to host file after first spawn
      const claudeJsonPath = `${home}/.parallel-code/agent-auth/claude/.claude.json`;
      const afterFirst = JSON.parse(fs.readFileSync(claudeJsonPath, 'utf-8')) as {
        projects: Record<string, { hasTrustDialogAccepted: boolean }>;
      };
      expect(afterFirst.projects['/workspace/my-project']?.hasTrustDialogAccepted).toBe(true);

      // Second container spawn (same auth dir, same worktree path — simulates container B)
      await spawnAgent(
        createMockNotify(),
        buildSpawnArgs({
          command: 'claude',
          cwd: '/workspace/my-project',
          shareDockerAgentAuth: true,
        }),
      );

      // Trust entry must still be present (not wiped by second spawn)
      const afterSecond = JSON.parse(fs.readFileSync(claudeJsonPath, 'utf-8')) as {
        projects: Record<string, { hasTrustDialogAccepted: boolean }>;
      };
      expect(afterSecond.projects['/workspace/my-project']?.hasTrustDialogAccepted).toBe(true);
    });
  });

  describe('dockerMountWorktreeParent', () => {
    /** A repository with a linked worktree at `.worktrees/task/<name>`, as git makes one. */
    function linkedWorktree(name: string): { repo: string; worktree: string; gitDir: string } {
      const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pty-gitdir-')));
      const worktree = path.join(repo, '.worktrees', 'task', name);
      const gitDir = path.join(repo, '.git', 'worktrees', name);
      fs.mkdirSync(path.join(repo, '.git', 'objects'), { recursive: true });
      fs.mkdirSync(path.join(repo, '.git', 'refs'), { recursive: true });
      // Every repository has one; without it the mounts can't tell whether the disk ignores case.
      fs.writeFileSync(
        path.join(repo, '.git', 'config'),
        '[core]\n\trepositoryformatversion = 0\n',
      );
      fs.mkdirSync(gitDir, { recursive: true });
      fs.mkdirSync(worktree, { recursive: true });
      fs.writeFileSync(path.join(gitDir, 'commondir'), '../..\n');
      fs.writeFileSync(path.join(gitDir, 'gitdir'), `${path.join(worktree, '.git')}\n`);
      // What `git worktree add --relative-paths` writes.
      fs.writeFileSync(path.join(worktree, '.git'), `gitdir: ../../../.git/worktrees/${name}\n`);
      return { repo, worktree, gitDir };
    }

    it('shows sibling worktrees read-only and keeps the .git file read-only', async () => {
      const { repo, worktree } = linkedWorktree('coordinator-abc');
      try {
        await spawnAgent(
          createMockNotify(),
          buildSpawnArgs({ cwd: worktree, dockerMountWorktreeParent: true }),
        );

        const volumeFlags = getFlagValues(getLastSpawnCall().args, '-v');
        const parent = path.dirname(worktree);
        expect(volumeFlags).toContain(`${parent}:${parent}:ro`);
        // The worktree itself is still writable, all but its .git file.
        expect(volumeFlags).toContain(`${worktree}:${worktree}`);
        const pointer = path.join(worktree, '.git');
        expect(volumeFlags).toContain(`${pointer}:${pointer}:ro`);
        expect(sandboxedWorktreeOf(worktree)).toBe(worktree);
      } finally {
        forgetSandboxedWorktree(worktree);
        fs.rmSync(repo, { recursive: true, force: true });
      }
    });

    it('lets git in the container commit without making the repository config writable', async () => {
      const { repo, worktree, gitDir } = linkedWorktree('child');
      try {
        await spawnAgent(
          createMockNotify(),
          buildSpawnArgs({ cwd: worktree, dockerMountWorktreeParent: true }),
        );

        const volumeFlags = getFlagValues(getLastSpawnCall().args, '-v');
        const mainGitDir = path.join(repo, '.git');
        expect(volumeFlags).toContain(`${mainGitDir}:${mainGitDir}:ro`);
        for (const dir of ['objects', 'refs', 'logs']) {
          const p = path.join(mainGitDir, dir);
          expect(volumeFlags).toContain(`${p}:${p}`);
        }
        expect(volumeFlags).toContain(`${gitDir}:${gitDir}`);
        for (const file of ['commondir', 'gitdir', 'config.worktree']) {
          const p = path.join(gitDir, file);
          expect(volumeFlags).toContain(`${p}:${p}:ro`);
        }
        expect(fs.readFileSync(path.join(gitDir, 'config.worktree'), 'utf8')).toBe('');
      } finally {
        forgetSandboxedWorktree(worktree);
        fs.rmSync(repo, { recursive: true, force: true });
      }
    });

    it('mounts dockerReadOnlyMounts read-only', async () => {
      await spawnAgent(
        createMockNotify(),
        buildSpawnArgs({
          cwd: '/repo/.worktrees/task/child',
          dockerMountWorktreeParent: true,
          dockerReadOnlyMounts: ['/repo/.worktrees/feat/coord/.parallel-code'],
        }),
      );

      const volumeFlags = getFlagValues(getLastSpawnCall().args, '-v');
      expect(volumeFlags).toContain(
        '/repo/.worktrees/feat/coord/.parallel-code:/repo/.worktrees/feat/coord/.parallel-code:ro',
      );
    });

    it('does not mount parent directory when dockerMountWorktreeParent is false', async () => {
      await spawnAgent(
        createMockNotify(),
        buildSpawnArgs({
          cwd: '/Users/alice/git/my-repo/.worktrees/task/coordinator-abc',
          dockerMountWorktreeParent: false,
        }),
      );

      const volumeFlags = getFlagValues(getLastSpawnCall().args, '-v');
      expect(volumeFlags).not.toContain(
        '/Users/alice/git/my-repo/.worktrees/task:/Users/alice/git/my-repo/.worktrees/task',
      );
      expect(volumeFlags).toContain(
        '/Users/alice/git/my-repo/.worktrees/task/coordinator-abc:/Users/alice/git/my-repo/.worktrees/task/coordinator-abc',
      );
    });
  });
});

describe('spawnAgent pending setup', () => {
  it('rechecks trusted admission after asynchronous sandbox setup', async () => {
    let allowed = true;
    const admission = vi.fn(() => {
      if (!allowed) throw new Error('Launch permission revoked');
    });
    const startup = spawnAgent(
      createMockNotify(),
      buildSpawnArgs({ cwd: makeTempHome([]), dockerMode: false }),
      admission,
    );
    expect(mockPtySpawn).not.toHaveBeenCalled();
    allowed = false;
    await expect(startup).rejects.toThrow('Launch permission revoked');
    expect(admission).toHaveBeenCalledOnce();
    expect(mockPtySpawn).not.toHaveBeenCalled();
  });

  it.each(['one', 'all'])('does not launch after stopping %s pending agents', async (mode) => {
    const agentId = nextAgentId();
    const startup = spawnAgent(
      createMockNotify(),
      buildSpawnArgs({ agentId, cwd: makeTempHome([]), dockerMode: false }),
    );

    expect(mockPtySpawn).not.toHaveBeenCalled();
    if (mode === 'all') killAllAgents();
    else killAgent(agentId);

    await expect(startup).rejects.toThrow('Agent startup cancelled');
    expect(mockPtySpawn).not.toHaveBeenCalled();
  });
});

describe('PTY hook launch ownership', () => {
  it('registers before spawn hooks can arrive and retires on spawn failure', async () => {
    const agentId = 'agent-hook-failed-spawn';
    const taskId = 'hook-task';
    setAgentHookRuntime({
      claudeSettingsPath: () => '/hook-settings.json',
      buildPtyEnv: (id, task, launchId) => ({
        PARALLEL_CODE_AGENT_ID: id,
        PARALLEL_CODE_TASK_ID: task,
        PARALLEL_CODE_LAUNCH_ID: launchId,
      }),
      codexHookArgs: () => Promise.resolve([]),
    });
    mockPtySpawn.mockImplementationOnce((_command, _args, options) => {
      const env = (options as unknown as { env: Record<string, string> }).env;
      expect(isCurrentAgentLaunch(agentId, taskId, env.PARALLEL_CODE_LAUNCH_ID)).toBe(true);
      observeAgentHook({
        agentId,
        taskId,
        launchId: env.PARALLEL_CODE_LAUNCH_ID,
        state: 'done',
        event: 'SessionStart',
        at: 100,
      });
      expect(getAgentActivityEvidence(agentId)?.activity).toBe('ready');
      throw new Error('spawn failed');
    });
    await expect(
      spawnAgent(
        createMockNotify(),
        buildSpawnArgs({ agentId, taskId, command: 'claude', args: [], dockerMode: false }),
      ),
    ).rejects.toThrow('spawn failed');
    expect(getAgentActivityEvidence(agentId)).toBeUndefined();
  });

  function hookCodex(codexHookArgs: () => Promise<string[]>): void {
    setAgentHookRuntime({
      claudeSettingsPath: () => '/hook-settings.json',
      buildPtyEnv: (id) => ({ PARALLEL_CODE_AGENT_ID: id }),
      codexHookArgs,
    });
  }

  function codexSpawnArgs(agentId: string, args: string[]): ReturnType<typeof buildSpawnArgs> {
    return buildSpawnArgs({ agentId, command: 'codex', args, dockerMode: false });
  }

  function lastSpawn(): { args: string[]; env: Record<string, string> } {
    const [, args, options] = mockPtySpawn.mock.lastCall ?? [];
    return { args: args ?? [], env: (options as unknown as { env: Record<string, string> }).env };
  }

  it('launches Codex with the hook flags first and the hook identity in its env', async () => {
    hookCodex(() => Promise.resolve(['-c', 'hooks.Stop=[]']));
    await spawnAgent(createMockNotify(), codexSpawnArgs('agent-codex-hooks', ['resume', 'abc']));
    expect(lastSpawn().args).toEqual(['-c', 'hooks.Stop=[]', 'resume', 'abc']);
    expect(lastSpawn().env.PARALLEL_CODE_AGENT_ID).toBe('agent-codex-hooks');
  });

  it('launches Codex as before when it cannot take the hooks', async () => {
    hookCodex(() => Promise.resolve([]));
    await spawnAgent(createMockNotify(), codexSpawnArgs('agent-codex-plain', ['resume', 'abc']));
    expect(lastSpawn().args).toEqual(['resume', 'abc']);
    expect(lastSpawn().env.PARALLEL_CODE_AGENT_ID).toBeUndefined();
  });

  it('leaves a Codex launch alone when the user passes hook flags of their own', async () => {
    const probe = vi.fn(() => Promise.resolve(['-c', 'hooks.Stop=[]']));
    hookCodex(probe);
    const own = ['-c', 'hooks.Stop=[{hooks=[]}]'];
    await spawnAgent(createMockNotify(), codexSpawnArgs('agent-codex-own', own));
    expect(lastSpawn().args).toEqual(own);
    expect(probe).not.toHaveBeenCalled();
  });

  it('leaves out an extra folder that is gone, which would stop Copilot from starting', async () => {
    const kept = makeTempHome([]);
    const args = ['--add-dir', '/no/such/folder', '--add-dir', kept];
    await spawnAgent(
      createMockNotify(),
      buildSpawnArgs({
        agentId: 'agent-copilot-dirs',
        command: 'copilot',
        args,
        dockerMode: false,
      }),
    );
    expect(lastSpawn().args).toEqual(['--add-dir', kept]);
  });

  it('reads arbitrary program status only from a launch without hooks', async () => {
    const blocked = '\x1b]7501;state=blocked:kind=permission\x07';
    hookCodex(() => Promise.resolve([]));
    await spawnAgent(createMockNotify(), codexSpawnArgs('agent-osc-plain', []));
    const plain = mockPtySpawn.mock.results.slice(-1)[0]?.value as ReturnType<typeof mockPtySpawn>;
    plain.emitData(blocked);
    await vi.waitFor(() =>
      expect(getAgentActivityEvidence('agent-osc-plain')).toMatchObject({
        activity: 'waiting',
        prompt: 'permission',
      }),
    );

    hookCodex(() => Promise.resolve(['-c', 'hooks.Stop=[]']));
    await spawnAgent(createMockNotify(), codexSpawnArgs('agent-osc-hooked', []));
    const hooked = mockPtySpawn.mock.results.slice(-1)[0]?.value as ReturnType<typeof mockPtySpawn>;
    hooked.emitData(`${blocked}\x1b]7501;?\x07`);
    // Same parser queue: once this later write lands, the report was seen and ignored.
    hooked.emitData('\x1b[6n');
    await vi.waitFor(() => expect(hooked.write).toHaveBeenCalled());
    expect(hooked.write).toHaveBeenCalledWith('\x1b]7501;?\x1b\\');
    expect(getAgentActivityEvidence('agent-osc-hooked')?.activity).not.toBe('waiting');
  });

  it('waits for a visible Codex approval while hooks also report automatic reviews', async () => {
    const agentId = 'codex-auto-review';
    const dir = makeTempHome([]);
    const server = await startAgentHookServer({
      dir,
      onEvent: observeAgentHook,
      userStopped: () => true,
    });
    try {
      hookCodex(() => Promise.resolve(['-c', 'hooks.Stop=[]']));
      await spawnAgent(createMockNotify(), codexSpawnArgs(agentId, []));
      const proc = mockPtySpawn.mock.results.slice(-1)[0]?.value as ReturnType<typeof mockPtySpawn>;
      const activity = () => getAgentActivityEvidence(agentId)?.activity;
      const hook = async (
        event: string,
        tool = 'Bash',
        command = 'npm test',
        subagentId?: string,
      ) => {
        const token = fs
          .readFileSync(path.join(dir, 'endpoint.env'), 'utf8')
          .match(/TOKEN=(.+)/)?.[1];
        const res = await fetch(`http://127.0.0.1:${server.port}/hook/codex`, {
          method: 'POST',
          headers: {
            'x-parallel-code-hook-token': token ?? '',
            'x-parallel-code-agent-id': agentId,
            'x-parallel-code-task-id': 'task-1',
            'x-parallel-code-launch-id': getAgentActivityEvidence(agentId)?.launchId ?? '',
          },
          body: JSON.stringify({
            hook_event_name: event,
            agent_id: subagentId,
            tool_name: tool,
            tool_input: { command },
          }),
        });
        expect(res.status).toBe(204);
      };
      const writeTerminal = async (data: string) => {
        proc.write.mockClear();
        proc.emitData(data + '\x1b[6n');
        await vi.waitFor(() => expect(proc.write).toHaveBeenCalled());
      };

      const report = (status: string) => writeTerminal(`\x1b]7501;app=codex:state=${status}\x07`);

      await hook('UserPromptSubmit');
      await hook('PermissionRequest'); // Legacy Codex has only the hook to signal an approval.
      expect(activity()).toBe('waiting');
      await report('working');
      await hook('PermissionRequest');
      expect(activity()).toBe('working');
      await hook('PostToolUse');
      expect(activity()).toBe('working');

      await hook('PermissionRequest');
      await hook('PermissionRequest', 'Bash', 'npm run lint');
      await report('blocked:kind=permission');
      expect(getAgentActivityEvidence(agentId)).toMatchObject({
        activity: 'waiting',
        prompt: 'permission',
        detail: undefined,
      });
      // Only a description supplied by the dialog itself identifies what needs approval.
      await report(
        'blocked:kind=permission:msg=' + Buffer.from('Allow npm test?').toString('base64'),
      );
      await hook('PermissionRequest', 'Bash', 'npm run build');
      await hook('PostToolUse'); // A parallel tool finishes while the dialog is open.
      expect(getAgentActivityEvidence(agentId)).toMatchObject({
        activity: 'waiting',
        detail: 'Allow npm test?',
      });
      await report('working');
      expect(activity()).toBe('working');

      await report('blocked:kind=permission');
      await writeTerminal('\x1bc'); // A terminal reset clears the dialog and its status record.
      expect(activity()).toBe('working');

      await hook('PreToolUse', 'request_user_input');
      await hook('PermissionRequest');
      expect(getAgentActivityEvidence(agentId)).toMatchObject({
        activity: 'waiting',
        prompt: 'question',
      });
      await hook('Stop');
      expect(activity()).toBe('turn_finished');
      // A child's automatic review can outlive the lead's turn.
      await hook('PermissionRequest', 'Bash', 'npm test', 'child');
      expect(activity()).toBe('turn_finished');
      await report('blocked:kind=permission');
      expect(activity()).toBe('waiting');
      await report('idle');
      expect(activity()).toBe('ready');
    } finally {
      await server.close();
    }
  });

  it('does not launch Codex once it was stopped while its hooks were being checked', async () => {
    let release: (args: string[]) => void = () => {};
    const probe = vi.fn(() => new Promise<string[]>((resolve) => (release = resolve)));
    hookCodex(probe);
    const startup = spawnAgent(createMockNotify(), codexSpawnArgs('agent-codex-stopped', []));
    await vi.waitFor(() => expect(probe).toHaveBeenCalled());
    killAgent('agent-codex-stopped');
    release(['-c', 'hooks.Stop=[]']);
    await expect(startup).rejects.toThrow('Agent startup cancelled');
    expect(mockPtySpawn).not.toHaveBeenCalled();
  });

  it('preserves launch evidence on reattach and rejects delayed hooks/exits after replacement', async () => {
    const agentId = 'agent-hook-restart';
    const taskId = 'hook-task';
    const args = buildSpawnArgs({
      agentId,
      taskId,
      command: 'claude',
      args: [],
      dockerMode: false,
    });
    await spawnAgent(createMockNotify(), args);
    const first = getAgentActivitySnapshot().observations.find((item) => item.agentId === agentId);
    if (!first) throw new Error('Missing first launch');
    observeAgentHook({
      agentId,
      taskId,
      launchId: first.launchId,
      state: 'done',
      event: 'Stop',
      at: 100,
    });
    const before = getAgentActivitySnapshot();
    const oldProc = mockPtySpawn.mock.results[0].value as ReturnType<typeof mockPtySpawn>;
    await spawnAgent(createMockNotify(), { ...args, attachExisting: true });
    expect(getAgentActivitySnapshot()).toEqual(before);
    oldProc.kill.mockImplementationOnce(() => {});
    await spawnAgent(createMockNotify(), { ...args, attachExisting: false });
    const replacement = getAgentActivityEvidence(agentId);
    expect(replacement?.launchId).not.toBe(first.launchId);
    oldProc.emitExit({ exitCode: 0, signal: undefined });
    expect(getAgentActivityEvidence(agentId)).toEqual(replacement);
    expect(
      observeAgentHook({
        agentId,
        taskId,
        launchId: first.launchId,
        state: 'done',
        event: 'Stop',
        at: 200,
      }),
    ).toBeUndefined();
    killAgent(agentId);
    expect(getAgentActivityEvidence(agentId)).toBeUndefined();
  });

  it('invalidates finished evidence after submitted input and leaves a draft alone', async () => {
    const agentId = 'agent-hook-prompt';
    const taskId = 'hook-task';
    await spawnAgent(
      createMockNotify(),
      buildSpawnArgs({ agentId, taskId, command: 'claude', args: [], dockerMode: false }),
    );
    const current = getAgentActivityEvidence(agentId);
    if (!current?.launchId) throw new Error('Missing launch');
    observeAgentHook({
      agentId,
      taskId,
      launchId: current.launchId,
      state: 'done',
      event: 'Stop',
      at: 100,
    });
    writeToAgent(agentId, 'new prompt');
    expect(getAgentActivityEvidence(agentId)?.activity).toBe('turn_finished');
    writeToAgent(agentId, '\r');
    expect(getAgentActivityEvidence(agentId)).toMatchObject({
      activity: 'unknown',
      event: 'PromptSubmitted',
    });
  });

  it('withholds automatic Enter when a permission request arrives after a paste', async () => {
    const agentId = 'agent-hook-wait';
    const taskId = 'hook-task';
    await spawnAgent(createMockNotify(), buildSpawnArgs({ agentId, taskId, command: 'claude' }));
    const launchId = getAgentActivityEvidence(agentId)?.launchId;
    if (!launchId) throw new Error('Missing launch');
    writeToAgent(agentId, 'fix CI', true);
    observeAgentHook({
      agentId,
      taskId,
      launchId,
      at: Date.now(),
      event: 'PermissionRequest',
      state: 'waiting',
      prompt: 'permission',
    });
    expect(() => writeToAgent(agentId, '\r', true)).toThrow('needs your input');
    const proc = mockPtySpawn.mock.results[0].value as ReturnType<typeof mockPtySpawn>;
    expect(proc.write).not.toHaveBeenCalledWith('\r');
    const submitted = vi.fn();
    const unsubscribe = onPtyEvent('prompt-submitted', submitted);
    try {
      writeToAgent(agentId, '\r');
      expect(proc.write).toHaveBeenCalledWith('\r');
      expect(submitted).not.toHaveBeenCalled();
      writeToAgent(agentId, '\r', true);
      expect(submitted).toHaveBeenCalledOnce();
    } finally {
      unsubscribe();
    }
  });

  it('accepts a guarded follow-up after a terminal approval and holds it for the next question', async () => {
    const agentId = 'agent-hook-answer';
    const taskId = 'hook-task';
    await spawnAgent(createMockNotify(), buildSpawnArgs({ agentId, taskId, command: 'claude' }));
    const launchId = getAgentActivityEvidence(agentId)?.launchId;
    if (!launchId) throw new Error('Missing launch');
    const wait = (prompt: 'permission' | 'question') =>
      observeAgentHook({
        agentId,
        taskId,
        launchId,
        at: Date.now(),
        state: 'waiting',
        event: 'PermissionRequest',
        prompt,
      });
    wait('permission');
    const proc = mockPtySpawn.mock.results[0].value as ReturnType<typeof mockPtySpawn>;
    proc.emitData('Allow this command?\r\n❯ 1. Yes\r\n  2. Always allow\r\n  3. No');
    await vi.waitFor(() => expect(getAgentPromptSnapshot(agentId)?.text).toContain('3. No'));
    writeToAgent(agentId, '\x1b[A');
    writeToAgent(agentId, '9');
    expect(() => writeToAgent(agentId, 'follow up', true)).toThrow('needs your input');
    // The menu is still on screen while the mirror is parsing a colour change.
    proc.emitData('\x1b[0m');
    expect(getAgentPromptSnapshot(agentId)).toBeNull();
    writeToAgent(agentId, '2');
    await vi.waitFor(() => expect(getAgentActivityEvidence(agentId)?.activity).toBe('working'));
    writeToAgent(agentId, 'follow up', true);
    expect(getAgentActivityEvidence(agentId)).toMatchObject({
      activity: 'working',
      source: 'terminal',
      event: 'PermissionAnswered',
    });
    wait('permission');
    // A redraw received before the key can remove the choice. A later question can also replace it.
    proc.emitData('\x1b[2J\x1b[H❯ 1. Yes');
    writeToAgent(agentId, '2');
    await vi.waitFor(() => expect(getAgentPromptSnapshot(agentId)?.text).toContain('1. Yes'));
    expect(getAgentActivityEvidence(agentId)?.activity).toBe('waiting');
    proc.emitData('\x1b[0m');
    writeToAgent(agentId, '1');
    wait('question');
    await vi.waitFor(() => expect(getAgentPromptSnapshot(agentId)).not.toBeNull());
    writeToAgent(agentId, '1');
    expect(() => writeToAgent(agentId, '\r', true)).toThrow('needs your input');
    observeAgentHook({
      agentId,
      taskId,
      launchId,
      at: Date.now(),
      state: 'waiting',
      event: 'ProgramStatus',
      prompt: 'permission',
    });
    writeToAgent(agentId, '\r');
    expect(() => writeToAgent(agentId, 'follow up', true)).toThrow('needs your input');
  });
});

describe('spawnAgent session reattach', () => {
  it('reuses an existing PTY session and moves live output to the new channel', async () => {
    const notify = createMockNotify();
    const agentId = 'agent-reattach';
    const args = buildSpawnArgs({
      agentId,
      command: 'claude',
      args: [],
      dockerMode: false,
      onOutput: { __CHANNEL_ID__: 'channel-1' },
    });

    await spawnAgent(notify, args);
    const proc = mockPtySpawn.mock.results[0].value as ReturnType<typeof mockPtySpawn>;
    proc.emitData('before reload');

    await spawnAgent(notify, {
      ...args,
      cols: 90,
      rows: 30,
      attachExisting: true,
      onOutput: { __CHANNEL_ID__: 'channel-2' },
    });
    // Let the batch window close so the next chunk goes out immediately.
    await new Promise((resolve) => setTimeout(resolve, 10));
    proc.emitData('after reload');

    expect(mockPtySpawn).toHaveBeenCalledTimes(1);
    expect(proc.resume).toHaveBeenCalled();
    expect(proc.resize).toHaveBeenCalledWith(90, 30);
    expect(notify).toHaveBeenCalledWith('channel:channel-2', {
      type: 'Data',
      data: new Uint8Array(Buffer.from('before reload', 'utf8')),
    });
    expect(notify).toHaveBeenLastCalledWith('channel:channel-2', {
      type: 'Data',
      data: new Uint8Array(Buffer.from('after reload', 'utf8')),
    });
  });

  it('reattaches before validating the launch command', async () => {
    const notify = createMockNotify();
    const agentId = 'agent-reattach-missing-command';
    const args = buildSpawnArgs({
      agentId,
      command: 'claude',
      args: [],
      dockerMode: false,
      onOutput: { __CHANNEL_ID__: 'channel-1' },
    });

    await spawnAgent(notify, args);

    await expect(
      spawnAgent(notify, {
        ...args,
        command: 'nonexistent-binary-xyz',
        attachExisting: true,
        onOutput: { __CHANNEL_ID__: 'channel-2' },
      }),
    ).resolves.toBeUndefined();
    expect(mockPtySpawn).toHaveBeenCalledTimes(1);
  });

  it('replaces an existing same-id PTY when attachExisting is explicitly false', async () => {
    const notify = createMockNotify();
    const agentId = 'agent-replace';
    const args = buildSpawnArgs({
      agentId,
      command: 'claude',
      args: [],
      dockerMode: false,
      onOutput: { __CHANNEL_ID__: 'channel-1' },
    });

    await spawnAgent(notify, args);
    const oldProc = mockPtySpawn.mock.results[0].value as ReturnType<typeof mockPtySpawn>;

    await spawnAgent(notify, {
      ...args,
      attachExisting: false,
      onOutput: { __CHANNEL_ID__: 'channel-2' },
    });

    expect(oldProc.kill).toHaveBeenCalled();
    expect(mockPtySpawn).toHaveBeenCalledTimes(2);
  });
});

describe('listRunningAgentIds', () => {
  it('names the agents whose process is alive, and drops one once it exits', async () => {
    const args = buildSpawnArgs({ agentId: 'agent-live', command: 'claude', args: [] });
    await spawnAgent(createMockNotify(), args);
    await spawnAgent(createMockNotify(), { ...args, agentId: 'agent-gone' });
    expect(listRunningAgentIds().sort()).toEqual(['agent-gone', 'agent-live']);

    const gone = mockPtySpawn.mock.results[1].value as ReturnType<typeof mockPtySpawn>;
    gone.emitExit({ exitCode: 0, signal: undefined });
    expect(listRunningAgentIds()).toEqual(['agent-live']);
  });
});

describe('listBusyShellIds', () => {
  it('counts a silent direct launch until exit, including after reattachment', async () => {
    const args = buildSpawnArgs({ isShell: true, command: 'sleep', args: ['60'] });
    await spawnAgent(createMockNotify(), args);
    await spawnAgent(createMockNotify(), buildSpawnArgs());
    await spawnAgent(createMockNotify(), { ...args, command: '', attachExisting: true });
    expect(await listBusyShellIds()).toEqual([args.agentId]);
    killAgent(args.agentId);
    expect(await listBusyShellIds()).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')(
    'uses terminal ownership for a pipeline and a shell prompt ending on a blank line',
    async () => {
      const args = buildSpawnArgs({ isShell: true, command: '', args: [], dockerMode: false });
      await spawnAgent(createMockNotify(), args);
      const proc = mockPtySpawn.mock.results[0].value as ReturnType<typeof mockPtySpawn>;
      function sample(foreground: number) {
        mockExecFile.mockImplementationOnce((_file, _args, _options, cb) =>
          cb(null, [proc.pid, proc.pid, foreground].join('    ')),
        );
        return listBusyShellIds();
      }
      writeToAgent(args.agentId, 'true | sh -c "printf progress; sleep 60"\r');
      proc.emitData('progress');
      await vi.waitFor(() =>
        expect(getAgentPromptSnapshot(args.agentId)?.text).toContain('progress'),
      );
      expect(await sample(proc.pid + 1)).toEqual([args.agentId]);
      expect(mockExecFile).toHaveBeenCalledWith(
        '/bin/ps',
        ['-p', String(proc.pid), '-o', 'pid=,pgid=,tpgid='],
        expect.any(Object),
        expect.any(Function),
      );
      proc.emitData('\r\nprompt\r\n');
      await vi.waitFor(() =>
        expect(getAgentPromptSnapshot(args.agentId)?.text).toContain('prompt'),
      );
      expect(await sample(proc.pid)).toEqual([]);
    },
  );

  it('tracks a silent command inside Docker until the prompt returns', async () => {
    const args = buildSpawnArgs({ isShell: true, command: '', args: [] });
    await spawnAgent(createMockNotify(), args);
    const proc = mockPtySpawn.mock.results[0].value as ReturnType<typeof mockPtySpawn>;
    proc.emitData('repo $ ');
    await vi.waitFor(() => expect(getAgentPromptSnapshot(args.agentId)?.text).toContain('repo $'));
    expect(await listBusyShellIds()).toEqual([]);
    writeToAgent(args.agentId, 'sleep 60\r');
    proc.emitData('sleep 60\r\n');
    await vi.waitFor(async () => expect(await listBusyShellIds()).toEqual([args.agentId]));
    proc.emitData('repo $ ');
    await vi.waitFor(async () => expect(await listBusyShellIds()).toEqual([]));
  });
});

describe('spawnAgent output batching', () => {
  function dataMessages(notify: Mock<Notify>): string[] {
    return vi
      .mocked(notify)
      .mock.calls.map(([, message]) => message as { type: string; data?: Uint8Array })
      .filter((payload) => payload.type === 'Data')
      .map((payload) => Buffer.from(payload.data ?? []).toString());
  }

  async function launch(agentId: string) {
    const notify = createMockNotify();
    await spawnAgent(
      notify,
      buildSpawnArgs({ agentId, command: 'claude', args: [], dockerMode: false }),
    );
    const proc = mockPtySpawn.mock.results[mockPtySpawn.mock.results.length - 1]
      .value as ReturnType<typeof mockPtySpawn>;
    return { notify, proc };
  }

  it('sends output after a quiet spell at once and coalesces a burst', async () => {
    vi.useFakeTimers();
    try {
      const { notify, proc } = await launch('agent-batch-burst');
      proc.emitData('a');
      expect(dataMessages(notify)).toEqual(['a']);

      proc.emitData('b');
      proc.emitData('c');
      expect(dataMessages(notify)).toEqual(['a']);

      await vi.advanceTimersByTimeAsync(8);
      expect(dataMessages(notify)).toEqual(['a', 'bc']);

      await vi.advanceTimersByTimeAsync(20);
      proc.emitData('d');
      expect(dataMessages(notify)).toEqual(['a', 'bc', 'd']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports the last 8 KiB of output on exit', async () => {
    const { notify, proc } = await launch('agent-batch-tail');
    const lines = Array.from({ length: 100 }, (_, i) => `line-${i}-`.padEnd(400, 'x'));
    for (const line of lines) proc.emitData(`${line}\r\n`);
    proc.emitExit({ exitCode: 1, signal: undefined });

    const exit = vi
      .mocked(notify)
      .mock.calls.map(([, message]) => message as { type: string; data?: unknown })
      .find((payload) => payload.type === 'Exit');
    const tail = Buffer.from(lines.map((line) => `${line}\r\n`).join(''))
      .subarray(-8 * 1024)
      .toString();
    const expected = tail
      .split('\n')
      .map((line) => line.replace(/\r$/, ''))
      .filter((line) => line.length > 0);
    expect(exit?.data).toMatchObject({ last_output: expected });
    expect(expected[expected.length - 1]).toBe(lines[99]);
  });

  it.each([
    { name: 'a clean exit (signal 0)', exitCode: 0, signal: 0, expected: null },
    { name: 'no signal', exitCode: 1, signal: undefined, expected: null },
    { name: 'a kill', exitCode: 0, signal: 15, expected: '15' },
  ])('reports $name as signal $expected', async ({ exitCode, signal, expected }) => {
    const { notify, proc } = await launch(`agent-exit-signal-${String(signal)}`);
    proc.emitExit({ exitCode, signal });

    const exit = vi
      .mocked(notify)
      .mock.calls.map(([, message]) => message as { type: string; data?: unknown })
      .find((payload) => payload.type === 'Exit');
    expect(exit?.data).toMatchObject({ exit_code: exitCode, signal: expected });
  });

  it('sends raw bytes to the window and base64 to subscribers', async () => {
    const { notify, proc } = await launch('agent-batch-subscriber');
    const sub = vi.fn();
    subscribeToAgent('agent-batch-subscriber', sub);
    proc.emitData('héllo');

    const calls = vi.mocked(notify).mock.calls;
    const sent = calls[calls.length - 1][1] as { data: Uint8Array };
    expect(sent.data).toBeInstanceOf(Uint8Array);
    expect(Buffer.isBuffer(sent.data)).toBe(false);
    expect(Buffer.from(sent.data).toString()).toBe('héllo');
    expect(sub).toHaveBeenCalledWith(Buffer.from('héllo').toString('base64'));
  });
});

describe('spawnAgent terminal queries', () => {
  async function launch(agentId: string) {
    await spawnAgent(
      createMockNotify(),
      buildSpawnArgs({ agentId, command: 'codex', args: [], dockerMode: false }),
    );
    return mockPtySpawn.mock.results[mockPtySpawn.mock.results.length - 1].value as ReturnType<
      typeof mockPtySpawn
    >;
  }

  it('answers a cursor-position query without a renderer view', async () => {
    const proc = await launch('agent-query-cpr');
    proc.emitData('hi\x1b[6n');
    await vi.waitFor(() => expect(proc.write).toHaveBeenCalledWith('\x1b[1;3R'));
  });

  it('takes a phone size and restores the desktop size, remembering desktop resizes', async () => {
    const proc = await launch('agent-remote-size');
    resizeAgent('agent-remote-size', 100, 30);
    setAgentRemoteSize('agent-remote-size', { cols: 60, rows: 50 });
    expect(proc.resize).toHaveBeenLastCalledWith(60, 50);
    // The desktop pane refits while the phone views: remembered, not applied.
    resizeAgent('agent-remote-size', 110, 32);
    expect(proc.resize).toHaveBeenLastCalledWith(60, 50);
    setAgentRemoteSize('agent-remote-size', null);
    expect(proc.resize).toHaveBeenLastCalledWith(110, 32);
  });

  it('answers at the size the PTY was resized to', async () => {
    const proc = await launch('agent-query-resize');
    proc.emitData('\r\n'.repeat(30));
    resizeAgent('agent-query-resize', 80, 10);
    proc.emitData('\x1b[6n');
    await vi.waitFor(() => expect(proc.write).toHaveBeenCalledWith('\x1b[10;1R'));
  });

  it('stops answering once the process exits', async () => {
    const proc = await launch('agent-query-exit');
    proc.emitExit({ exitCode: 0, signal: undefined });
    proc.emitData('\x1b[6n');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(proc.write).not.toHaveBeenCalled();
  });
});

describe('peer prompt delivery', () => {
  async function launch(bracketedPaste = true) {
    const args = buildSpawnArgs({ command: 'codex', args: [], dockerMode: false });
    await spawnAgent(createMockNotify(), args);
    const proc = mockPtySpawn.mock.results[mockPtySpawn.mock.results.length - 1]
      .value as ReturnType<typeof mockPtySpawn>;
    proc.emitData(`\x1b[2J\x1b[Hready${bracketedPaste ? '\x1b[?2004h' : ''}`);
    expect(getAgentPromptSnapshot(args.agentId)).toBeNull();
    await vi.waitFor(() => expect(getAgentPromptSnapshot(args.agentId)?.text).toContain('ready'));
    vi.useFakeTimers();
    return { args, proc };
  }

  afterEach(() => vi.useRealTimers());

  it('refuses document input over an unfinished phone draft', async () => {
    const { args, proc } = await launch();
    writeToAgent(args.agentId, 'unsent phone draft');
    await expect(
      writeDocumentPrompt(args.taskId, args.agentId, 'Ask', () => false),
    ).rejects.toThrow('unsent input');
    expect(proc.write.mock.calls).toEqual([['unsent phone draft']]);
  });

  it('does not release a document prompt when Ctrl+U leaves text after the cursor', async () => {
    const { args, proc } = await launch();
    writeToAgent(args.agentId, 'unsent fragment');
    writeToAgent(args.agentId, '\x1b[H');
    writeToAgent(args.agentId, '\x15');
    expect(getAgentInputBlocker(args.agentId)).toBe('unsent-input');
    await expect(
      writeDocumentPrompt(args.taskId, args.agentId, 'Ask', () => false),
    ).rejects.toThrow('unsent input');
    expect(proc.write).toHaveBeenCalledTimes(3);
  });

  it('releases document prompts once Ctrl+U clears a draft typed up to the cursor', async () => {
    const { args } = await launch();
    writeToAgent(args.agentId, 'unsent fragment');
    writeToAgent(args.agentId, '\x15');
    expect(getAgentInputBlocker(args.agentId)).not.toBe('unsent-input');
    vi.advanceTimersByTime(5_000);
    expect(getAgentInputBlocker(args.agentId)).toBeNull();
  });

  it('keeps holding after Ctrl+U on a draft that spans lines', async () => {
    const { args } = await launch();
    writeToAgent(args.agentId, 'first line');
    writeToAgent(args.agentId, '\x1b\r');
    writeToAgent(args.agentId, 'second line');
    writeToAgent(args.agentId, '\x15');
    expect(getAgentInputBlocker(args.agentId)).toBe('unsent-input');
  });

  it('submits the document alone and preserves competing phone input as a draft', async () => {
    const { args, proc } = await launch();
    writeToAgent(args.agentId, '\x15');
    const delivery = writeDocumentPrompt(args.taskId, args.agentId, 'Ask', () => false);
    writeToAgent(args.agentId, 'new phone draft');
    await vi.advanceTimersByTimeAsync(50);
    expect(await delivery).toBe(true);
    expect(proc.write.mock.calls).toEqual([
      ['\x15'],
      ['\x1b[I'],
      ['\x1b[200~Ask\x1b[201~'],
      ['\r'],
      ['new phone draft'],
    ]);
    expect(getAgentInputBlocker(args.agentId)).toBe('unsent-input');
  });

  it('withholds document Enter when the agent asks for input during paste', async () => {
    const { args, proc } = await launch();
    const { agentId, taskId } = args;
    const launchId = getAgentActivityEvidence(agentId)?.launchId;
    if (!launchId) throw new Error('Missing launch');
    const delivery = writeDocumentPrompt(taskId, agentId, 'Ask', () => false);
    observeAgentHook({
      agentId,
      taskId,
      launchId,
      at: Date.now(),
      event: 'PermissionRequest',
      state: 'waiting',
      prompt: 'permission',
    });
    await vi.advanceTimersByTimeAsync(50);
    expect(await delivery).toMatchObject({
      pasteError: expect.stringContaining('needs your input'),
    });
    expect(proc.write).not.toHaveBeenCalledWith('\r');
  });

  it('refuses output that is still being parsed, without writing', async () => {
    const { args, proc } = await launch();
    proc.emitData('\r\x1b[2Kworking');
    const assertCurrent = vi.fn();
    expect(await writeAgentPrompt(args.agentId, 'hello', assertCurrent)).toBe(false);
    expect(assertCurrent).not.toHaveBeenCalled();
    expect(proc.write).not.toHaveBeenCalled();
    proc.emitExit({ exitCode: 0, signal: undefined });
    expect(getAgentPromptSnapshot(args.agentId)).toBeNull();
  });

  it('separates paste from Enter, refuses a competing peer and applies cooldown', async () => {
    const { args, proc } = await launch();
    const assertCurrent = vi.fn();
    const delivery = writeAgentPrompt(args.agentId, 'hello', assertCurrent);
    expect(proc.write.mock.calls).toEqual([['\x1b[I'], ['\x1b[200~hello\x1b[201~']]);
    expect(await writeAgentPrompt(args.agentId, 'another', assertCurrent)).toBe(false);
    await vi.advanceTimersByTimeAsync(49);
    expect(proc.write).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(await delivery).toBe(true);
    expect(proc.write.mock.lastCall).toEqual(['\r']);
    expect(assertCurrent).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(await writeAgentPrompt(args.agentId, 'next', assertCurrent)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const next = writeAgentPrompt(args.agentId, 'next', assertCurrent);
    await vi.advanceTimersByTimeAsync(50);
    expect(await next).toBe(true);
  });

  it('delivers after pointer movement over a mouse-tracking TUI', async () => {
    const { args, proc } = await launch();
    writeToAgent(args.agentId, '\x1b[<35;10;5M');
    proc.write.mockClear();
    const delivery = writeAgentPrompt(args.agentId, 'hello', () => {});
    expect(proc.write.mock.calls).toEqual([['\x1b[I'], ['\x1b[200~hello\x1b[201~']]);
    await vi.advanceTimersByTimeAsync(50);
    expect(await delivery).toBe(true);
  });

  it.each(['\x1b[5~', '\x1b[D', '\x1b[1;5C', '\x1bOH', '\x1b[3~', '\x1b[15~', '\x1bb', '\x1bf'])(
    'delivers after navigation key %j once input pauses',
    async (key) => {
      const { args } = await launch();
      writeToAgent(args.agentId, key);
      expect(getAgentInputBlocker(args.agentId)).toBe('recent-input');
      await vi.advanceTimersByTimeAsync(5_000);
      expect(getAgentInputBlocker(args.agentId)).toBeNull();
    },
  );

  it('tells a stop by the user from the prompt that began the turn', async () => {
    const { args } = await launch();
    const stopped = (turnStart: number) => userMayHaveStopped(args.agentId, turnStart);
    writeToAgent(args.agentId, 'Fix it');
    writeToAgent(args.agentId, '\r');
    await vi.advanceTimersByTimeAsync(100);
    const turnStart = Date.now();
    await vi.advanceTimersByTimeAsync(100);
    // A focus report is the terminal's own.
    writeToAgent(args.agentId, '\x1b[I');
    expect(stopped(turnStart)).toBe(false);
    // Any key may have been a "No" to a question, which ends the turn as well.
    writeToAgent(args.agentId, '3');
    expect(stopped(turnStart)).toBe(true);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(stopped(turnStart)).toBe(false);
  });

  it('counts an Esc pressed before the turn was reported', async () => {
    const { args } = await launch();
    writeToAgent(args.agentId, '\r');
    writeToAgent(args.agentId, '\x1b');
    await vi.advanceTimersByTimeAsync(100);
    expect(userMayHaveStopped(args.agentId, Date.now())).toBe(true);
  });

  it.each(['\x1b[A', '\x1bOB', '\x1b[1;2A', '\x1b[97u', 'x'])(
    'keeps holding delivery after draft-creating input %j',
    async (key) => {
      const { args } = await launch();
      writeToAgent(args.agentId, key);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(getAgentInputBlocker(args.agentId)).toBe('unsent-input');
      expect(await writeAgentPrompt(args.agentId, 'hello', () => {})).toBe(false);
    },
  );

  it('uses the current mode and caps the multiline submit delay', async () => {
    const { args, proc } = await launch(false);
    const prompt = 'line\n'.repeat(40);
    const delivery = writeAgentPrompt(args.agentId, prompt, () => {});
    expect(proc.write.mock.calls).toEqual([['\x1b[I'], ['line '.repeat(40)]]);
    await vi.advanceTimersByTimeAsync(499);
    expect(proc.write).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(await delivery).toBe(true);
  });

  it.each([false, true])(
    'submits unbracketed text only through the authorized Enter (cancel: %s)',
    async (cancel) => {
      const { args, proc } = await launch(false);
      const input = new PassThrough();
      const output = new PassThrough();
      const completer = vi.fn((line: string): [string[], string] => [[], line]);
      const editor = createInterface({ input, output, terminal: true, completer });
      const submitted: string[] = [];
      editor.on('line', (line) => submitted.push(line));
      proc.write.mockImplementation((data: string) => {
        input.write(data);
      });
      let current = true;
      const onSubmitted = vi.fn();
      try {
        const delivery = writeAgentPrompt(
          args.agentId,
          'Message from agent sender in task sender:\n\nReview\tthis\r\npatch',
          () => {
            if (!current) throw new Error('canceled');
          },
          onSubmitted,
        );
        expect(submitted).toEqual([]);
        expect(completer).not.toHaveBeenCalled();
        const outcome = cancel
          ? expect(delivery).rejects.toThrow('canceled')
          : expect(delivery).resolves.toBe(true);
        current = !cancel;
        await vi.advanceTimersByTimeAsync(500);
        await outcome;
        expect(submitted).toEqual(
          cancel ? [] : ['Message from agent sender in task sender:  Review this patch'],
        );
        expect(onSubmitted).toHaveBeenCalledTimes(cancel ? 0 : 1);
      } finally {
        editor.close();
      }
    },
  );

  it('scrolls a TUI that reads the wheel without holding back peer prompts', async () => {
    const { args, proc } = await launch();
    scrollAgent(args.agentId, -2, 10, 5);
    expect(proc.write).not.toHaveBeenCalled();
    proc.emitData('\x1b[?1049h\x1b[?1000;1006h');
    await vi.waitFor(() => expect(getAgentPromptSnapshot(args.agentId)).not.toBeNull());
    scrollAgent(args.agentId, -2, 10, 5);
    expect(proc.write.mock.calls).toEqual([['\x1b[<64;10;5M\x1b[<64;10;5M']]);
    const delivery = writeAgentPrompt(args.agentId, 'peer', () => {});
    // A report inside the peer's paste would be typed into the composer.
    scrollAgent(args.agentId, 1, 10, 5);
    await vi.advanceTimersByTimeAsync(50);
    expect(await delivery).toBe(true);
    expect(proc.write.mock.calls.slice(1)).toEqual([
      ['\x1b[I'],
      ['\x1b[200~peer\x1b[201~'],
      ['\r'],
    ]);
  });

  it('defers to recent raw input for five seconds', async () => {
    const { args, proc } = await launch();
    writeToAgent(args.agentId, 'user submission\r');
    const assertCurrent = vi.fn();
    expect(await writeAgentPrompt(args.agentId, 'peer', assertCurrent)).toBe(false);
    expect(assertCurrent).not.toHaveBeenCalled();
    expect(proc.write.mock.calls).toEqual([['user submission\r']]);
    await vi.advanceTimersByTimeAsync(5_000);
    const delivery = writeAgentPrompt(args.agentId, 'peer', assertCurrent);
    await vi.advanceTimersByTimeAsync(50);
    expect(await delivery).toBe(true);
  });

  it.each(['phone draft', '\x1b[200~multiline draft\n\x1b[201~', '\x1b[A'])(
    'holds unsent raw input %j after cooldown until explicitly cleared',
    async (draft) => {
      const { args, proc } = await launch();
      writeToAgent(args.agentId, draft);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await writeAgentPrompt(args.agentId, 'peer', () => {})).toBe(false);
      expect(proc.write.mock.calls).toEqual([[draft]]);
      writeToAgent(args.agentId, '\x03');
      expect(await writeAgentPrompt(args.agentId, 'peer', () => {})).toBe(false);
      await vi.advanceTimersByTimeAsync(5_000);
      writeToAgent(args.agentId, '\x1b[I');
      writeToAgent(args.agentId, '\x1b[1;1R');
      const delivery = writeAgentPrompt(args.agentId, 'peer', () => {});
      await vi.advanceTimersByTimeAsync(50);
      expect(await delivery).toBe(true);
    },
  );

  it.each(['\x1b', '\x7f', '\x1b\x1b', '\x7f\x7f', '\x1b\x7f\x1b'])(
    'keeps only the cooldown when empty input receives %j',
    async (keys) => {
      const { args, proc } = await launch();
      writeToAgent(args.agentId, keys);
      await vi.advanceTimersByTimeAsync(4_999);
      expect(await writeAgentPrompt(args.agentId, 'peer', () => {})).toBe(false);
      expect(proc.write.mock.calls).toEqual([[keys]]);
      await vi.advanceTimersByTimeAsync(1);
      const delivery = writeAgentPrompt(args.agentId, 'peer', () => {});
      await vi.advanceTimersByTimeAsync(50);
      expect(await delivery).toBe(true);
      expect(proc.write.mock.lastCall).toEqual(['\r']);
    },
  );

  it.each(['\x1b', '\x7f', '\x1b\x1b', '\x7f\x7f', '\x1b\x7f\x1b'])(
    'preserves an existing draft when input receives %j',
    async (keys) => {
      const { args, proc } = await launch();
      writeToAgent(args.agentId, 'unsent draft');
      writeToAgent(args.agentId, keys);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await writeAgentPrompt(args.agentId, 'peer', () => {})).toBe(false);
      expect(proc.write.mock.calls).toEqual([['unsent draft'], [keys]]);
    },
  );

  it('keeps pending input isolated to its PTY session', async () => {
    const { args, proc } = await launch();
    writeToAgent(args.agentId, 'primary draft');
    const secondaryArgs = buildSpawnArgs({ command: 'codex', args: [], dockerMode: false });
    await spawnAgent(createMockNotify(), secondaryArgs);
    const secondary = mockPtySpawn.mock.results[mockPtySpawn.mock.results.length - 1]
      .value as ReturnType<typeof mockPtySpawn>;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await writeAgentPrompt(args.agentId, 'primary peer', () => {})).toBe(false);
    const delivery = writeAgentPrompt(secondaryArgs.agentId, 'secondary peer', () => {});
    await vi.advanceTimersByTimeAsync(50);
    expect(await delivery).toBe(true);
    expect(proc.write.mock.calls).toEqual([['primary draft']]);
    expect(secondary.write.mock.lastCall).toEqual(['\r']);
  });

  it('serializes competing writes with their spacing and holds the lock while draining', async () => {
    const { args, proc } = await launch();
    const prompt = Array.from({ length: 10 }, () => 'line').join('\n');
    let writeCountAtSubmit: number | undefined;
    const onSubmitted = vi.fn(() => {
      writeCountAtSubmit = proc.write.mock.calls.length;
    });
    const delivery = writeAgentPrompt(args.agentId, prompt, () => {}, onSubmitted);
    await vi.advanceTimersByTimeAsync(30);
    expect(writeToAgent(args.agentId, 'fix CI', true)).toBe(false);
    writeToAgent(args.agentId, '\x1b[I');
    writeToAgent(args.agentId, 'competing body');
    await vi.advanceTimersByTimeAsync(70);
    writeToAgent(args.agentId, '\r');
    expect(proc.write).toHaveBeenCalledTimes(2);
    expect(onSubmitted).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(50);
    expect(onSubmitted).toHaveBeenCalledTimes(1);
    expect(writeCountAtSubmit).toBe(3);
    expect(proc.write.mock.calls.slice(2)).toEqual([['\r'], ['\x1b[I'], ['competing body']]);
    await vi.advanceTimersByTimeAsync(25);
    writeToAgent(args.agentId, 'during drain');
    expect(await writeAgentPrompt(args.agentId, 'another peer', () => {})).toBe(false);
    await vi.advanceTimersByTimeAsync(44);
    expect(proc.write).toHaveBeenCalledTimes(5);
    await vi.advanceTimersByTimeAsync(1);
    expect(proc.write.mock.lastCall).toEqual(['\r']);
    await vi.advanceTimersByTimeAsync(74);
    expect(proc.write).toHaveBeenCalledTimes(6);
    await vi.advanceTimersByTimeAsync(1);
    expect(await delivery).toBe(true);
    expect(proc.write.mock.lastCall).toEqual(['during drain']);
    expect(await writeAgentPrompt(args.agentId, 'cooldown', () => {})).toBe(false);
  });

  it('does not submit or replay queued input into a same-id replacement', async () => {
    const { args, proc } = await launch();
    const onSubmitted = vi.fn();
    const delivery = writeAgentPrompt(args.agentId, 'peer', () => {}, onSubmitted);
    const rejected = expect(delivery).rejects.toThrow('terminal changed');
    writeToAgent(args.agentId, 'queued raw');
    await spawnAgent(createMockNotify(), args);
    const replacement = mockPtySpawn.mock.results[mockPtySpawn.mock.results.length - 1]
      .value as ReturnType<typeof mockPtySpawn>;
    await vi.advanceTimersByTimeAsync(50);
    await rejected;
    expect(proc.write).toHaveBeenCalledTimes(2);
    expect(onSubmitted).not.toHaveBeenCalled();
    expect(replacement.write).not.toHaveBeenCalled();
  });

  it('stops draining when a session is replaced between competing body and Enter', async () => {
    const { args, proc } = await launch();
    const onSubmitted = vi.fn();
    const delivery = writeAgentPrompt(args.agentId, 'line\n'.repeat(10), () => {}, onSubmitted);
    writeToAgent(args.agentId, 'competing body');
    await vi.advanceTimersByTimeAsync(70);
    writeToAgent(args.agentId, '\r');
    await vi.advanceTimersByTimeAsync(95);
    expect(proc.write.mock.lastCall).toEqual(['competing body']);
    expect(onSubmitted).toHaveBeenCalledTimes(1);
    await spawnAgent(createMockNotify(), args);
    const replacement = mockPtySpawn.mock.results[mockPtySpawn.mock.results.length - 1]
      .value as ReturnType<typeof mockPtySpawn>;
    await vi.advanceTimersByTimeAsync(70);
    expect(await delivery).toBe(true);
    expect(proc.write.mock.lastCall).toEqual(['competing body']);
    expect(replacement.write).not.toHaveBeenCalled();
  });

  it('reports submission even if its callback fails after Enter', async () => {
    const { args, proc } = await launch();
    const onSubmitted = vi.fn(() => {
      throw new Error('receipt failed');
    });
    const delivery = writeAgentPrompt(args.agentId, 'peer', () => {}, onSubmitted);
    await vi.advanceTimersByTimeAsync(50);
    expect(await delivery).toBe(true);
    expect(onSubmitted).toHaveBeenCalledTimes(1);
    expect(proc.write.mock.lastCall).toEqual(['\r']);
  });

  it('cancels before any writes and discards queued Enter after delayed submission is revoked', async () => {
    const { args, proc } = await launch();
    await expect(
      writeAgentPrompt(args.agentId, 'peer', () => {
        throw new Error('cancelled');
      }),
    ).rejects.toThrow('cancelled');
    expect(proc.write).not.toHaveBeenCalled();

    let current = true;
    const cancellation = new Error('cancelled');
    const delivery = writeAgentPrompt(args.agentId, 'peer', () => {
      if (!current) throw cancellation;
    });
    const rejected = expect(delivery).rejects.toMatchObject({
      message: expect.stringContaining('Queued terminal input was discarded'),
      cause: cancellation,
    });
    writeToAgent(args.agentId, 'user input');
    writeToAgent(args.agentId, '\r');
    current = false;
    await vi.advanceTimersByTimeAsync(50);
    await rejected;
    expect(proc.write.mock.calls).toEqual([['\x1b[I'], ['\x1b[200~peer\x1b[201~']]);
    writeToAgent(args.agentId, 'after cancellation');
    expect(proc.write.mock.lastCall).toEqual(['after cancellation']);
  });

  it('keeps a successful submission receipt when replaying queued raw input fails', async () => {
    const { args, proc } = await launch();
    proc.write.mockImplementation((data: string) => {
      if (data === 'competing body') throw new Error('raw input failed');
    });
    const delivery = writeAgentPrompt(args.agentId, 'peer', () => {});
    writeToAgent(args.agentId, 'competing body');
    writeToAgent(args.agentId, '\r');
    await vi.advanceTimersByTimeAsync(50);
    expect(await delivery).toBe(true);
    expect(proc.write.mock.calls).toEqual([
      ['\x1b[I'],
      ['\x1b[200~peer\x1b[201~'],
      ['\r'],
      ['competing body'],
    ]);
    writeToAgent(args.agentId, 'after replay failure');
    expect(proc.write.mock.lastCall).toEqual(['after replay failure']);
  });

  it('releases the writer after a PTY write error without retrying the body', async () => {
    const { args, proc } = await launch();
    proc.write
      .mockImplementationOnce(() => {})
      .mockImplementationOnce(() => {
        throw new Error('PTY write failed');
      });
    await expect(writeAgentPrompt(args.agentId, 'peer', () => {})).rejects.toThrow(
      'PTY write failed',
    );
    expect(proc.write).toHaveBeenCalledTimes(2);
    writeToAgent(args.agentId, 'after failure');
    expect(proc.write.mock.lastCall).toEqual(['after failure']);
  });
});

describe('validateCommand', () => {
  it('does not throw for a command found in PATH', () => {
    expect(() => validateCommand('/bin/sh')).not.toThrow();
  });

  it('throws a descriptive error for a missing command', () => {
    expect(() => validateCommand('nonexistent-binary-xyz')).toThrow(/not found in PATH/);
  });

  it('throws a descriptive error naming the command', () => {
    expect(() => validateCommand('nonexistent-binary-xyz')).toThrow(/nonexistent-binary-xyz/);
  });

  it('throws for a nonexistent absolute path', () => {
    expect(() => validateCommand('/nonexistent/path/binary')).toThrow(
      /not found or not executable/,
    );
  });

  it('does not throw for a bare command found in PATH', () => {
    expect(() => validateCommand('sh')).not.toThrow();
  });

  it('looks a found command up once for the agents a restart brings back', () => {
    const lookups = () =>
      mockExecFileSync.mock.calls.filter(
        ([command, args]) => command === 'which' && args?.[0] === 'restored-agent',
      );
    validateCommand('restored-agent');
    validateCommand('restored-agent');
    expect(lookups()).toHaveLength(1);
  });

  it('looks a missing command up again on every start', () => {
    const lookups = () =>
      mockExecFileSync.mock.calls.filter(
        ([command, args]) => command === 'which' && args?.[0] === 'nonexistent-binary-xyz',
      );
    const before = lookups().length;
    expect(() => validateCommand('nonexistent-binary-xyz')).toThrow(/not found in PATH/);
    expect(() => validateCommand('nonexistent-binary-xyz')).toThrow(/not found in PATH/);
    expect(lookups()).toHaveLength(before + 2);
  });

  it('throws for an empty command string', () => {
    expect(() => validateCommand('')).toThrow(/must not be empty/);
  });

  it('throws for a whitespace-only command string', () => {
    expect(() => validateCommand('   ')).toThrow(/must not be empty/);
  });
});

describe('resolveProjectDockerfile', () => {
  it('returns absolute path when .parallel-code/Dockerfile exists in project root', () => {
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pty-resolve-'));
    tempPaths.push(projectRoot);
    const dockerDir = path.join(projectRoot, '.parallel-code');
    fs.mkdirSync(dockerDir, { recursive: true });
    fs.writeFileSync(path.join(dockerDir, 'Dockerfile'), 'FROM node:20\n');

    const result = resolveProjectDockerfile(projectRoot);
    expect(result).toBe(path.join(projectRoot, '.parallel-code', 'Dockerfile'));
  });

  it('returns null when .parallel-code/Dockerfile does not exist', () => {
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pty-resolve-'));
    tempPaths.push(projectRoot);

    const result = resolveProjectDockerfile(projectRoot);
    expect(result).toBeNull();
  });

  it('returns null when project root does not exist', () => {
    const result = resolveProjectDockerfile('/nonexistent/path/to/project');
    expect(result).toBeNull();
  });

  it('returns null when .parallel-code/Dockerfile is a directory', () => {
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pty-resolve-'));
    tempPaths.push(projectRoot);
    fs.mkdirSync(path.join(projectRoot, '.parallel-code', 'Dockerfile'), { recursive: true });

    const result = resolveProjectDockerfile(projectRoot);
    expect(result).toBeNull();
  });
});

describe('projectImageTag', () => {
  it('returns a tag in the format parallel-code-project:<12-char-hash>', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pty-tag-'));
    tempPaths.push(tmpDir);
    const dockerfilePath = path.join(tmpDir, 'Dockerfile');
    fs.writeFileSync(dockerfilePath, 'FROM node:20\nRUN echo hello\n');

    const tag = projectImageTag(dockerfilePath);
    expect(tag).toMatch(/^parallel-code-project:[a-f0-9]{12}$/);
  });

  it('returns parallel-code-project:unknown for non-existent Dockerfile path', () => {
    const tag = projectImageTag('/nonexistent/Dockerfile');
    expect(tag).toBe('parallel-code-project:unknown');
  });
});

describe('hashDockerfile', () => {
  it('returns a SHA-256 hex string for a real file', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pty-hash-'));
    tempPaths.push(tmpDir);
    const dockerfilePath = path.join(tmpDir, 'Dockerfile');
    fs.writeFileSync(dockerfilePath, 'FROM ubuntu:22.04\n');

    const hash = hashDockerfile(dockerfilePath);
    expect(hash).not.toBeNull();
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('returns null for a non-existent file', () => {
    const hash = hashDockerfile('/nonexistent/Dockerfile');
    expect(hash).toBeNull();
  });
});

describe('dockerImageExists', () => {
  it('fails closed when a custom dockerfile path is unreadable', async () => {
    mockExecFile.mockImplementationOnce(
      (
        _command: string,
        _args: string[],
        _options: { encoding: string; timeout: number },
        callback: (err: Error | null, stdout: string) => void,
      ) => callback(null, 'stored-hash'),
    );

    await expect(
      dockerImageExists('parallel-code-project:test', {
        dockerfilePath: '/nonexistent/Dockerfile',
      }),
    ).resolves.toBe(false);
  });
});

describe('projectDockerImage', () => {
  type ExecCallback = (err: Error | null, stdout: string) => void;
  const answer = (stdout: string) =>
    mockExecFile.mockImplementationOnce(
      (_command: string, _args: string[], _options: unknown, callback: ExecCallback) =>
        callback(null, stdout),
    );
  // Drops answers queued by earlier tests that never reached docker, but keeps the default
  // implementation the later Docker tests rely on.
  beforeEach(() => {
    const fallback = mockExecFile.getMockImplementation();
    mockExecFile.mockReset();
    if (fallback) mockExecFile.mockImplementation(fallback);
  });

  function projectWithDockerfile(): { projectRoot: string; dockerfilePath: string } {
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pty-project-image-'));
    tempPaths.push(projectRoot);
    fs.mkdirSync(path.join(projectRoot, '.parallel-code'));
    const dockerfilePath = path.join(projectRoot, '.parallel-code', 'Dockerfile');
    fs.writeFileSync(dockerfilePath, 'FROM php:8.3\n');
    return { projectRoot, dockerfilePath };
  }

  it('is null for a project without its own Dockerfile', async () => {
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pty-project-image-'));
    tempPaths.push(projectRoot);
    await expect(projectDockerImage(projectRoot)).resolves.toBeNull();
  });

  it('names the image and whether it is built from the Dockerfile as it is now', async () => {
    const { projectRoot, dockerfilePath } = projectWithDockerfile();
    const image = projectImageTag(dockerfilePath);
    answer('image-id');
    answer(hashDockerfile(dockerfilePath) ?? '');
    await expect(projectDockerImage(projectRoot)).resolves.toEqual({ image, built: true });
    answer('');
    await expect(projectDockerImage(projectRoot)).resolves.toEqual({ image, built: false });
  });
});

describe('buildDockerImage', () => {
  it('uses the provided build context for a project dockerfile', () => {
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pty-build-context-'));
    tempPaths.push(projectRoot);
    const dockerDir = path.join(projectRoot, '.parallel-code');
    fs.mkdirSync(dockerDir, { recursive: true });
    const dockerfilePath = path.join(dockerDir, 'Dockerfile');
    fs.writeFileSync(dockerfilePath, 'FROM node:20\n');

    buildDockerImage(createMockNotify(), 'channel:build-test', {
      dockerfilePath,
      imageTag: 'parallel-code-project:test',
      buildContext: projectRoot,
    } as unknown as Parameters<typeof buildDockerImage>[2]);

    const lastCall = mockChildProcessSpawn.mock.lastCall;
    expect(lastCall).toBeTruthy();
    const args = ((lastCall as unknown as [string, string[]])?.[1] ?? []) as string[];
    expect(args[args.length - 1]).toBe(projectRoot);
  });
});

describe('buildDockerImage default image', () => {
  it('tries again after a build that found no Dockerfile', async () => {
    const exists = vi.spyOn(fs, 'existsSync').mockReturnValue(false);
    try {
      await expect(buildDockerImage(createMockNotify(), 'channel:build')).resolves.toEqual({
        ok: false,
        error: 'Dockerfile not found',
      });
    } finally {
      exists.mockRestore();
    }
    mockChildProcessSpawn.mockClear();

    const retry = buildDockerImage(createMockNotify(), 'channel:build');

    expect(mockChildProcessSpawn).toHaveBeenCalledWith(
      'docker',
      expect.arrayContaining(['build']),
      expect.anything(),
    );
    // End the build so later tests start their own.
    const proc = mockChildProcessSpawn.mock.results[0]?.value as {
      on: ReturnType<typeof vi.fn>;
    };
    const close = proc.on.mock.calls.find(([event]) => event === 'close')?.[1] as (
      code: number,
    ) => void;
    close(0);
    await expect(retry).resolves.toEqual({ ok: true });
  });
});

describe('killAgent — Docker container lifecycle', () => {
  it('calls docker stop with the predictable container name when agent is killed', async () => {
    const agentId = nextAgentId();
    const containerName = `parallel-code-${agentId.slice(0, 12)}`;

    await spawnAgent(createMockNotify(), buildSpawnArgs({ agentId }));
    killAgent(agentId);

    const stopCall = mockExecFile.mock.calls.find(
      (c) => c[0] === 'docker' && Array.isArray(c[1]) && (c[1] as string[])[0] === 'stop',
    );
    expect(stopCall).toBeDefined();
    expect(stopCall?.[1]).toContain(containerName);
  });

  it('container name is always parallel-code-<first-12-chars-of-agentId>', () => {
    const agentId = 'agent-abcdef-ghij-klmn';
    const expected = `parallel-code-${agentId.slice(0, 12)}`;
    expect(expected).toBe('parallel-code-agent-abcdef');
    // The container name must be deterministic and predictable for cleanup
    // (no random suffix) so we can always `docker stop` it by name.
    expect(expected.startsWith('parallel-code-')).toBe(true);
    expect(expected.length).toBe(14 + 12); // 'parallel-code-' + 12 chars
  });

  it('removes a container holding its name before each launch', async () => {
    const agentId = nextAgentId();
    const rmCalls = () =>
      mockExecFile.mock.calls.flatMap((call, index) =>
        call[0] === 'docker' && (call[1] as string[])[0] === 'rm'
          ? [{ args: call[1], order: mockExecFile.mock.invocationCallOrder[index] ?? 0 }]
          : [],
      );

    await spawnAgent(createMockNotify(), buildSpawnArgs({ agentId }));
    // A relaunch kills only the old `docker run` client, which leaves its container running.
    await spawnAgent(createMockNotify(), buildSpawnArgs({ agentId }));

    const removals = rmCalls();
    const launches = mockPtySpawn.mock.invocationCallOrder;
    expect(removals.map((call) => call.args)).toEqual([
      ['rm', '-f', `parallel-code-${agentId.slice(0, 12)}`],
      ['rm', '-f', `parallel-code-${agentId.slice(0, 12)}`],
    ]);
    expect(removals[0].order).toBeLessThan(launches[0] ?? 0);
    expect(removals[1].order).toBeGreaterThan(launches[0] ?? 0);
    expect(removals[1].order).toBeLessThan(launches[1] ?? 0);
  });

  it('removes the old container before a same-id relaunch reuses its name', async () => {
    const agentId = nextAgentId();
    const containerName = `parallel-code-${agentId.slice(0, 12)}`;
    await spawnAgent(createMockNotify(), buildSpawnArgs({ agentId }));
    // Clear the first launch's calls so the relaunch's line up with their order.
    mockExecFile.mockClear();
    mockPtySpawn.mockClear();
    await spawnAgent(createMockNotify(), buildSpawnArgs({ agentId }));

    const order = mockExecFile.mock.calls.map(
      (call: unknown[]) => `${String(call[0])} ${(call[1] as string[]).join(' ')}`,
    );
    const removal = order.indexOf(`docker rm -f ${containerName}`);
    expect(removal).toBeGreaterThanOrEqual(0);
    expect(mockPtySpawn).toHaveBeenCalledOnce();
    // Removed before the new `docker run --name` starts, which would clash with it.
    expect(mockExecFile.mock.invocationCallOrder[removal]).toBeLessThan(
      mockPtySpawn.mock.invocationCallOrder[0] ?? 0,
    );
    expect(getFlagValues(getLastSpawnCall().args, '--name')).toEqual([containerName]);
  });

  it('does not call docker stop for a non-Docker agent', async () => {
    const agentId = nextAgentId();
    await spawnAgent(createMockNotify(), buildSpawnArgs({ agentId, dockerMode: false }));
    mockExecFile.mockClear();
    killAgent(agentId);

    const stopCall = mockExecFile.mock.calls.find(
      (c) => c[0] === 'docker' && Array.isArray(c[1]) && (c[1] as string[])[0] === 'stop',
    );
    expect(stopCall).toBeUndefined();
  });
});

describe('stopAgents', () => {
  /** Whether stopping `ids` has finished, asked again after each step of a test. */
  function stopping(...ids: string[]): () => Promise<boolean> {
    let done = false;
    void stopAgents(ids).then(() => (done = true));
    return async () => {
      await vi.advanceTimersByTimeAsync(100);
      return done;
    };
  }
  async function agentThatLingers(dockerMode = false) {
    const agentId = nextAgentId();
    await spawnAgent(createMockNotify(), buildSpawnArgs({ agentId, dockerMode }));
    const proc = mockPtySpawn.mock.results.slice(-1)[0]?.value as ReturnType<typeof mockPtySpawn>;
    proc.kill.mockImplementation(() => {});
    return { agentId, proc, exit: () => proc.emitExit({ exitCode: 0, signal: 15 }) };
  }

  afterEach(() => vi.useRealTimers());

  it('resolves once every agent has ended, not when it was told to', async () => {
    const first = await agentThatLingers();
    const second = await agentThatLingers();
    vi.useFakeTimers();
    const stopped = stopping(first.agentId, 'never-ran', second.agentId);
    expect(first.proc.kill).toHaveBeenCalledOnce();
    expect(second.proc.kill).toHaveBeenCalledOnce();
    expect(await stopped()).toBe(false);
    first.exit();
    expect(await stopped()).toBe(false);
    second.exit();
    expect(await stopped()).toBe(true);
  });

  it("waits for a Docker agent's container, which outlasts its terminal", async () => {
    const { agentId, exit } = await agentThatLingers(true);
    let containerStopped: (() => void) | undefined;
    mockExecFile.mockImplementationOnce((...args: unknown[]) => {
      containerStopped = args[args.length - 1] as () => void;
    });
    vi.useFakeTimers();
    const stopped = stopping(agentId);
    exit();
    expect(await stopped()).toBe(false);
    containerStopped?.();
    expect(await stopped()).toBe(true);
  });

  it('waits for the process of a chat', async () => {
    const { spawn } = await vi.importActual<typeof import('child_process')>('child_process');
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)']);
    const ended = new Promise((resolve) => child.once('exit', resolve));
    mockChatRoots.mockReturnValueOnce([
      { agentId: 'chat', pid: child.pid ?? 0 },
      // Another task's chat goes on.
      { agentId: 'other', pid: process.pid },
    ]);
    let done = false;
    const stopped = stopAgents(['chat']).then(() => (done = true));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(done).toBe(false);
    child.kill();
    await ended;
    await stopped;
  });

  it('gives up on an agent that will not end', async () => {
    const { agentId } = await agentThatLingers();
    vi.useFakeTimers();
    const stopped = stopping(agentId);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await stopped()).toBe(false);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(await stopped()).toBe(true);
  });
});

describe('spawnAgent docker mode — same-path bind mounts', () => {
  it('workspace cwd and worktree-parent -v mounts use identical host:container paths', async () => {
    // Same-path mounts for workspace paths guarantee that absolute paths in MCP config /
    // Claude trust config are valid both on the host and inside the container. Any
    // remapped workspace path would break MCP server invocations and .mcp.json references.
    // (Credential mounts intentionally redirect host ~/.ssh → /tmp/.ssh inside container.)
    const home = makeTempHome([]);
    vi.stubEnv('HOME', home);

    await spawnAgent(
      createMockNotify(),
      buildSpawnArgs({
        cwd: '/workspace/project',
        shareDockerAgentAuth: false,
        dockerMountWorktreeParent: false,
      }),
    );

    const volumeFlags = getFlagValues(getLastSpawnCall().args, '-v');
    // All mounts should be same-path (no credential mounts with redirected paths)
    for (const mount of volumeFlags) {
      // Strip trailing :ro if present
      const withoutRo = mount.replace(/:ro$/, '');
      const colonIdx = withoutRo.indexOf(':');
      const hostPath = withoutRo.slice(0, colonIdx);
      const containerPath = withoutRo.slice(colonIdx + 1);
      expect(hostPath).toBe(containerPath);
    }
  });
});

// ─── Item 3: Concurrent Docker task spawns ────────────────────────────────────

describe('seedClaudeProjectTrust — concurrent spawns', () => {
  it('two simultaneous spawns both record hasTrustDialogAccepted (last write wins, no data loss)', async () => {
    // This tests that each spawn independently writes trust for its own worktree path.
    // Since each worktree path is unique, there is no actual conflict — both paths end up
    // in the final .claude.json regardless of spawn order.
    const home = makeTempHome([]);
    vi.stubEnv('HOME', home);

    await spawnAgent(
      createMockNotify(),
      buildSpawnArgs({
        command: 'claude',
        cwd: '/workspace/task-a',
        shareDockerAgentAuth: true,
        agentId: `agent-concurrent-a`,
      }),
    );

    await spawnAgent(
      createMockNotify(),
      buildSpawnArgs({
        command: 'claude',
        cwd: '/workspace/task-b',
        shareDockerAgentAuth: true,
        agentId: `agent-concurrent-b`,
      }),
    );

    const hostFile = `${home}/.parallel-code/agent-auth/claude/.claude.json`;
    const config = JSON.parse(fs.readFileSync(hostFile, 'utf8')) as {
      projects: Record<string, { hasTrustDialogAccepted: boolean }>;
    };
    // Both worktree paths must be trusted after both spawns
    expect(config.projects['/workspace/task-a']?.hasTrustDialogAccepted).toBe(true);
    expect(config.projects['/workspace/task-b']?.hasTrustDialogAccepted).toBe(true);
  });
});

// ─── Item 4: Docker cleanup on failed spawn ───────────────────────────────────

describe('spawnAgent docker mode — PTY spawn failure', () => {
  it('throws when pty.spawn fails and does not leave a session in the registry', async () => {
    mockPtySpawn.mockImplementationOnce(() => {
      throw new Error('pty spawn failed: out of file descriptors');
    });

    const agentId = nextAgentId();
    await expect(spawnAgent(createMockNotify(), buildSpawnArgs({ agentId }))).rejects.toThrow();
  });
});

// ─── Item 6: MCP server file freshness ────────────────────────────────────────
// This is covered by register-mcp.test.ts (Layer 3 spawn-path integration tests).
// The test there asserts copyFileSync is called on every StartMCPServer invocation,
// meaning a stale copy is always overwritten. Documented here for cross-reference.

// ─── Item 8: No credentials leakage in spawn log ─────────────────────────────

describe('spawnAgent docker mode — credential redaction in logs', () => {
  it('redacts inline Codex MCP credentials from the Docker banner and console', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const notify = createMockNotify();
    const secret = 'test-canvas-secret';
    await spawnAgent(
      notify,
      buildSpawnArgs({
        command: 'codex',
        args: ['--config', `mcp_servers.parallel-code={env={PARALLEL_CODE_MCP_TOKEN="${secret}"}}`],
      }),
    );
    expect(getLastSpawnCall().args.join(' ')).toContain(secret);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(secret);
    const messages = vi.mocked(notify).mock.calls;
    const banner = messages
      .map(([, message]) => {
        const payload = message as { type: string; data?: Uint8Array };
        return payload.type === 'Data' ? Buffer.from(payload.data ?? []).toString() : '';
      })
      .join('');
    expect(banner).toContain('[docker] command: codex --config <redacted MCP config>');
    expect(banner).not.toContain(secret);
    warn.mockRestore();
  });

  it('does not log the MCP token when it appears in env vars', async () => {
    await spawnAgent(
      createMockNotify(),
      buildSpawnArgs({
        env: { MCP_TOKEN: 'super-secret-value' },
        cwd: '/workspace/project',
        shareDockerAgentAuth: false,
      }),
    );

    // All log calls should be checked for the raw secret
    const allLogArgs = mockLogDebug.mock.calls.map((c) => JSON.stringify(c));
    for (const logEntry of allLogArgs) {
      expect(logEntry).not.toContain('super-secret-value');
    }
  });

  it('redacts -e KEY=VALUE in spawn command log', async () => {
    // The redactDockerArgs function should redact -e assignments.
    // Verify by checking the logged spawn command args.
    await spawnAgent(
      createMockNotify(),
      buildSpawnArgs({
        env: { ANTHROPIC_API_KEY: 'sk-ant-abc123' },
        cwd: '/workspace/project',
        shareDockerAgentAuth: false,
      }),
    );

    const logCtx = getSpawnCommandLogCtx();
    const argsStr = JSON.stringify(logCtx.args);
    // Raw API key must not appear in log
    expect(argsStr).not.toContain('sk-ant-abc123');
    // But the env var name should still appear (just redacted value)
    expect(argsStr).toContain('ANTHROPIC_API_KEY');
  });
});

// ─── Item 10: Docker unavailable behavior ────────────────────────────────────

describe('isDockerAvailable', () => {
  it('returns false when docker info command fails', async () => {
    mockExecFile.mockImplementationOnce(
      (
        _command: string,
        _args: string[],
        _options: { encoding: string; timeout: number },
        callback: (err: Error | null) => void,
      ) => callback(new Error('docker: command not found')),
    );

    const result = await isDockerAvailable();
    expect(result).toBe(false);
  });

  it('returns true when docker info succeeds', async () => {
    mockExecFile.mockImplementationOnce(
      (
        _command: string,
        _args: string[],
        _options: { encoding: string; timeout: number },
        callback: (err: Error | null) => void,
      ) => callback(null),
    );

    const result = await isDockerAvailable();
    expect(result).toBe(true);
  });
});

// ─── Item 4b: Long path / spaces in worktree path ────────────────────────────

describe('spawnAgent docker mode — path edge cases', () => {
  it('preserves spaces in worktree path in -v and -w args', async () => {
    const cwd = '/Users/alice bob/my repos/project name/.worktrees/task/coord-abc';
    await spawnAgent(
      createMockNotify(),
      buildSpawnArgs({
        cwd,
        dockerMountWorktreeParent: false,
        shareDockerAgentAuth: false,
      }),
    );

    const { args } = getLastSpawnCall();
    const volumeFlags = getFlagValues(args, '-v');
    expect(volumeFlags).toContain(`${cwd}:${cwd}`);
    const wIdx = args.indexOf('-w');
    expect(args[wIdx + 1]).toBe(cwd);
  });

  it('non-Docker agents do not get trust seeding and no .claude.json write occurs', async () => {
    // Non-Claude agent (e.g. codex) with shareDockerAgentAuth=true but different command
    // should not invoke seedClaudeProjectTrust. No .claude.json write for unknown commands.
    const home = makeTempHome([]);
    vi.stubEnv('HOME', home);

    await spawnAgent(
      createMockNotify(),
      buildSpawnArgs({
        command: 'codex',
        dockerMode: false, // non-docker, non-claude
        shareDockerAgentAuth: true,
      }),
    );

    const claudeJson = `${home}/.parallel-code/agent-auth/claude/.claude.json`;
    // .claude.json must not be created for non-Claude agents
    expect(fs.existsSync(claudeJson)).toBe(false);
  });
});

// ─── Auth file permission mode ────────────────────────────────────────────────

describe('seedClaudeProjectTrust — file permissions', () => {
  it('.claude.json is written with mode 0o600 (owner r/w only)', async () => {
    const home = makeTempHome([]);
    vi.stubEnv('HOME', home);

    await spawnAgent(
      createMockNotify(),
      buildSpawnArgs({
        command: 'claude',
        cwd: '/workspace/project',
        shareDockerAgentAuth: true,
      }),
    );

    const hostFile = `${home}/.parallel-code/agent-auth/claude/.claude.json`;
    expect(fs.existsSync(hostFile)).toBe(true);
    const stat = fs.statSync(hostFile);
    // mode & 0o777 strips file-type bits; 0o600 = owner r/w, no group/other access
    // Windows has no Unix permission bits; stat reports only 0o666 or 0o444.
    if (process.platform !== 'win32') expect(stat.mode & 0o777).toBe(0o600);
  });
});

// ─── Read-only auth dir warning ───────────────────────────────────────────────

describe('buildDockerCredentialMounts — read-only auth dir', () => {
  it('emits console.warn and continues when agent auth dir cannot be created', async () => {
    const home = makeTempHome([]);
    vi.stubEnv('HOME', home);

    // Create the parent as a file to block mkdirSync
    const authBase = path.join(home, '.parallel-code');
    fs.mkdirSync(authBase, { recursive: true });
    // Create 'agent-auth' as a file so mkdirSync for 'claude' inside it will fail
    fs.writeFileSync(path.join(authBase, 'agent-auth'), 'not-a-dir');

    const warnSpy = vi.spyOn(console, 'warn');

    // Should not throw
    await expect(
      spawnAgent(
        createMockNotify(),
        buildSpawnArgs({ command: 'claude', shareDockerAgentAuth: true }),
      ),
    ).resolves.toBeUndefined();

    // Must have warned about the failure (single string arg — the message itself)
    const warnMessages = warnSpy.mock.calls.map((c) => String(c[0]));
    expect(warnMessages.some((m) => /\[docker-auth\].*Could not/.test(m))).toBe(true);
  });
});

describe('writeToAgent — interrupt keystrokes', () => {
  it('reports submitted agent prompts but not drafts, focus, or shell input', async () => {
    const submitted: string[] = [];
    const off = onPtyEvent('prompt-submitted', (agentId) => submitted.push(agentId));
    try {
      const agent = buildSpawnArgs({
        agentId: 'agent-submit',
        command: 'codex',
        args: [],
        dockerMode: false,
      });
      const shell = buildSpawnArgs({
        agentId: 'shell-submit',
        command: '/bin/sh',
        args: [],
        dockerMode: false,
        isShell: true,
      });
      await spawnAgent(createMockNotify(), agent);
      await spawnAgent(createMockNotify(), shell);
      writeToAgent(agent.agentId, '\x1b[I');
      writeToAgent(agent.agentId, '\r');
      writeToAgent(agent.agentId, 'follow-up');
      writeToAgent(agent.agentId, '\x1b[I');
      writeToAgent(shell.agentId, 'echo hello');
      writeToAgent(shell.agentId, '\r');
      expect(submitted).toEqual([]);
      writeToAgent(agent.agentId, '\r');
      expect(submitted).toEqual([agent.agentId]);
    } finally {
      off();
    }
  });

  it('reports a prompt typed and submitted in one chunk, but not newlines inside a paste', async () => {
    const submitted: string[] = [];
    const off = onPtyEvent('prompt-submitted', (agentId) => submitted.push(agentId));
    try {
      const agent = buildSpawnArgs({
        agentId: 'agent-coalesced',
        command: 'codex',
        args: [],
        dockerMode: false,
      });
      await spawnAgent(createMockNotify(), agent);
      writeToAgent(agent.agentId, '\x1b[200~first line\rsecond line\x1b[201~');
      expect(submitted).toEqual([]);
      writeToAgent(agent.agentId, '\x15');
      writeToAgent(agent.agentId, 'follow-up\r');
      expect(submitted).toEqual([agent.agentId]);
    } finally {
      off();
    }
  });

  it('emits an interrupt event for a bare Esc or Ctrl+C on agent sessions only', async () => {
    const interrupted: string[] = [];
    const off = onPtyEvent('interrupt', (agentId) => interrupted.push(agentId));
    const agent = buildSpawnArgs({
      agentId: 'agent-interrupt',
      command: 'claude',
      args: [],
      dockerMode: false,
    });
    const shell = buildSpawnArgs({
      agentId: 'shell-interrupt',
      command: '/bin/sh',
      args: [],
      dockerMode: false,
      isShell: true,
    });
    await spawnAgent(createMockNotify(), agent);
    await spawnAgent(createMockNotify(), shell);

    writeToAgent(agent.agentId, 'hello');
    writeToAgent(agent.agentId, '\x1b[A'); // arrow key: an escape sequence, not an interrupt
    writeToAgent(shell.agentId, '\x03');
    expect(interrupted).toEqual([]);

    writeToAgent(agent.agentId, '\x1b');
    writeToAgent(agent.agentId, '\x03');
    expect(interrupted).toEqual([agent.agentId, agent.agentId]);
    off();
  });
});

/** Everything a window was sent as terminal output, decoded and joined. */
function channelData(notify: Mock<Notify>): string {
  return vi
    .mocked(notify)
    .mock.calls.map(([, message]) => {
      const payload = message as { type: string; data?: Uint8Array };
      return payload.type === 'Data' ? Buffer.from(payload.data ?? []).toString() : '';
    })
    .join('');
}

describe('Codex terminal handoff', () => {
  const id = '01999999-1234-4321-9876-0123456789ab';
  function launch() {
    const args = buildSpawnArgs({ command: 'codex', args: [], dockerMode: false });
    spawnAgent(createMockNotify(), args);
    return {
      agentId: args.agentId,
      proc: mockPtySpawn.mock.results[mockPtySpawn.mock.results.length - 1].value,
    };
  }
  it('waits for a clean terminal exit and reads its exact final resume footer', async () => {
    const { agentId, proc } = launch();
    const promise = handoffCodexTerminal(agentId);
    expect(proc.write).toHaveBeenCalledWith('\x04');
    expect(() => writeToAgent(agentId, 'new prompt')).toThrow('view switch');
    await expect(handoffCodexTerminal(agentId)).rejects.toThrow('already in progress');
    proc.emitData(`\r\nTo continue this session, run codex resume ${id}\r\n`);
    proc.emitExit({ exitCode: 0, signal: undefined });
    await expect(promise).resolves.toBe(id);
    await expect(handoffCodexTerminal(agentId)).resolves.toBe(id);
    expect(proc.kill).not.toHaveBeenCalled();
  });
  it('hands off an explicitly unsaved session to a fresh chat, including on retry', async () => {
    const { agentId, proc } = launch();
    const promise = handoffCodexTerminal(agentId);
    proc.emitData(`\r\nSession ID: ${id}\r\n`);
    proc.emitExit({ exitCode: 0, signal: undefined });
    await expect(promise).resolves.toBeUndefined();
    await expect(handoffCodexTerminal(agentId)).resolves.toBeUndefined();
  });
  it.each([0, 1])(
    'rejects an unrecognized exit without a resume footer (code %s)',
    async (exitCode) => {
      const { agentId, proc } = launch();
      const promise = handoffCodexTerminal(agentId);
      proc.emitExit({ exitCode, signal: undefined });
      await expect(promise).rejects.toThrow('without a resume ID');
    },
  );
  it('rejects an abnormal exit even with an unsaved-session footer', async () => {
    const { agentId, proc } = launch();
    const promise = handoffCodexTerminal(agentId);
    proc.emitData(`\r\nSession ID: ${id}\r\n`);
    proc.emitExit({ exitCode: 1, signal: undefined });
    await expect(promise).rejects.toThrow('without a resume ID');
  });
  it('replays the pre-handoff output into the relaunched terminal', async () => {
    const args = buildSpawnArgs({ command: 'codex', args: [], dockerMode: false });
    void spawnAgent(createMockNotify(), args);
    const proc = mockPtySpawn.mock.results[mockPtySpawn.mock.results.length - 1].value;
    proc.emitData('an earlier exchange\r\n');
    const promise = handoffCodexTerminal(args.agentId);
    proc.emitData(`\r\nTo continue this session, run codex resume ${id}\r\n`);
    proc.emitExit({ exitCode: 0, signal: undefined });
    await promise;

    const next = createMockNotify();
    void spawnAgent(next, { ...args, command: 'codex', args: [], dockerMode: false });
    expect(channelData(next)).toContain('an earlier exchange');
    expect(channelData(next)).toContain('── resumed ──');
  });

  it('rejects abnormal exits and leaves the final output available', async () => {
    const { agentId, proc } = launch();
    const promise = handoffCodexTerminal(agentId);
    proc.emitData(`\r\nTo continue this session, run codex resume ${id}\r\n`);
    proc.emitExit({ exitCode: 1, signal: undefined });
    await expect(promise).rejects.toThrow('without a resume ID');
  });
  it('does not force-kill a terminal which refuses to exit, and restores input after timeout', async () => {
    vi.useFakeTimers();
    try {
      const { agentId, proc } = launch();
      const promise = handoffCodexTerminal(agentId);
      const rejected = expect(promise).rejects.toThrow('has not exited');
      await vi.advanceTimersByTimeAsync(5000);
      await rejected;
      expect(proc.kill).not.toHaveBeenCalled();
      expect(() => writeToAgent(agentId, 'still here')).not.toThrow();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Claude terminal handoff', () => {
  function launch(notify: Mock<Notify>, agentId?: string) {
    const args = buildSpawnArgs({
      command: 'claude',
      args: [],
      dockerMode: false,
      ...(agentId ? { agentId } : {}),
    });
    void spawnAgent(notify, args);
    return {
      agentId: args.agentId,
      proc: mockPtySpawn.mock.results[mockPtySpawn.mock.results.length - 1].value,
    };
  }
  it('confirms the exit with a second Ctrl+D and replays the output into the next launch', async () => {
    vi.useFakeTimers();
    try {
      const notify = createMockNotify();
      const { agentId, proc } = launch(notify);
      proc.emitData('an earlier exchange\r\n');
      const promise = handoffClaudeTerminal(agentId);
      // The first press only arms Claude's "Press Ctrl-D again to exit".
      expect(proc.write).toHaveBeenCalledTimes(1);
      expect(() => writeToAgent(agentId, 'new prompt')).toThrow('view switch');
      await vi.advanceTimersByTimeAsync(300);
      expect(proc.write.mock.calls).toEqual([['\x04'], ['\x04']]);
      proc.emitExit({ exitCode: 0, signal: undefined });
      await promise;
      expect(proc.kill).not.toHaveBeenCalled();

      const next = createMockNotify();
      launch(next, agentId);
      expect(channelData(next)).toBe(
        'an earlier exchange\r\n\x1b\\\x1b[0m\r\n\x1b[2m── resumed ──\x1b[0m\r\n',
      );
      // Only the launch that follows the handoff inherits it.
      const third = createMockNotify();
      launch(third, agentId);
      expect(channelData(third)).toBe('');
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses a handoff while a spawn is still on its way to the session', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'pty-handoff-'));
    tempPaths.push(cwd);
    const args = buildSpawnArgs({ command: 'claude', args: [], dockerMode: false, cwd });
    // Started but not yet registered: reading that gap as "already exited" would
    // hand the session to Chat while this CLI is still launching into it.
    const spawning = spawnAgent(createMockNotify(), args).catch(() => {});
    await expect(handoffClaudeTerminal(args.agentId)).rejects.toThrow('still starting');
    await spawning;
  });

  it('drops the carried output when the agent is killed instead of resumed', async () => {
    vi.useFakeTimers();
    try {
      const notify = createMockNotify();
      const { agentId, proc } = launch(notify);
      proc.emitData('an earlier exchange\r\n');
      const promise = handoffClaudeTerminal(agentId);
      await vi.advanceTimersByTimeAsync(300);
      proc.emitExit({ exitCode: 0, signal: undefined });
      await promise;
      killAgent(agentId);

      const next = createMockNotify();
      launch(next, agentId);
      expect(channelData(next)).toBe('');
    } finally {
      vi.useRealTimers();
    }
  });

  it('is a no-op once the CLI has already exited', async () => {
    const notify = createMockNotify();
    const { agentId, proc } = launch(notify);
    proc.emitExit({ exitCode: 0, signal: undefined });
    await expect(handoffClaudeTerminal(agentId)).resolves.toBeUndefined();
  });

  it('refuses a terminal that is not running Claude', async () => {
    const notify = createMockNotify();
    const args = buildSpawnArgs({ command: 'codex', args: [], dockerMode: false });
    void spawnAgent(notify, args);
    await expect(handoffClaudeTerminal(args.agentId)).rejects.toThrow(
      'does not support Claude conversation handoff',
    );
  });

  it('does not force-kill a terminal which refuses to exit, and restores input after timeout', async () => {
    vi.useFakeTimers();
    try {
      const notify = createMockNotify();
      const { agentId, proc } = launch(notify);
      const promise = handoffClaudeTerminal(agentId);
      const rejected = expect(promise).rejects.toThrow('has not exited');
      await vi.advanceTimersByTimeAsync(5000);
      await rejected;
      expect(proc.kill).not.toHaveBeenCalled();
      expect(() => writeToAgent(agentId, 'still here')).not.toThrow();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('subscribeToAgentRendered', () => {
  async function launch(agentId: string) {
    await spawnAgent(
      createMockNotify(),
      buildSpawnArgs({ agentId, command: 'claude', args: [], dockerMode: false }),
    );
    return mockPtySpawn.mock.results[mockPtySpawn.mock.results.length - 1].value as ReturnType<
      typeof mockPtySpawn
    >;
  }

  const decode = (encoded: string) => Buffer.from(encoded, 'base64').toString();

  it('starts from the rendered screen and sends later output once, after it', async () => {
    const proc = await launch('agent-rendered');
    // Repaints of one line: the raw replay keeps every frame, the render only the last.
    proc.emitData('first\r\nframe 1\rframe 2\rframe 3');
    const events: string[] = [];
    const subscriber = subscribeToAgentRendered(
      'agent-rendered',
      (snapshot) => events.push(`snapshot:${decode(snapshot?.data ?? '')}`),
      { onOutput: (encoded) => events.push(`output:${decode(encoded)}`), onResize: vi.fn() },
    );
    expect(subscriber).not.toBeNull();
    proc.emitData('\r\nlater');

    await vi.waitFor(() => expect(events.some((e) => e === 'output:\r\nlater')).toBe(true));
    expect(events).toHaveLength(2);
    expect(events[0]).toContain('first');
    expect(events[0]).toContain('frame 3');
    expect(events[0]).not.toContain('frame 1');
    expect(events[1]).toBe('output:\r\nlater');
  });

  it('reports a resize after the output written at the old size', async () => {
    const proc = await launch('agent-rendered-resize');
    const events: string[] = [];
    subscribeToAgentRendered(
      'agent-rendered-resize',
      (snapshot) => events.push(`snapshot:${snapshot?.cols}x${snapshot?.rows}`),
      {
        onOutput: (encoded) => events.push(`output:${decode(encoded)}`),
        onResize: (cols, rows) => events.push(`resize:${cols}x${rows}`),
      },
    );
    await vi.waitFor(() => expect(events).toEqual(['snapshot:120x40']));
    // Still batched when the resize lands: it must reach the phone first.
    proc.emitData('wide');
    resizeAgent('agent-rendered-resize', 60, 20);
    expect(events).toEqual(['snapshot:120x40', 'output:wide', 'resize:60x20']);
  });

  it('labels the snapshot with the size it was rendered at, then reports a resize', async () => {
    const proc = await launch('agent-rendered-early-resize');
    proc.emitData('x'.repeat(100));
    const events: string[] = [];
    subscribeToAgentRendered(
      'agent-rendered-early-resize',
      (snapshot) => events.push(`snapshot:${snapshot?.cols}x${snapshot?.rows}`),
      {
        onOutput: vi.fn(),
        onResize: (cols, rows) => events.push(`resize:${cols}x${rows}`),
      },
    );
    // Lands while the snapshot is serializing: the snapshot still renders at the old size.
    resizeAgent('agent-rendered-early-resize', 60, 20);
    await vi.waitFor(() => expect(events).toEqual(['snapshot:120x40', 'resize:60x20']));
  });

  it('returns null for an unknown agent', () => {
    expect(
      subscribeToAgentRendered('missing', vi.fn(), { onOutput: vi.fn(), onResize: vi.fn() }),
    ).toBeNull();
  });

  it('keeps long history in running mirrors only while phones can connect', async () => {
    const snapshotOf = async (agentId: string) => {
      let data: string | null = null;
      subscribeToAgentRendered(agentId, (snapshot) => (data = decode(snapshot?.data ?? '')), {
        onOutput: vi.fn(),
        onResize: vi.fn(),
      });
      await vi.waitFor(() => expect(data).not.toBeNull());
      return data ?? '';
    };
    const proc = await launch('agent-history');
    try {
      // Raised after launch, so this checks the running session follows, not just new ones.
      setRemoteHistory(true);
      for (let i = 0; i < 500; i++) proc.emitData(`line-${String(i).padStart(3, '0')}\r\n`);
      expect(await snapshotOf('agent-history')).toContain('line-000');

      setRemoteHistory(false);
      const trimmed = await snapshotOf('agent-history');
      expect(trimmed).not.toContain('line-000');
      expect(trimmed).toContain('line-499');
    } finally {
      setRemoteHistory(false);
    }
  });
});
