import { createHash } from 'crypto';
import { exec, plainPatchArgs } from '../ipc/git-exec.js';
import { readFileSync, existsSync, statSync, unlinkSync, mkdirSync } from 'fs';
import { lstatSync } from 'node:fs';
import { join, dirname } from 'path';
import { atomicWriteFileSync } from './atomic.js';
import { appendGitInfoExcludeBlocks, isTrackedByGit } from '../ipc/git-exclude.js';
import { warn as logWarn } from '../log.js';
import type { AutoDiscoveredMcpConfigState, CoordinatedTask } from './types.js';
import type { ParallelCodeMcpConfig } from './agent-args.js';

export const ANTIGRAVITY_MCP_CONFIG = '.agents/mcp_config.json';
function assertSafeConfigPath(workspace: string, file: string) {
  for (const target of [dirname(file), file]) {
    if (target === workspace) continue;
    try {
      if (lstatSync(target).isSymbolicLink())
        throw new Error(target + ' must not be a symbolic link.');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }
}
const KIMI_AUTO_DISCOVERED_MCP_PATHS = ['.kimi-code/mcp.json', '.mcp.json'] as const;

type McpJsonContent = Record<string, unknown> & {
  mcpServers?: Record<string, unknown>;
};

type RestoreMcpConfigResult = {
  status: 'none' | 'restored' | 'failed';
  managedEntry?: unknown;
};

function parseMcpJsonContent(configPath: string, raw: string): McpJsonContent {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`${configPath} contains invalid JSON`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${configPath} must contain a JSON object`);
  }

  const content = parsed as McpJsonContent;
  const servers = content.mcpServers;
  if (
    servers !== undefined &&
    (!servers || typeof servers !== 'object' || Array.isArray(servers))
  ) {
    throw new Error(`${configPath} mcpServers must be a JSON object`);
  }
  return content;
}

function readMcpJsonContent(configPath: string): McpJsonContent {
  if (!existsSync(configPath)) return {};
  return parseMcpJsonContent(configPath, readFileSync(configPath, 'utf-8'));
}

function mcpEntryFingerprint(value: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(value) ?? 'undefined')
    .digest('hex');
}

export function validateAutoDiscoveredMcpConfigState(
  value: unknown,
  worktreePath: string,
): AutoDiscoveredMcpConfigState | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const state = value as Record<string, unknown>;
  const allowedPaths = [...KIMI_AUTO_DISCOVERED_MCP_PATHS, ANTIGRAVITY_MCP_CONFIG].map((path) =>
    join(worktreePath, path),
  );
  if (typeof state.path !== 'string' || !allowedPaths.includes(state.path)) return undefined;
  if (
    typeof state.writtenParallelCodeFingerprint !== 'string' ||
    !/^[a-f0-9]{64}$/.test(state.writtenParallelCodeFingerprint)
  )
    return undefined;
  if (
    state.previousMode !== undefined &&
    (typeof state.previousMode !== 'number' ||
      !Number.isInteger(state.previousMode) ||
      state.previousMode < 0 ||
      state.previousMode > 0o777)
  )
    return undefined;
  return {
    path: state.path,
    writtenParallelCodeFingerprint: state.writtenParallelCodeFingerprint,
    previousMode: state.previousMode as number | undefined,
  };
}

function execStdout(result: Awaited<ReturnType<typeof exec>>): string {
  const stdout = typeof result === 'string' ? result : result.stdout;
  return typeof stdout === 'string' ? stdout : stdout.toString('utf8');
}

export function writeWorkspaceConfig(
  task: Pick<CoordinatedTask, 'worktreePath' | 'autoDiscoveredMcpConfig'> & { id?: string },
  mcpConfig: ParallelCodeMcpConfig,
  antigravity = false,
): void {
  const paths = antigravity ? ([ANTIGRAVITY_MCP_CONFIG] as const) : KIMI_AUTO_DISCOVERED_MCP_PATHS;
  const label = antigravity ? 'Antigravity' : 'Kimi';

  const writtenParallelCode = mcpConfig.mcpServers['parallel-code'];
  const priorState = task.autoDiscoveredMcpConfig;
  type Candidate = {
    relativePath: (typeof paths)[number];
    configPath: string;
    tracked: boolean;
  };
  const toCandidate = (relativePath: (typeof paths)[number]): Candidate => ({
    relativePath,
    configPath: join(task.worktreePath, relativePath),
    tracked: isTrackedByGit(task.worktreePath, relativePath),
  });
  let candidate: Candidate | undefined;
  assertSafeConfigPath(task.worktreePath, join(task.worktreePath, paths[0]));
  if (priorState) {
    const relativePath = paths.find((path) => join(task.worktreePath, path) === priorState.path);
    if (relativePath) candidate = toCandidate(relativePath);
  } else {
    for (const relativePath of paths) {
      const current = toCandidate(relativePath);
      if (!current.tracked) {
        candidate = current;
        break;
      }
    }
  }
  if (!candidate) {
    if (antigravity) throw new Error(ANTIGRAVITY_MCP_CONFIG + ' is tracked by Git');
    throw new Error(
      'Unable to create Kimi child MCP config: both .kimi-code/mcp.json and .mcp.json are tracked by Git.',
    );
  }
  if (candidate.tracked) {
    throw new Error(
      `Unable to create ${label} child MCP config: ${candidate.relativePath} is tracked by Git.`,
    );
  }

  if (candidate.relativePath === '.mcp.json') {
    // Kimi loads .kimi-code/mcp.json after .mcp.json. A server defined there
    // would replace the task-scoped server written to the fallback path.
    const preferredPath = join(task.worktreePath, KIMI_AUTO_DISCOVERED_MCP_PATHS[0]);
    if (readMcpJsonContent(preferredPath).mcpServers?.['parallel-code'] !== undefined) {
      throw new Error(
        `Unable to create ${label} child MCP config: ${KIMI_AUTO_DISCOVERED_MCP_PATHS[0]} already defines mcpServers["parallel-code"] and would override .mcp.json.`,
      );
    }
  }

  const { configPath, relativePath } = candidate;
  assertSafeConfigPath(task.worktreePath, configPath);
  const content = readMcpJsonContent(configPath);
  const existingParallelCode = content.mcpServers?.['parallel-code'];
  const isManagedCandidate = priorState?.path === configPath;
  if (existingParallelCode !== undefined && !isManagedCandidate) {
    throw new Error(
      `Unable to create ${label} child MCP config: ${relativePath} already defines mcpServers["parallel-code"].`,
    );
  }
  const servers = content.mcpServers ?? {};

  if (
    priorState?.path === configPath &&
    existingParallelCode !== undefined &&
    mcpEntryFingerprint(servers['parallel-code']) !== priorState.writtenParallelCodeFingerprint
  ) {
    logWarn('coordinator.kimi_mcp', 'auto-discovered MCP config changed; refusing overwrite', {
      taskId: task.id,
      configPath,
    });
    return;
  }

  const relativeDir = relativePath.includes('/')
    ? relativePath.slice(0, relativePath.lastIndexOf('/') + 1)
    : '';
  // Leading slash anchors both patterns to the worktree root. Without it a
  // slashless pattern such as `.mcp.json` matches at any depth and would hide
  // a user's nested config from git status.
  const configPattern = `/${relativePath}`;
  const atomicTmpPattern = `/${relativeDir}.parallel-code-atomic-*.tmp`;
  const excludePatterns = [
    {
      marker: configPattern,
      block: `# Parallel Code ${label} MCP config (contains ephemeral token)\n${configPattern}\n`,
    },
    {
      marker: atomicTmpPattern,
      block: `${atomicTmpPattern}\n`,
    },
  ];
  const result = appendGitInfoExcludeBlocks(task.worktreePath, excludePatterns, (err, markers) =>
    console.warn(
      `[MCP] Could not git-exclude child ${label} MCP paths ${markers.join(', ')}:`,
      err,
    ),
  );
  if (result !== 'appended' && result !== 'present') {
    throw new Error(
      `Unable to git-exclude ${label} child MCP credential paths ${configPattern}, ${atomicTmpPattern}; refusing to write them.`,
    );
  }

  content.mcpServers = { ...servers, 'parallel-code': writtenParallelCode };
  const currentMode = existsSync(configPath) ? statSync(configPath).mode & 0o777 : undefined;
  // Rotation must not replace the original user mode with our temporary 0600.
  // A different current mode is an explicit user edit and becomes the new mode
  // to restore. Older persisted state has no original mode; do not guess it.
  const previousMode =
    priorState?.path === configPath && (currentMode === 0o600 || currentMode === undefined)
      ? priorState.previousMode
      : currentMode;
  if (relativeDir && !existsSync(dirname(configPath))) mkdirSync(dirname(configPath));
  atomicWriteFileSync(configPath, JSON.stringify(content, null, 2), { mode: 0o600 });
  task.autoDiscoveredMcpConfig = {
    path: configPath,
    writtenParallelCodeFingerprint: mcpEntryFingerprint(writtenParallelCode),
    previousMode,
  };
}

