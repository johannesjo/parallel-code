import { ipcMain } from 'electron';
import crypto from 'crypto';
import { IPC } from './channels.js';
import {
  countRunningAgents,
  getAgentMeta,
  killAgent,
  killAllAgents,
  listBusyShellIds,
  listRunningAgentIds,
  pauseAgent,
  resizeAgent,
  resumeAgent,
  spawnAgent,
  writeDocumentPrompt,
  writeToAgent,
} from './pty.js';
import { registerAttentionHandlers } from './register-attention.js';
import { ensurePlansDirectory, startPlanWatcher } from './plans.js';
import { buildScriptInvocation, optionalWorktreeScript } from './worktree-scripts.js';
import {
  canConfigureCanvasMcp,
  prepareCanvasMcpArgs,
  removeCanvasConfig,
} from '../mcp/canvas-config.js';
import { hostMcpServerPath } from './mcp-paths.js';
import { listAgents } from './agents.js';
import {
  assertInt,
  assertOptionalBoolean,
  assertOptionalString,
  assertString,
  assertStringArray,
  validatePath,
} from './validate.js';
import type { AgentHandlerDeps } from './register-chat.js';

/** Agent and shell terminals. */
export function registerAgentHandlers({ win, notify, mcp }: AgentHandlerDeps): void {
  const { transport, delegation, pendingSpawns, canvasOwners, wideBindAgents, needsWideBind } = mcp;
  ipcMain.handle(IPC.SpawnAgent, async (_e, args) => {
    assertString(args.command, 'command');
    assertStringArray(args.args, 'args');
    assertString(args.taskId, 'taskId');
    assertString(args.agentId, 'agentId');
    assertInt(args.cols, 'cols');
    assertInt(args.rows, 'rows');
    assertOptionalBoolean(args.dockerMode, 'dockerMode');
    assertOptionalString(args.dockerImage, 'dockerImage');
    assertOptionalBoolean(args.shareDockerAgentAuth, 'shareDockerAgentAuth');
    assertOptionalBoolean(args.attachExisting, 'attachExisting');
    assertOptionalBoolean(args.canvasMcp, 'canvasMcp');
    assertOptionalBoolean(args.consultTools, 'consultTools');
    if (args.managedMcpLaunchArgs !== undefined)
      assertStringArray(args.managedMcpLaunchArgs, 'managedMcpLaunchArgs');
    assertOptionalString(args.envFile, 'envFile');
    assertOptionalString(args.projectId, 'projectId');
    if (args.cwd) validatePath(args.cwd, 'cwd');
    // A project setup script runs in a task terminal of its own. The main
    // process picks the shell and flags, so the renderer never builds a
    // `-c` command line. A reattach to a running session ignores the command.
    args = { ...args, windowsVerbatimArgs: undefined };
    if (args.shellScript !== undefined) {
      const script = optionalWorktreeScript(args.shellScript, 'shellScript');
      if (script) {
        if (!args.isShell) throw new Error('shellScript is only allowed for shell terminals');
        const invocation = buildScriptInvocation(script, { docker: args.dockerMode === true });
        args = {
          ...args,
          command: invocation.file,
          args: invocation.args,
          windowsVerbatimArgs: invocation.windowsVerbatimArguments === true,
        };
      }
    }
    // Restarted Docker sub-tasks need the coordinator's MCP dir too; derive it
    // here so the renderer cannot choose host paths to mount.
    args = {
      ...args,
      dockerReadOnlyMounts: args.dockerMode
        ? mcp.coordinator()?.getDockerMcpMounts(args.taskId)
        : undefined,
    };
    const attaching = args.attachExisting && getAgentMeta(args.agentId);
    const releaseAdmission =
      attaching || args.isShell ? undefined : mcp.coordinator()?.reserveChildRestart(args.taskId);
    const pending = { sessionInstanceId: crypto.randomUUID() };
    pendingSpawns.set(args.agentId, pending);
    let usedCanvasTransport = false;
    const assertPendingSpawn = () => {
      if (pendingSpawns.get(args.agentId) !== pending || win.isDestroyed())
        throw new Error('Agent startup was cancelled.');
    };
    try {
      if (!args.isShell && args.cwd) {
        try {
          ensurePlansDirectory(args.cwd);
        } catch (err) {
          console.warn('Failed to set up plans directory:', err);
        }
      }
      const existing = args.attachExisting ? getAgentMeta(args.agentId) : null;
      // A same-id restart replaces the running session without a PTY exit; drop its stale need.
      if (!existing) {
        wideBindAgents.delete(args.agentId);
        usedCanvasTransport = canvasOwners.delete(args.agentId);
        transport.current()?.unregisterCanvasAgent(args.agentId);
        removeCanvasConfig(args.agentId);
        delegation.expireMessages();
      }
      let canvasTools = existing?.canvasTools === true;
      const coordinator = mcp.coordinator();
      let releaseCanvas: (() => void) | undefined;
      if (
        !existing &&
        !args.isShell &&
        transport.current() &&
        canConfigureCanvasMcp(args.command, [])
      ) {
        canvasTools = !!(
          coordinator?.isRegisteredCoordinator(args.taskId) || coordinator?.getTask(args.taskId)
        );
      }
      if (
        !existing &&
        !args.isShell &&
        coordinator?.getTask(args.taskId) &&
        delegation.getTask(args.taskId)
      ) {
        const server = await transport.ensureForMcp(args.dockerMode === true);
        usedCanvasTransport = true;
        assertPendingSpawn();
        canvasOwners.set(args.agentId, pending);
        const child = coordinator.getTask(args.taskId);
        let launchArgs: string[] | undefined;
        if (child?.agentId === args.agentId) {
          launchArgs = coordinator.refreshSessionMcp(args.taskId, args.command).mcpLaunchArgs;
        } else {
          // Split panes have independent launch identities and private credential files.
          const capabilities = delegation.capabilities(args.taskId);
          if (!capabilities || !canConfigureCanvasMcp(args.command, []))
            throw new Error('This child pane cannot use the managed MCP integration.');
          const token = server.registerCanvasAgent(args.taskId, args.agentId, undefined, {
            sessionInstanceId: pending.sessionInstanceId,
            capabilities,
          });
          launchArgs = prepareCanvasMcpArgs({
            ...args,
            serverPath: hostMcpServerPath(),
            port: server.port,
            token,
            sessionCapabilities: capabilities,
          });
        }
        const oldArgs: string[] = args.managedMcpLaunchArgs ?? [];
        const nextArgs: string[] = [...args.args];
        if (oldArgs.length) {
          const at = nextArgs.findIndex((_arg, index) =>
            oldArgs.every((arg, offset) => nextArgs[index + offset] === arg),
          );
          if (at < 0)
            throw new Error(
              'Managed child configuration changed. Reopen this task before restarting.',
            );
          nextArgs.splice(at, oldArgs.length, ...(launchArgs ?? []));
        } else if (launchArgs?.length) {
          if (!canConfigureCanvasMcp(args.command, nextArgs))
            throw new Error('Custom MCP configuration cannot be replaced automatically.');
          const separator = nextArgs.indexOf('--');
          nextArgs.splice(separator < 0 ? nextArgs.length : separator, 0, ...launchArgs);
        }
        args = { ...args, args: nextArgs };
        canvasTools = true;
        if (needsWideBind(args.dockerMode === true)) wideBindAgents.add(args.agentId);
        releaseCanvas = () => {
          server.unregisterCanvasAgent(args.agentId);
          wideBindAgents.delete(args.agentId);
        };
      }
      if (
        args.canvasMcp &&
        !args.isShell &&
        !existing &&
        canConfigureCanvasMcp(args.command, args.args)
      ) {
        try {
          const server = await transport.ensureForMcp(args.dockerMode === true);
          usedCanvasTransport = true;
          assertPendingSpawn();
          const serverPath = hostMcpServerPath();
          const capabilities = delegation.capabilities(args.taskId);
          const token = server.registerCanvasAgent(
            args.taskId,
            args.agentId,
            undefined,
            capabilities
              ? { sessionInstanceId: pending.sessionInstanceId, capabilities }
              : undefined,
          );
          canvasOwners.set(args.agentId, pending);
          if (needsWideBind(args.dockerMode === true)) wideBindAgents.add(args.agentId);
          releaseCanvas = () => {
            server.unregisterCanvasAgent(args.agentId);
            wideBindAgents.delete(args.agentId);
          };
          const launchArgs = prepareCanvasMcpArgs({
            ...args,
            serverPath,
            port: server.port,
            token,
            sessionCapabilities: capabilities,
          });
          // Keep options before an explicit end-of-options marker and preserve its prompt.
          const separator = args.args.indexOf('--');
          const index = separator < 0 ? args.args.length : separator;
          args = {
            ...args,
            args: [...args.args.slice(0, index), ...launchArgs, ...args.args.slice(index)],
          };
          canvasTools = true;
        } catch (error) {
          // The token is revoked here, so drop the ownership claim and the config that named it.
          // The agent still starts, just without canvas tools, and nothing later would clear them.
          if (canvasOwners.get(args.agentId) === pending) canvasOwners.delete(args.agentId);
          releaseCanvas?.();
          releaseCanvas = undefined;
          removeCanvasConfig(args.agentId);
          assertPendingSpawn();
          console.warn('Canvas MCP unavailable; starting the agent without canvas tools:', error);
        }
      }
      assertPendingSpawn();
      releaseAdmission?.assertAllowed();
      try {
        await spawnAgent(notify, canvasTools ? { ...args, canvasTools: true } : args, () => {
          assertPendingSpawn();
          releaseAdmission?.assertAllowed();
        });
      } catch (error) {
        // No PTY exit will ever arrive for this agent, so this is the last chance to revoke.
        // Skip only when a same-id restart has since minted its own token over ours: tearing
        // down then would strand it. A kill leaves nobody behind, and we must still clean up.
        if (canvasOwners.get(args.agentId) === pending) {
          canvasOwners.delete(args.agentId);
          releaseCanvas?.();
          removeCanvasConfig(args.agentId);
        }
        throw error;
      }
      if (!args.isShell && args.cwd) {
        try {
          startPlanWatcher(notify, args.taskId, args.cwd);
        } catch (err) {
          console.warn('Failed to start plan watcher:', err);
        }
      }
      const session = transport
        .current()
        ?.getSessionAgents()
        .find((item) => item.agentId === args.agentId);
      return {
        canvasTools,
        sessionInstanceId: session?.sessionInstanceId,
        capabilities: session?.capabilities,
      };
    } catch (error) {
      if (canvasOwners.get(args.agentId) === pending) {
        canvasOwners.delete(args.agentId);
        transport.current()?.unregisterCanvasAgent(args.agentId);
        wideBindAgents.delete(args.agentId);
        removeCanvasConfig(args.agentId);
        delegation.expireMessages();
      }
      throw error;
    } finally {
      releaseAdmission?.();
      if (pendingSpawns.get(args.agentId) === pending) pendingSpawns.delete(args.agentId);
      // Failed spawns and replacements without tools leave no canvas PTY to report an exit.
      // Let other callers sharing the listener finish registering first.
      if (usedCanvasTransport && !canvasOwners.has(args.agentId)) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        void transport
          .stopIfIdle()
          .catch((error) => console.warn('[MCP] Could not stop the idle transport:', error));
      }
    }
  });
  ipcMain.handle(IPC.WriteToAgent, (_e, args) => {
    assertString(args.agentId, 'agentId');
    assertString(args.data, 'data');
    if (args.automation === true && !delegation.isOrchestrationEnabled()) {
      throw new Error('Agent orchestration is disabled');
    }
    if (args.taskId !== undefined) {
      assertString(args.taskId, 'taskId');
      if (mcp.coordinator()?.isAutomationWriteInFlight(args.taskId)) return false;
    }
    if (args.documentPrompt === true) {
      assertString(args.taskId, 'taskId');
      return writeDocumentPrompt(
        args.taskId,
        args.agentId,
        args.data,
        () => mcp.coordinator()?.isAutomationWriteInFlight(args.taskId) ?? false,
      );
    }
    return writeToAgent(args.agentId, args.data, args.stopOnQuestion === true);
  });
  registerAttentionHandlers(
    win,
    (taskId) => mcp.coordinator()?.isAutomationWriteInFlight(taskId) ?? false,
  );
  ipcMain.handle(IPC.ResizeAgent, (_e, args) => {
    assertString(args.agentId, 'agentId');
    assertInt(args.cols, 'cols');
    assertInt(args.rows, 'rows');
    return resizeAgent(args.agentId, args.cols, args.rows);
  });
  ipcMain.handle(IPC.PauseAgent, (_e, args) => {
    assertString(args.agentId, 'agentId');
    return pauseAgent(args.agentId);
  });
  ipcMain.handle(IPC.ResumeAgent, (_e, args) => {
    assertString(args.agentId, 'agentId');
    return resumeAgent(args.agentId);
  });
  ipcMain.handle(IPC.KillAgent, (_e, args) => {
    assertString(args.agentId, 'agentId');
    pendingSpawns.delete(args.agentId);
    return killAgent(args.agentId);
  });
  ipcMain.handle(IPC.CountRunningAgents, () => countRunningAgents());
  ipcMain.handle(IPC.ListBusyShellIds, () => listBusyShellIds());
  ipcMain.handle(IPC.ListRunningAgentIds, () => listRunningAgentIds());
  ipcMain.handle(IPC.KillAllAgents, () => {
    pendingSpawns.clear();
    return killAllAgents();
  });

  ipcMain.handle(IPC.ListAgents, () => listAgents());
}
