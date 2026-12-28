import { fileURLToPath } from 'url';
import { IPC } from './channels.js';
import { findAgentChat, listTaskChats, onAgentChatsChanged } from '../chat/sessions.js';
import { getAgentMeta } from './pty.js';
import { readTaskFile } from '../remote/task-file.js';
import { listTaskImages, readTaskImage, taskImageError } from '../remote/task-image.js';
import type { ReasoningDocument } from '../shared/reasoning.js';
import type { ReasoningUpdate } from '../shared/reasoning-state.js';
import type { CardPublishRequest } from '../shared/card-publish.js';
import type {
  MobileTaskRequest,
  RemoteProject,
  StartRemoteServerOptions,
} from '../remote/server-options.js';
import type {
  RemoteAgentChoice,
  RemoteAttentionState,
  RemoteCloseResult,
  RemoteCloudHandoff,
  RemoteMergeReadiness,
  RemoteMergeResult,
  RemoteProjectChatMessage,
  RemoteProjectChatSendResult,
  RemoteTaskContext,
  RemoteTaskDiff,
} from '../remote/protocol.js';
import { isKanbanAgentTaskId } from '../shared/project-page-agents.js';
import { getUserDataDir } from '../user-data-dir.js';
import type { MindMapDocument, MindMapUpdate } from '../shared/mindmap.js';
import type { CanvasRequest } from '../shared/canvas-view.js';
import type { AgentTourPayload } from '../shared/agent-tour.js';
import type { ConfidencePayload } from '../shared/task-confidence.js';
import type { CardConfigChange } from '../shared/card-config.js';
import type { PrDraft } from '../shared/pr-draft.js';
import type { GitHubCustomList } from '../shared/github-list.js';
import type { TaskSuggestionRequest, TaskSuggestionResult } from '../shared/task-suggestion.js';
import type { VisualizationOffer, VisualizationOfferResult } from '../shared/visualization.js';
import type { FinishRequestInput, FinishRequestResult } from '../shared/finish-request.js';
import type { DecisionFlagInput } from '../shared/project-chat-decision.js';
import type { ScheduleProposalInput, ScheduleProposalResult } from '../shared/schedule-proposal.js';
import type { McpRuntime } from './mcp-runtime.js';
import { consultBridge } from '../mcp/consult-register.js';
import path from 'path';
import { createAgentMemoryOps } from '../projects/memory-agent.js';
import { createAgentLibraryOps } from '../projects/library-agent.js';
import type { ConsultService } from '../mcp/consult.js';
import type { Notify } from './notify.js';
import type { CallRenderer } from './renderer-bridge.js';

/** What the main process caches about tasks for the phone. */
export interface RemoteTaskStatus {
  taskNames: Map<string, string>;
  /**
   * Renderer-derived per-task attention (needs input, working, ready, …), pushed
   * from the renderer via Remote_UpdateTaskStatus so the mobile overview can show
   * the same richer status as the desktop. The renderer owns this computation
   * (it depends on reactive terminal/git/steps state), so main just caches it.
   */
  taskAttention: Map<string, RemoteAttentionState>;
  taskContext: Map<string, RemoteTaskContext>;
  /** Not part of the context: a task that has a process again must not keep the flag. */
  suspendedTasks: Set<string>;
}

export interface RemoteServerOptionsDeps {
  callRenderer: CallRenderer;
  notify: Notify;
  mcp: McpRuntime;
  consults: ConsultService;
  status: RemoteTaskStatus;
  notifyMemoryChanged: (projectId: string) => void;
}

