import { app, ipcMain } from 'electron';
import crypto from 'crypto';
import fs from 'fs';
import { IPC } from './channels.js';
import type { McpRuntime } from './mcp-runtime.js';
import path from 'path';
import { assertString, validatePath } from './validate.js';
import { validateBranchName, validateUUID } from '../mcp/validation.js';
import { removeCoordinatorTempConfig, validateOptionalVerifyCommand } from './mcp-launch-config.js';

/** Coordination channels; registered once the coordinator has loaded. */
export function registerCoordinatorHandlers(mcp: McpRuntime): void {
  const { transport, delegation } = mcp;

  // NOTE: StartMCPServer is registered eagerly (in register-mcp.ts) so the
  // renderer can call it during restore before ensureCoordinator() completes.

  ipcMain.handle(
    IPC.MCP_ControlChanged,
    (_e, args: { taskId: string; controlledBy: 'coordinator' | 'human' }) => {
      assertString(args.taskId, 'taskId');
      if (args.controlledBy !== 'coordinator' && args.controlledBy !== 'human') {
        throw new Error(`Invalid controlledBy: ${String(args.controlledBy)}`);
      }
      const coordinator = mcp.coordinator();
      if (!coordinator) throw new Error('Task coordination is not initialized');

      coordinator.setTaskControl(args.taskId, args.controlledBy);
    },
  );

  ipcMain.handle(
    IPC.MCP_CoordinatorRegistered,
    (
      _e,
      args: {
        coordinatorTaskId: string;
        projectId: string;
        coordinatorBranch?: string;
        worktreePath?: string;
        verifyCommand?: string;
      },
    ) => {
      assertString(args.coordinatorTaskId, 'coordinatorTaskId');
      assertString(args.projectId, 'projectId');
      if (args.coordinatorBranch !== undefined) {
        validateBranchName(args.coordinatorBranch, 'coordinatorBranch');
      }
      validateOptionalVerifyCommand(args.verifyCommand);
      mcp.coordinator()?.registerCoordinator(args.coordinatorTaskId, args.projectId, {
        branchName: args.coordinatorBranch,
        worktreePath: args.worktreePath,
        verifyCommand: args.verifyCommand,
      });
    },
  );

  ipcMain.handle(
    IPC.MCP_CoordinatorDeregistered,
    async (_e, args: { coordinatorTaskId: string }) => {
      // Validate before the ID is joined into a temp path below (traversal).
      validateUUID(args.coordinatorTaskId, 'coordinatorTaskId');
      mcp.coordinator()?.deregisterCoordinator(args.coordinatorTaskId);
      // Clean up the host-temp MCP config file written by StartMCPServer (non-Docker only).
      removeCoordinatorTempConfig(
        path.join(app.getPath('temp'), `parallel-code-mcp-${args.coordinatorTaskId}.json`),
      );
      // Stop the remote server when the last coordinator exits if:
      // - MCP started the server and user hasn't separately requested manual access, OR
      // - the user explicitly requested stop while coordinator was active (pendingStop)
      await transport.stopIfIdle();
    },
  );

  // Autofire miss threshold reached — renderer already cleared the staged notification locally.
  // Ack the batch on the backend and mark affected sub-tasks as needsReview.
  ipcMain.handle(
    IPC.MCP_CoordinatorNotificationDropAck,
    (_e, args: { coordinatorTaskId: string; batchId: string }) => {
      assertString(args.coordinatorTaskId, 'coordinatorTaskId');
      assertString(args.batchId, 'batchId');
      mcp.coordinator()?.dropNotification(args.coordinatorTaskId, args.batchId);
    },
  );

  ipcMain.handle(IPC.MCP_CoordinatedTaskPromptDelivered, (_e, args: { taskId: string }) => {
    assertString(args.taskId, 'taskId');
    mcp.coordinator()?.markPromptDelivered(args.taskId);
  });

  ipcMain.handle(
    IPC.MCP_CoordinatorNotificationAck,
    (_e, args: { coordinatorTaskId: string; batchId: string }) => {
      assertString(args.coordinatorTaskId, 'coordinatorTaskId');
      assertString(args.batchId, 'batchId');
      mcp.coordinator()?.ackNotification(args.coordinatorTaskId, args.batchId);
    },
  );

  ipcMain.handle(
    IPC.MCP_CoordinatorRestageAfterUserSend,
    (_e, args: { coordinatorTaskId: string }) => {
      assertString(args.coordinatorTaskId, 'coordinatorTaskId');
      mcp.coordinator()?.rescheduleRestageTimer(args.coordinatorTaskId);
    },
  );

  ipcMain.handle(IPC.MCP_TaskLandingReviewCleared, (_e, args: { taskId: string }) => {
    assertString(args.taskId, 'taskId');
    mcp.coordinator()?.markTaskReviewed(args.taskId);
  });

  ipcMain.handle(
    IPC.MCP_CoordinatedTaskClosed,
    (_e, args: { taskId: string; coordinatorTaskId: string }) => {
      assertString(args.taskId, 'taskId');
      assertString(args.coordinatorTaskId, 'coordinatorTaskId');
      mcp.coordinator()?.removeCoordinatedTask(args.taskId);
    },
  );

  ipcMain.handle(
    IPC.MCP_HydrateCoordinatedTask,
    (
      _e,
      args: {
        id: string;
        name: string;
        projectId: string;
        projectRoot: string;
        branchName: string;
        baseBranch?: string;
        integrationPolicy?: 'review' | 'automatic';
        worktreePath: string;
        coordinatorTaskId: string;
        controlledBy?: 'coordinator' | 'human';
        agentId?: string;
        completion?: import('../shared/completion-report.js').CompletionRecord;
        reviewRevision?: number;
        signalDoneAt?: string;
        signalDoneConsumed?: boolean;
        closeSuggestion?: import('../shared/close-suggestion.js').CloseSuggestion;
        archived?: boolean;
        verification?: import('../mcp/types.js').SubtaskVerification;
        landingState?: import('../mcp/types.js').LandingState;
        landingReason?: string;
        landingSummary?: string;
        landedMetadata?: import('../mcp/types.js').LandedMetadata;
        mcpConfigPath?: string;
        agentCommand?: string;
        preambleFileExistedBefore?: boolean;
        initialPrompt?: string;
      },
    ) => {
      assertString(args.id, 'id');
      validateUUID(args.id, 'id');
      assertString(args.name, 'name');
      assertString(args.projectId, 'projectId');
      validatePath(args.projectRoot, 'projectRoot');
      assertString(args.branchName, 'branchName');
      validateBranchName(args.branchName, 'branchName');
      if (args.baseBranch !== undefined) validateBranchName(args.baseBranch, 'baseBranch');
      validatePath(args.worktreePath, 'worktreePath');
      assertString(args.coordinatorTaskId, 'coordinatorTaskId');
      validateUUID(args.coordinatorTaskId, 'coordinatorTaskId');
      const coordinator = mcp.coordinator();
      if (!coordinator) throw new Error('Task coordination is not initialized');
      // Startup authority restore fails for a task whose worktree was removed
      // (e.g. an interrupted merge); name that instead of the generic authority error.
      if (!fs.existsSync(args.worktreePath))
        throw new Error(
          `Task worktree is missing (${args.worktreePath}). Close the task to remove it.`,
        );
      const authority = delegation.getTask(args.id);
      if (
        !authority ||
        authority.parentTaskId !== args.coordinatorTaskId ||
        authority.projectId !== args.projectId ||
        authority.projectRoot !== fs.realpathSync(args.projectRoot) ||
        authority.worktreePath !== fs.realpathSync(args.worktreePath) ||
        authority.branchName !== args.branchName ||
        authority.integrationPolicy !== args.integrationPolicy ||
        !delegation.capabilities(args.id)
      )
        throw new Error('Task authority was not validated. Restore the task before starting it.');
      if (args.agentCommand !== undefined) assertString(args.agentCommand, 'agentCommand');
      if (args.initialPrompt !== undefined) assertString(args.initialPrompt, 'initialPrompt');
      const result = coordinator.hydrateTask({
        id: args.id,
        name: args.name,
        projectId: args.projectId,
        projectRoot: args.projectRoot,
        branchName: args.branchName,
        baseBranch: args.baseBranch,
        integrationPolicy: args.integrationPolicy,
        worktreePath: args.worktreePath,
        agentId: args.agentId ?? crypto.randomUUID(),
        coordinatorTaskId: args.coordinatorTaskId,
        controlledBy: args.controlledBy,
        completion: args.completion,
        reviewRevision: args.reviewRevision,
        signalDoneAt: args.signalDoneAt,
        signalDoneConsumed: args.signalDoneConsumed,
        closeSuggestion: args.closeSuggestion,
        archived: args.archived === true,
        verification: args.verification,
        landingState: args.landingState,
        landingReason: args.landingReason,
        landingSummary: args.landingSummary,
        landedMetadata: args.landedMetadata,
        mcpConfigPath: args.mcpConfigPath,
        agentCommand: args.agentCommand,
        preambleFileExistedBefore: args.preambleFileExistedBefore,
        initialPrompt: args.initialPrompt,
      });
      // The renderer marks the child ready from this result, after storing its launch args.
      return result;
    },
  );
}
