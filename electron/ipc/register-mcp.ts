import { app, type BrowserWindow, ipcMain } from 'electron';
import fs from 'fs';
import { IPC } from './channels.js';
import { appendGitInfoExcludeBlock } from './git-exclude.js';
import { getMCPLogs } from '../remote/mcp-log.js';
import { redactServerUrl } from '../remote/network-address.js';
import { atomicWriteFileSync } from '../mcp/atomic.js';
import { isCodexCommand } from '../mcp/agent-args.js';
import { ANTIGRAVITY_MCP_CONFIG, prepareAntigravityConfigDir } from '../mcp/antigravity-config.js';
import type { McpRuntime } from './mcp-runtime.js';
import {
  copyMcpServerIntoMount,
  getDockerMcpServerDestPath,
  hostMcpServerPath,
} from './mcp-paths.js';
import path from 'path';
import { warn as logWarn } from '../log.js';
import { detectStaleDockerMCPUrl, getMCPRemoteServerUrl } from '../mcp/config.js';
import {
  buildCoordinatorLaunchArgs,
  buildCoordinatorMCPConfig,
  selectMcpJsonDir,
  selectMcpJsonFile,
  shouldWriteMcpJson,
  validateStartMCPServerArgs,
} from './mcp-launch-config.js';

/** Starts the MCP server for a coordinator and reports on it. */
export function registerMcpHandlers(win: BrowserWindow, mcp: McpRuntime): void {
  const { transport } = mcp;
  let lastMcpConfigPath: string | null = null;

  // StartMCPServer registered eagerly (not inside registerCoordinatorHandlers) so the
  // renderer can call it during app-restore before ensureCoordinator() resolves.
  ipcMain.handle(
    IPC.StartMCPServer,
    async (
      _e,
      args: {
        coordinatorTaskId: string;
        projectId: string;
        projectRoot: string;
        coordinatorBranch?: string;
        worktreePath?: string;
        skipPermissions?: boolean;
        propagateSkipPermissions?: boolean;
        agentCommand?: string;
        agentArgs?: string[];
        agentSkipArgs?: string[];
        agentEnvFile?: string;
        dockerContainerName?: string;
        dockerImage?: string;
        maxConcurrentTasks?: number;
        verifyCommand?: string;
      },
    ) => {
      validateStartMCPServerArgs(args as unknown as Record<string, unknown>);

      // Fail fast on malformed .mcp.json BEFORE any coordinator state mutations.
      // Only the read/parse happens here; the merge step (which needs mcpConfig) runs later.
      const mcpJsonDir = selectMcpJsonDir(args.worktreePath, args.projectRoot);
      const mcpJsonFile = selectMcpJsonFile(args.agentCommand);
      let worktreeMcpPath: string | undefined;
      let mcpFileExistedBefore = false;
      let existingMcpContent: Record<string, unknown> = {};
      // Outside Docker every agent but agy gets the config by launch flag, and Codex always does.
      const agentNeedsMcpJson =
        Boolean(args.dockerContainerName) && !isCodexCommand(args.agentCommand ?? 'claude');
      if (
        mcpJsonDir &&
        (mcpJsonFile !== '.mcp.json' || shouldWriteMcpJson(mcpJsonDir, agentNeedsMcpJson))
      ) {
        // Before the read: a linked `.agents` would put the token in another checkout.
        if (mcpJsonFile === ANTIGRAVITY_MCP_CONFIG) prepareAntigravityConfigDir(mcpJsonDir);
        worktreeMcpPath = path.join(mcpJsonDir, mcpJsonFile);
        mcpFileExistedBefore = fs.existsSync(worktreeMcpPath);
        if (mcpFileExistedBefore) {
          let rawContent: string;
          try {
            rawContent = fs.readFileSync(worktreeMcpPath, 'utf-8');
          } catch (e) {
            throw new Error(`Failed to read ${worktreeMcpPath}: ${String(e)}`);
          }
          let parsed: unknown;
          try {
            parsed = JSON.parse(rawContent);
          } catch {
            throw new Error(
              `${worktreeMcpPath} contains invalid JSON — fix or remove it before starting the coordinator`,
            );
          }
          // `null` or an array parses, but the merge below needs an object.
          if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
            throw new Error(
              `${worktreeMcpPath} must hold a JSON object — fix or remove it before starting the coordinator`,
            );
          }
          existingMcpContent = parsed as Record<string, unknown>;
        }
      }

      await mcp.ensureCoordinator();
      const coordinator = mcp.coordinator();
      if (!coordinator) return;

      // Set coordinator's default project + coordinator task ID, and register this coordinator
      // so create_task / list_tasks know about it. Idempotent — safe to call on restore.
      coordinator.setDefaultProject(args.projectId, args.projectRoot, args.coordinatorTaskId);
      coordinator.registerCoordinator(args.coordinatorTaskId, args.projectId, {
        branchName: args.coordinatorBranch,
        worktreePath: args.worktreePath,
        skipPermissions: Boolean(args.skipPermissions && args.propagateSkipPermissions),
        maxConcurrentTasks: args.maxConcurrentTasks,
        verifyCommand: args.verifyCommand,
      });

      await transport.ensureForMcp(!!args.dockerContainerName);
      const server = transport.current();
      if (!server) throw new Error('MCP transport unavailable.');

      const hostServerPath = hostMcpServerPath();
      // Warn only: the agent CLI spawns this file later, so a missing bundle would
      // otherwise surface as an opaque "MCP server failed to start" in the agent.
      if (!fs.existsSync(hostServerPath))
        logWarn(
          'mcp',
          `MCP server bundle not found at ${hostServerPath}; agent MCP tools will fail`,
        );

      // In Docker mode the server is copied into the worktree so the container can reach it.
      // Compute the destination path now (pure, no side effects) so we can build mcpConfig
      // and mergedMcpJson before committing any Docker filesystem writes.
      const dockerMcpServerPath = args.dockerContainerName
        ? getDockerMcpServerDestPath(args.worktreePath, args.projectRoot)
        : undefined;
      const mcpServerPath = dockerMcpServerPath ?? hostServerPath;

      const serverUrl = getMCPRemoteServerUrl(server.port, args.dockerContainerName);

      // Build mcpConfig and mergedMcpJson (pure computation — no filesystem or state side effects).
      // Doing this before any Docker copy or coordinator mutation ensures that if .mcp.json
      // merge logic ever grows fallible, Docker residue is never left behind.
      const mcpConfig = buildCoordinatorMCPConfig({
        mcpServerPath,
        serverUrl,
        token: server.coordinatorTokenFor(args.coordinatorTaskId),
        coordinatorTaskId: args.coordinatorTaskId,
        skipPermissions: args.skipPermissions,
        propagateSkipPermissions: args.propagateSkipPermissions,
      });

      const configJson = JSON.stringify(mcpConfig, null, 2);

      // Merge mcpConfig into the pre-validated existingMcpContent (parsed above,
      // before any coordinator state was mutated).
      // Capture the previous parallel-code entry so deregistration can restore it instead of
      // unconditionally deleting it (which would remove a user-owned entry).
      const existingServers =
        (existingMcpContent.mcpServers as Record<string, unknown> | undefined) ?? {};
      const previousMcpParallelCode: unknown = existingServers['parallel-code'];
      let mergedMcpJson: string | undefined;
      if (mcpJsonDir && worktreeMcpPath) {
        existingMcpContent.mcpServers = { ...existingServers, ...mcpConfig.mcpServers };
        mergedMcpJson = JSON.stringify(existingMcpContent, null, 2);
      }

      // All pure computation done. Now commit side effects: coordinator state mutations,
      // Docker filesystem writes, MCP config file writes.
      if (dockerMcpServerPath) {
        // All pure computation (mcpConfig, mergedMcpJson) is done above.
        copyMcpServerIntoMount(hostServerPath, dockerMcpServerPath);
        coordinator.setDockerContainerName(args.coordinatorTaskId, args.dockerContainerName ?? '');
        coordinator.setDockerImage(args.coordinatorTaskId, args.dockerImage ?? null);
        console.warn('[MCP] Docker mode: copied MCP server to', dockerMcpServerPath);
        // Keep .parallel-code/ out of git status in the sub-task worktree.
        // Use .git/info/exclude (local-only, never committed) to avoid dirtying
        // a tracked .gitignore file on every Docker coordinator startup.
        appendGitInfoExcludeBlock(
          args.worktreePath ?? args.projectRoot,
          '.parallel-code/',
          '# Parallel Code Docker MCP dir\n.parallel-code/\n',
          (err) => console.warn('[MCP] Could not git-exclude .parallel-code/:', err),
        );
      } else {
        coordinator.setDockerContainerName(args.coordinatorTaskId, null);
      }

      coordinator.setMCPServerInfo(
        args.coordinatorTaskId,
        serverUrl,
        server.coordinatorTokenFor(args.coordinatorTaskId),
        server.subtaskToken,
        mcpServerPath,
      );
      coordinator.setCoordinatorSpawnDefaults(args.coordinatorTaskId, {
        command: args.agentCommand ?? 'claude',
        args: args.agentArgs ?? [],
        skipArgs: args.agentSkipArgs ?? [],
      });
      coordinator.setCoordinatorAgentEnvFile(args.coordinatorTaskId, args.agentEnvFile);

      // In docker mode the coordinator agent auto-discovers .mcp.json in the project root.
      // No host-temp configPath needed.
      let configPath: string | undefined;
      if (!args.dockerContainerName) {
        configPath = path.join(
          app.getPath('temp'),
          `parallel-code-mcp-${args.coordinatorTaskId}.json`,
        );
        atomicWriteFileSync(configPath, configJson, { mode: 0o600 });
      }

      // Write .mcp.json for auto-discovery. Read before writing — merge only the
      // parallel-code key so we don't destroy user-defined entries. Track whether
      // we created the file so deregisterCoordinator can clean up correctly.
      if (mcpJsonDir && worktreeMcpPath && mergedMcpJson !== undefined) {
        atomicWriteFileSync(worktreeMcpPath, mergedMcpJson, { mode: 0o600 });
        const writtenMcpParallelCode: unknown = mcpConfig.mcpServers['parallel-code'];
        coordinator.setMcpJsonInfo(
          args.coordinatorTaskId,
          worktreeMcpPath,
          !mcpFileExistedBefore,
          previousMcpParallelCode,
          writtenMcpParallelCode,
        );

        // Append to .git/info/exclude (local-only gitignore, not committed)
        if (mcpJsonFile === '.mcp.json')
          appendGitInfoExcludeBlock(
            mcpJsonDir,
            '.mcp.json',
            '# Parallel Code MCP config (contains ephemeral token)\n.mcp.json\n',
            (err) => console.warn('[MCP] Could not git-exclude .mcp.json:', err),
          );

        console.warn('[MCP] MCP config written to:', worktreeMcpPath);

        const staleWarning = detectStaleDockerMCPUrl(serverUrl, args.dockerContainerName);
        if (staleWarning) {
          logWarn('mcp', staleWarning);
          if (!win.isDestroyed()) {
            win.webContents.send(IPC.MCP_StaleUrlWarning, { message: staleWarning });
          }
        }
      }

      if (configPath) {
        lastMcpConfigPath = configPath;
        console.warn('[MCP] Config written to:', configPath);
      }
      const mcpLaunchArgs = buildCoordinatorLaunchArgs(
        args.agentCommand ?? 'claude',
        configPath,
        mcpConfig,
      );
      console.warn('[MCP] Server path:', mcpServerPath);
      console.warn('[MCP] Remote URL:', redactServerUrl(serverUrl));

      return {
        configPath,
        mcpLaunchArgs,
        serverUrl,
        port: server.port,
      };
    },
  );

  ipcMain.handle(IPC.StopMCPServer, async () => {
    // The MCP server process is spawned by the agent CLI via launch args,
    // not by us. This handler is a no-op but kept for API completeness.
  });

  ipcMain.handle(IPC.GetMCPStatus, () => {
    // The MCP server process is spawned by the agent CLI via launch args,
    // not by us. We report whether the remote HTTP server that the MCP
    // server connects to is running — if it's up, MCP tools should work.
    const server = transport.current();
    return {
      // A phone-only remote server is not MCP: require an active coordinator too.
      running: server !== null && mcp.coordinator()?.hasActiveCoordinator() === true,
      port: server?.port ?? null,
      // TODO: Surface this from the coordinator map if the UI needs it.
      coordinatorTaskId: null,
      mcpConfigPath: lastMcpConfigPath ?? null,
    };
  });

  ipcMain.handle(IPC.GetMCPLogs, () => getMCPLogs());
}
