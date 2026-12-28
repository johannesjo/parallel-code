import { type BrowserWindow, ipcMain } from 'electron';
import crypto from 'crypto';
import { IPC } from './channels.js';
import { getAgentActivitySnapshot } from '../agent-hooks/observations.js';
import {
  findAgentChat,
  getAgentChat,
  releaseChat,
  startAgentChat,
  startedAgentChat,
  stopAgentChat,
} from '../chat/sessions.js';
import { linkChatSession } from '../chat/peer-sessions.js';
import { askSideQuestion, runChatAction } from '../chat/actions.js';
import { isChatPermissionMode } from '../shared/agent-chat-types.js';
import {
  buildPtySpawnEnv,
  getAgentMeta,
  handoffClaudeTerminal,
  handoffCodexTerminal,
  validateCommand,
} from './pty.js';
import { loadEnvFile } from './env-file.js';
import { projectAgentEnv } from './project-env.js';
import { withAddDirMemory } from './add-dir-launch.js';
import { ensurePlansDirectory, startPlanWatcher } from './plans.js';
import { prepareCanvasMcp, removeCanvasConfig } from '../mcp/canvas-config.js';
import type { McpRuntime } from './mcp-runtime.js';
import { hostMcpServerPath } from './mcp-paths.js';
import { isAskCodeEffort, isChatModelId } from '../shared/ask-code-models.js';
import {
  assertOptionalBoolean,
  assertOptionalString,
  assertString,
  assertStringArray,
  validatePath,
} from './validate.js';
import { validateUUID } from '../mcp/validation.js';
import type { Notify } from './notify.js';

export interface AgentHandlerDeps {
  win: BrowserWindow;
  notify: Notify;
  mcp: McpRuntime;
}