/** Connects the phone server to the coordinator, agent chats and the renderer. */
export function createRemoteServerOptions(
  deps: RemoteServerOptionsDeps,
): () => Omit<StartRemoteServerOptions, 'port' | 'host'> {
  const { callRenderer, notify, mcp, consults, notifyMemoryChanged } = deps;
  const { taskNames, taskAttention, taskContext, suspendedTasks } = deps.status;
  const { delegation } = mcp;
  /** The folder a phone may read a task's images from, as the renderer knows it. */
  async function taskFolder(taskId: string): Promise<string> {
    const { folder } = await callRenderer<{ folder: unknown }>(IPC.Remote_GetTaskFolderRequest, {
      taskId,
    });
    if (typeof folder !== 'string' || !folder) throw new Error('Task has no folder');
    return folder;
  }

  // The renderer owns tasks, so it says which project a task belongs to.
  const resolveTaskProject = (taskId: string) =>
    callRenderer<unknown>(IPC.MCP_MemoryContextRequest, { taskId });
  const agentMemory = createAgentMemoryOps({
    root: getUserDataDir,
    resolveTask: resolveTaskProject,
    onChanged: notifyMemoryChanged,
  });
  const agentLibrary = createAgentLibraryOps({
    root: getUserDataDir,
    resolveTask: resolveTaskProject,
  });
  const mobileTaskBridge = {
    readMemory: agentMemory.readMemory,
    proposeMemory: agentMemory.proposeMemory,
    searchLibrary: agentLibrary.searchLibrary,
    readLibrary: agentLibrary.readLibrary,
    readReasoning: (taskId: string) =>
      callRenderer<ReasoningDocument>(IPC.MCP_ReadReasoningRequest, { taskId }),
    updateReasoning: (taskId: string, update: ReasoningUpdate) =>
      callRenderer<ReasoningDocument>(IPC.MCP_UpdateReasoningRequest, { taskId, update }),
    readMindMap: (taskId: string) =>
      callRenderer<MindMapDocument>(IPC.MCP_ReadMindMapRequest, { taskId }),
    updateMindMap: (taskId: string, update: MindMapUpdate) =>
      callRenderer<MindMapDocument>(IPC.MCP_UpdateMindMapRequest, { taskId, update }),
    openCanvas: (taskId: string, request: CanvasRequest) =>
      callRenderer<{ ok: boolean }>(IPC.MCP_OpenCanvasRequest, { taskId, ...request }).then(
        () => {},
      ),
    publishTour: (taskId: string, payload: AgentTourPayload) =>
      callRenderer<{ ok: boolean }>(IPC.MCP_PublishTourRequest, { taskId, payload }),
    publishConfidence: (taskId: string, payload: ConfidencePayload) =>
      callRenderer<{ ok: boolean }>(IPC.MCP_PublishConfidenceRequest, { taskId, payload }),
    listCards: (taskId: string) => callRenderer<unknown>(IPC.MCP_ListCardsRequest, { taskId }),
    publishCard: (taskId: string, request: CardPublishRequest) =>
      callRenderer<{ ok: boolean }>(IPC.MCP_PublishCardRequest, { taskId, ...request }),
    readCardConfig: (taskId: string) =>
      callRenderer<unknown>(IPC.MCP_ReadCardConfigRequest, { taskId }),
    changeCardConfig: (taskId: string, change: CardConfigChange) =>
      callRenderer<unknown>(IPC.MCP_ChangeCardConfigRequest, { taskId, change }),
    publishPrDraft: (taskId: string, draft: PrDraft) =>
      callRenderer<{ ok: boolean }>(IPC.MCP_PublishPrDraftRequest, { taskId, draft }),
    publishFinishItems: (taskId: string, items: string[]) =>
      callRenderer<{ ok: boolean }>(IPC.MCP_PublishFinishItemsRequest, { taskId, items }),
    changeTaskSuggestions: (taskId: string, request: TaskSuggestionRequest) =>
      callRenderer<TaskSuggestionResult>(IPC.MCP_TaskSuggestionRequest, { taskId, request }),
    offerVisualization: (taskId: string, offer: VisualizationOffer) =>
      callRenderer<VisualizationOfferResult>(IPC.MCP_VisualizationOfferRequest, { taskId, offer }),
    requestFinish: (taskId: string, input: FinishRequestInput) =>
      callRenderer<FinishRequestResult>(IPC.MCP_FinishRequest, { taskId, input }),
    flagDecision: (taskId: string, input: DecisionFlagInput) =>
      callRenderer<{ ok: true; message: string }>(IPC.MCP_FlagDecisionRequest, { taskId, input }),
    proposeSchedule: (taskId: string, input: ScheduleProposalInput) =>
      callRenderer<ScheduleProposalResult>(IPC.MCP_ProposeScheduleRequest, { taskId, input }),
    consult: consultBridge(consults),
    publishGitHubList: (taskId: string, list: GitHubCustomList) =>
      callRenderer<{ ok: boolean }>(IPC.MCP_PublishGitHubListRequest, { taskId, list }),
    getProjects: () => callRenderer<RemoteProject[]>(IPC.Remote_GetProjectsRequest, {}),
    getAgentChoices: () => callRenderer<RemoteAgentChoice[]>(IPC.Remote_GetAgentsRequest, {}),
    createTaskFromMobile: (req: MobileTaskRequest) =>
      callRenderer<{ taskId: string }>(IPC.Remote_CreateTaskRequest, req),
    getTaskNotes: (taskId: string) =>
      callRenderer<{ notes: string }>(IPC.Remote_GetNotesRequest, { taskId }).then((r) => r.notes),
    setTaskNotes: (taskId: string, notes: string) =>
      callRenderer<{ ok: boolean }>(IPC.Remote_SetNotesRequest, { taskId, notes }).then(() => {}),
    closeTaskFromMobile: (taskId: string, force: boolean) =>
      callRenderer<RemoteCloseResult>(IPC.Remote_CloseTaskRequest, { taskId, force }),
    getTaskDiff: (taskId: string) =>
      callRenderer<RemoteTaskDiff>(IPC.Remote_GetDiffRequest, { taskId }),
    getTaskImage: async (taskId: string, filePath: string) => {
      const folder = await taskFolder(taskId);
      return readTaskImage(folder, filePath).catch((err: unknown) => {
        throw new Error(taskImageError(err));
      });
    },
    getTaskFile: async (taskId: string, filePath: string) => {
      const folder = await taskFolder(taskId);
      return readTaskFile(folder, filePath).catch((err: unknown) => {
        throw new Error(taskImageError(err, 'Could not read the file'));
      });
    },
    listTaskImages: async (taskId: string) => {
      const folder = await taskFolder(taskId);
      return listTaskImages(folder).catch((err: unknown) => {
        throw new Error(taskImageError(err, 'Could not read the task folder'));
      });
    },
    getMergeReadiness: (taskId: string) =>
      callRenderer<RemoteMergeReadiness>(IPC.Remote_GetMergeReadinessRequest, { taskId }),
    getFixCiPrompt: (taskId: string) =>
      callRenderer<{ prompt: string | null }>(IPC.Remote_GetFixCiPromptRequest, { taskId }).then(
        (r) => r.prompt,
      ),
    sendFixCiPrompt: (taskId: string, prompt: string) =>
      callRenderer<{ ok: boolean }>(IPC.Remote_SendFixCiPromptRequest, { taskId, prompt }).then(
        () => {},
      ),
    getCloudHandoff: (taskId: string) =>
      callRenderer<RemoteCloudHandoff>(IPC.Remote_GetCloudHandoffRequest, { taskId }),
    startCloudHandoff: (req: { taskId: string; prompt: string; push: boolean; commit: boolean }) =>
      // The commit and push run the repository's hooks, which can take minutes; a timeout
      // while they still run would invite a retry that starts a second session.
      callRenderer<{ ok: boolean }>(IPC.Remote_StartCloudHandoffRequest, req, 15 * 60_000).then(
        () => {},
      ),
    mergeTaskFromMobile: (req: {
      taskId: string;
      squash: boolean;
      cleanup: boolean;
      setAside: boolean;
    }) => callRenderer<RemoteMergeResult>(IPC.Remote_MergeTaskRequest, req),
    getTaskAttention: (taskId: string): RemoteAttentionState => taskAttention.get(taskId) ?? 'idle',
    getTaskContext: (taskId: string) => taskContext.get(taskId),
    getCollapsedTaskIds: (): string[] => {
      const result: string[] = [];
      for (const [taskId, ctx] of taskContext.entries()) {
        if (ctx.collapsed) result.push(taskId);
      }
      return result;
    },
    getSuspendedTaskIds: (): string[] => [...suspendedTasks],
    getProjectChatTaskIds: (): string[] => [...taskContext.keys()].filter(isKanbanAgentTaskId),
    sendToProjectChatFromMobile: (req: RemoteProjectChatMessage) =>
      callRenderer<RemoteProjectChatSendResult>(IPC.Remote_SendProjectChatRequest, { ...req }),
  };

  return () => {
    const thisDir = path.dirname(fileURLToPath(import.meta.url));
    return {
      staticDir: path.join(thisDir, '..', '..', 'dist-remote'),
      getTaskName: (taskId: string) => taskNames.get(taskId) ?? taskId,
      getAgentStatus: (agentId: string) => ({
        status: getAgentMeta(agentId) ? ('running' as const) : ('exited' as const),
        exitCode: null,
        lastLine: '',
      }),
      getCoordinator: () => mcp.coordinator(),
      callSessionTool: (caller, name, params) => delegation.callTool(caller, name, params),
      isOrchestrationEnabled: () => delegation.isOrchestrationEnabled(),
      chats: { list: listTaskChats, find: findAgentChat, onChange: onAgentChatsChanged },
      onTerminalInput: (agentId, data) => notify(IPC.Remote_TerminalInput, { agentId, data }),
      ...mobileTaskBridge,
    };
  };
}
