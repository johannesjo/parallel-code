import fs from 'fs';
import { isTrackedByGit } from './git-exclude.js';
import { validateVerifyCommand } from './verify.js';
import {
  buildMcpLaunchArgs,
  isAntigravityCommand,
  isCodexCommand,
  type ParallelCodeMcpConfig,
} from '../mcp/agent-args.js';
import { ANTIGRAVITY_MCP_CONFIG } from '../mcp/antigravity-config.js';
import {
  assertInt,
  assertOptionalBoolean,
  assertOptionalString,
  assertString,
  assertStringArray,
  validatePath,
} from './validate.js';
import { validateBranchName, validateUUID } from '../mcp/validation.js';
import { errMessage, warn as logWarn } from '../log.js';

/** What StartMCPServer writes and passes to a coordinator agent, and the checks on its arguments. */

export function selectMcpJsonDir(worktreePath: string | undefined, projectRoot: string): string {
  return worktreePath ?? projectRoot;
}

/** Workspace MCP file the coordinator's agent discovers; agy has no `--mcp-config` flag. */
export function selectMcpJsonFile(agentCommand: string | undefined): string {
  return agentCommand && isAntigravityCommand(agentCommand) ? ANTIGRAVITY_MCP_CONFIG : '.mcp.json';
}

/**
 * Whether to merge the coordinator token into the workspace `.mcp.json`. A tracked file
 * would carry the token into a commit: skip it when a launch flag already carries the
 * config, and refuse to start when the agent can only discover the server from the file.
 */
export function shouldWriteMcpJson(dir: string, agentNeedsFile: boolean): boolean {
  if (agentNeedsFile) {
    if (isTrackedByGit(dir, '.mcp.json'))
      throw new Error(
        '.mcp.json is tracked by Git; a commit would publish its MCP token. Untrack it or run the coordinator without Docker.',
      );
    return true;
  }
  try {
    if (!isTrackedByGit(dir, '.mcp.json')) return true;
    logWarn('mcp', '.mcp.json is tracked by Git; passing the MCP config only by launch flag');
  } catch (err) {
    logWarn('mcp', `Not writing .mcp.json: ${errMessage(err)}`);
  }
  return false;
}

export interface CoordinatorMCPConfigOpts {
  mcpServerPath: string;
  serverUrl: string;
  token: string;
  coordinatorTaskId: string;
  skipPermissions?: boolean;
  propagateSkipPermissions?: boolean;
}

/** Builds the coordinator MCP server config used for launch args and `.mcp.json`. */
export function buildCoordinatorMCPConfig(opts: CoordinatorMCPConfigOpts): {
  mcpServers: {
    'parallel-code': {
      type: 'stdio';
      command: 'node';
      args: string[];
      env: Record<string, string>;
    };
  };
} {
  return {
    mcpServers: {
      'parallel-code': {
        type: 'stdio',
        command: 'node',
        args: [
          opts.mcpServerPath,
          '--url',
          opts.serverUrl,
          '--coordinator-id',
          opts.coordinatorTaskId,
          ...(opts.skipPermissions && opts.propagateSkipPermissions ? ['--skip-permissions'] : []),
        ],
        env: { PARALLEL_CODE_MCP_TOKEN: opts.token },
      },
    },
  };
}

/** The file is absent in Docker mode or after a prior cleanup; any other failure is logged. */
export function removeCoordinatorTempConfig(file: string): void {
  try {
    fs.unlinkSync(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT')
      logWarn('mcp', `Could not remove coordinator MCP config: ${errMessage(err)}`);
  }
}

/** Codex takes inline config in argv, which any local user can read via `ps`; point it at the
 *  0600 config file for the token instead (Docker has no host-readable file, so it stays inline). */
export function buildCoordinatorLaunchArgs(
  command: string,
  configPath: string | undefined,
  config: ParallelCodeMcpConfig,
): string[] {
  if (!configPath || !isCodexCommand(command))
    return buildMcpLaunchArgs(command, configPath, config);
  const server = config.mcpServers['parallel-code'];
  return buildMcpLaunchArgs(command, configPath, {
    mcpServers: {
      'parallel-code': { ...server, args: [...server.args, '--token-file', configPath], env: {} },
    },
  });
}

/** An empty string is allowed: it clears the command on an already-registered coordinator. */
export function validateOptionalVerifyCommand(command: unknown): void {
  assertOptionalString(command, 'verifyCommand');
  if (command) validateVerifyCommand(command);
}

/** Validates renderer-supplied args for StartMCPServer before any file I/O. Exported for testing. */
export function validateStartMCPServerArgs(args: Record<string, unknown>): void {
  validateUUID(args.coordinatorTaskId, 'coordinatorTaskId');
  assertString(args.projectId, 'projectId');
  validatePath(args.projectRoot, 'projectRoot');
  if (args.worktreePath !== undefined) validatePath(args.worktreePath, 'worktreePath');
  if (args.coordinatorBranch !== undefined) {
    validateBranchName(args.coordinatorBranch, 'coordinatorBranch');
  }
  if (args.agentCommand !== undefined) assertString(args.agentCommand, 'agentCommand');
  if (args.agentArgs !== undefined) assertStringArray(args.agentArgs, 'agentArgs');
  if (args.agentSkipArgs !== undefined) assertStringArray(args.agentSkipArgs, 'agentSkipArgs');
  assertOptionalString(args.agentEnvFile, 'agentEnvFile');
  assertOptionalBoolean(args.skipPermissions, 'skipPermissions');
  assertOptionalBoolean(args.propagateSkipPermissions, 'propagateSkipPermissions');
  if (args.maxConcurrentTasks !== undefined)
    assertInt(args.maxConcurrentTasks, 'maxConcurrentTasks');
  validateOptionalVerifyCommand(args.verifyCommand);
  if (args.dockerContainerName !== undefined) {
    assertString(args.dockerContainerName, 'dockerContainerName');
    if (!/^[a-zA-Z0-9_.-]+$/.test(args.dockerContainerName as string)) {
      throw new Error('dockerContainerName contains invalid characters');
    }
  }
  if (args.dockerImage !== undefined) {
    assertString(args.dockerImage, 'dockerImage');
    if (!(args.dockerImage as string).trim()) {
      throw new Error('dockerImage must not be blank');
    }
  }
}