/** Agent chats: start, hand over, and act on them. */
export function registerChatHandlers({ win, notify, mcp }: AgentHandlerDeps): void {
  const { transport, delegation } = mcp;
  ipcMain.handle(IPC.AgentHookSnapshot, () => getAgentActivitySnapshot());
  ipcMain.handle(IPC.AgentChat, async (_event, args: Record<string, unknown>) => {
    assertString(args.agentId, 'agentId');
    assertString(args.action, 'action');
    if (args.action === 'handoffToChat') {
      // Any older separate chat must also be idle before adopting the terminal's ID.
      await releaseChat(args.agentId);
      if (args.provider === 'claude') {
        // Claude's session id belongs to the pane, so nothing has to be read
        // back out of the terminal — it only has to stop holding the session.
        await handoffClaudeTerminal(args.agentId);
        return {};
      }
      return { threadId: await handoffCodexTerminal(args.agentId) };
    }
    if (args.action === 'handoffToTerminal') return releaseChat(args.agentId);
    if (args.action === 'start') {
      if (args.provider !== 'codex' && args.provider !== 'claude')
        throw new Error('Unsupported chat provider.');
      if (args.provider === 'codex' && getAgentMeta(args.agentId))
        throw new Error(
          'Switch from Terminal to Chat after Codex is idle to hand off this conversation.',
        );
      assertString(args.taskId, 'taskId');
      assertString(args.command, 'command');
      validateCommand(args.command);
      validatePath(args.cwd, 'cwd');
      assertOptionalString(args.envFile, 'envFile');
      assertOptionalString(args.projectId, 'projectId');
      assertOptionalString(args.threadId, 'threadId');
      assertOptionalBoolean(args.skipPermissions, 'skipPermissions');
      assertOptionalBoolean(args.autoReview, 'autoReview');
      assertOptionalBoolean(args.consultTools, 'consultTools');
      if (args.extraArgs !== undefined) assertStringArray(args.extraArgs, 'extraArgs');
      if (args.extraFolders !== undefined) {
        assertStringArray(args.extraFolders, 'extraFolders');
        for (const folder of args.extraFolders) validatePath(folder, 'extraFolders');
      }
      if (args.permissionMode !== undefined && !isChatPermissionMode(args.permissionMode))
        throw new Error('Invalid permission mode.');
      // Full ids such as claude-opus-5-5 come from an agent's own args, so no alias list here.
      if (args.model !== undefined && !isChatModelId(args.model))
        throw new Error('Invalid chat model.');
      if (args.effort !== undefined && !isAskCodeEffort(args.provider, args.effort))
        throw new Error('Invalid reasoning effort.');
      assertString(args.channelId, 'channelId');
      validateUUID(args.channelId, 'channelId');
      const channel = `channel:${args.channelId}`;
      const taskId = args.taskId;
      const command = args.command;
      const cwd = args.cwd as string;
      const agentId = args.agentId;
      const consultTools = args.consultTools === true;
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(taskId)) throw new Error('Invalid chat task ID.');
      const result = await startAgentChat(
        {
          provider: args.provider,
          agentId: args.agentId,
          taskId,
          command: args.command,
          cwd: args.cwd as string,
          threadId: args.threadId,
          skipPermissions: args.skipPermissions,
          permissionMode: args.permissionMode,
          model: args.model,
          effort: args.effort,
          extraArgs: args.extraArgs,
          extraFolders: args.extraFolders,
          autoReview: args.autoReview,
          env: withAddDirMemory(
            buildPtySpawnEnv(
              {},
              args.envFile ? loadEnvFile(args.envFile) : {},
              projectAgentEnv(args.projectId),
            ),
            command,
            // The SDK hands each additional directory to the CLI as these flags.
            (args.extraFolders ?? []).flatMap((folder: string) => ['--add-dir', folder]),
          ),
        },
        (state) => {
          if (!win.isDestroyed()) win.webContents.send(channel, state);
        },
        async () => {
          // A Claude terminal and chat can coexist: never share their credentials.
          const canvasId = crypto.randomUUID();
          let active = true;
          let unregister: (() => void) | undefined;
          const dispose = () => {
            if (!active) return;
            active = false;
            unregister?.();
            try {
              removeCanvasConfig(canvasId);
            } catch (error) {
              console.warn('Could not remove chat canvas credentials:', error);
            }
            void transport
              .stopIfIdle()
              .catch((error) =>
                console.warn('[MCP] Could not stop the idle chat transport:', error),
              );
          };
          try {
            const server = await transport.ensureForMcp(false);
            // The same task tools as its terminal: a chat often continues the terminal's
            // conversation, and Project chat must keep reading and creating its tasks.
            const capabilities = delegation.capabilities(taskId);
            const token = server.registerCanvasAgent(
              taskId,
              canvasId,
              () => active,
              capabilities && { sessionInstanceId: crypto.randomUUID(), capabilities },
            );
            // Peers reach the chat through this session: they read its transcript and their
            // prompts go through its send action, as consult notices do.
            // A closing chat disposes its session at once, unlinking it, so the agent's
            // current chat is always the one this session was prepared for.
            const unlink = linkChatSession(canvasId, () => findAgentChat(agentId));
            unregister = () => {
              unlink();
              server.unregisterCanvasAgent(canvasId);
            };
            const serverPath = hostMcpServerPath();
            const { args: launchArgs, mcpServers } = prepareCanvasMcp({
              command,
              taskId,
              agentId: canvasId,
              cwd,
              serverPath,
              port: server.port,
              token,
              sessionCapabilities: capabilities,
              consultTools,
            });
            return { args: launchArgs, mcpServers, dispose };
          } catch (error) {
            dispose();
            console.warn('Canvas MCP unavailable; starting chat without canvas tools:', error);
            return undefined;
          }
        },
      );
      try {
        ensurePlansDirectory(args.cwd as string);
        startPlanWatcher(notify, args.taskId, args.cwd as string);
      } catch (err) {
        console.warn('Failed to start chat plan watcher:', err);
      }
      return result;
    }
    if (args.action === 'stop') {
      // Ending the session is how a new conversation starts: the next start has no
      // running chat to reuse, and the caller decides whether to resume a thread.
      stopAgentChat(args.agentId);
      return;
    }
    if (args.action === 'setAutoReview') {
      if (typeof args.autoReview !== 'boolean') throw new Error('autoReview must be a boolean');
      // Without a running chat nothing has to change: the next one starts with the choice.
      const chat = await startedAgentChat(args.agentId);
      await chat?.setAutoReview?.(args.autoReview);
      return;
    }
    const chat = getAgentChat(args.agentId);
    if (args.action === 'setPermissionMode') {
      if (!isChatPermissionMode(args.permissionMode)) throw new Error('Invalid permission mode.');
      if (!chat.setPermissionMode) throw new Error('This agent cannot change its permission mode.');
      return chat.setPermissionMode(args.permissionMode);
    }
    // Desktop only: phones reach chats through their own action list, which omits it.
    if (args.action === 'shell') {
      assertString(args.command, 'command');
      if (!args.command.trim() || args.command.length > 100_000)
        throw new Error('Enter a command of at most 100,000 characters.');
      if (!chat.runShell) throw new Error('This agent cannot run shell commands from Chat.');
      return chat.runShell(args.command);
    }
    if (args.action === 'sideQuestion') return askSideQuestion(chat, args);
    return runChatAction(chat, args);
  });
}