function readManagedMcpEntryFromTaskConfig(
  task: CoordinatedTask,
  state: AutoDiscoveredMcpConfigState,
): unknown {
  if (!task.mcpConfigPath || !existsSync(task.mcpConfigPath)) return undefined;
  try {
    const entry = readMcpJsonContent(task.mcpConfigPath).mcpServers?.['parallel-code'];
    return mcpEntryFingerprint(entry) === state.writtenParallelCodeFingerprint ? entry : undefined;
  } catch (err) {
    logWarn('coordinator.kimi_mcp', 'failed to read per-task MCP config for history check', {
      taskId: task.id,
      configPath: task.mcpConfigPath,
      error: err instanceof Error ? err.message : String(err),
    });
    return undefined;
  }
}

export function restoreTaskAutoDiscoveredMcpConfig(task: CoordinatedTask): RestoreMcpConfigResult {
  const state = task.autoDiscoveredMcpConfig;
  if (!state) return { status: 'none' };

  try {
    assertSafeConfigPath(task.worktreePath, state.path);
    const content = readMcpJsonContent(state.path);
    const servers = content.mcpServers ?? {};
    const managedEntry = servers['parallel-code'];
    if (managedEntry === undefined) {
      const historicalManagedEntry = readManagedMcpEntryFromTaskConfig(task, state);
      if (historicalManagedEntry === undefined) return { status: 'failed' };
      task.autoDiscoveredMcpConfig = undefined;

      return { status: 'restored', managedEntry: historicalManagedEntry };
    }
    if (mcpEntryFingerprint(managedEntry) !== state.writtenParallelCodeFingerprint)
      return { status: 'failed' };

    delete servers['parallel-code'];

    const hasServers = Object.keys(servers).length > 0;
    const hasOtherKeys = Object.keys(content).some((key) => key !== 'mcpServers');
    if (!hasServers && !hasOtherKeys) {
      unlinkSync(state.path);
      task.autoDiscoveredMcpConfig = undefined;

      return { status: 'restored', managedEntry };
    }
    if (hasServers) content.mcpServers = servers;
    else delete content.mcpServers;
    const currentMode = statSync(state.path).mode & 0o777;
    const mode = currentMode === 0o600 ? (state.previousMode ?? 0o600) : currentMode;
    atomicWriteFileSync(state.path, JSON.stringify(content, null, 2), { mode });
    task.autoDiscoveredMcpConfig = undefined;

    return { status: 'restored', managedEntry };
  } catch (err) {
    logWarn('coordinator.kimi_mcp', 'failed to restore auto-discovered MCP config', {
      taskId: task.id,
      configPath: state.path,
      error: err instanceof Error ? err.message : String(err),
    });
    return { status: 'failed' };
  }
}

function extractManagedMcpTokens(managedEntry: unknown): string[] {
  if (!managedEntry || typeof managedEntry !== 'object' || Array.isArray(managedEntry)) return [];
  const env = (managedEntry as { env?: unknown }).env;
  if (!env || typeof env !== 'object' || Array.isArray(env)) return [];
  return ['PARALLEL_CODE_MCP_TOKEN', 'PARALLEL_CODE_MCP_DONE_TOKEN']
    .map((key) => (env as Record<string, unknown>)[key])
    .filter((value): value is string => typeof value === 'string' && value.length > 0);
}

export async function assertManagedMcpTokensAbsentFromGitHistory(
  task: CoordinatedTask,
  managedEntry: unknown,
): Promise<void> {
  const tokens = extractManagedMcpTokens(managedEntry);
  if (tokens.length === 0) {
    throw new Error(
      'Unable to verify managed workspace MCP tokens before landing or merge; refusing to continue.',
    );
  }
  const historyRange = task.baseBranch ? `${task.baseBranch}..HEAD` : 'HEAD';
  const result = await exec(
    'git',
    [
      'log',
      historyRange,
      '-m',
      '--text',
      '--no-textconv',
      ...plainPatchArgs(),
      '-p',
      '--format=',
      '--',
      ANTIGRAVITY_MCP_CONFIG,
      '.mcp.json',
      '.kimi-code/mcp.json',
      ':(glob)**/.parallel-code-atomic-*.tmp',
    ],
    { cwd: task.worktreePath, maxBuffer: 8 * 1024 * 1024 },
  );
  const history = execStdout(result);
  if (tokens.some((token) => history.includes(token))) {
    throw new Error(
      (task.antigravityWorkspaceMcp ? 'Managed Antigravity' : 'Managed Kimi') +
        ' MCP token was found in task Git history; refusing to land or merge until the token-bearing commit is removed.',
    );
  }
}

export function workspaceMcpRecoveryError(task: CoordinatedTask, operation: string): string {
  const configPath =
    task.autoDiscoveredMcpConfig?.path ?? join(task.worktreePath, '.kimi-code', 'mcp.json');
  return (
    `Unable to restore managed ${task.antigravityWorkspaceMcp ? 'Antigravity' : 'Kimi'} MCP config before ${operation}; refusing to validate, stage or merge a worktree that may contain ephemeral MCP tokens. ` +
    `Inspect ${configPath}. If you edited mcpServers["parallel-code"], preserve any intentional changes securely outside the worktree, then remove only that entry and retry; keep other MCP servers intact. ` +
    'If the entry was not edited, check that the config is valid JSON and its directory is writable before retrying. Do not commit this config or its tokens.'
  );
}
