import { isKanbanAgentTaskId } from '../shared/project-page-agents.js';
import {
  askAnotherAgent,
  askLibrary,
  changeCardConfig,
  changeTaskSuggestions,
  flagDecision,
  listCards,
  offerVisualization,
  openCanvas,
  proposeMemory,
  proposeSchedule,
  publishCard,
  publishConfidence,
  publishFinishItems,
  publishGitHubList,
  publishPrDraft,
  publishTour,
  readCardConfig,
  readMemory,
  readMindMap,
  readReasoning,
  requestFinish,
  updateMindMap,
  updateReasoning,
} from './agent-handlers.js';
import type { AgentRequest } from './agent-request.js';
import type { ApiRequest } from './api-request.js';
import {
  type CoordinatorRoute,
  handleCloseTask,
  handleCreateTask,
  handleGetTaskDiff,
  handleGetTaskOutput,
  handleGetTaskStatus,
  handleLandSelf,
  handleListTasks,
  handleMergeTask,
  handleReviewAndMerge,
  handleSendPrompt,
  handleSignalDone,
  handleWaitForIdle,
  handleWaitSignal,
} from './coordinator-handlers.js';
import {
  createTask,
  listAgentChoices,
  listAgents,
  listProjects,
  readAgent,
  readPushStatus,
  sendToProjectChat,
  subscribePush,
  unsubscribePush,
  verifyPairing,
} from './phone-handlers.js';
import {
  closeTask,
  listTaskImages,
  mergeTask,
  readCloudHandoff,
  readFixCiPrompt,
  readMergeReadiness,
  readTaskDiff,
  readTaskFile,
  readTaskImage,
  readTaskNotes,
  sendFixCiPrompt,
  startCloudHandoff,
  writeTaskNotes,
} from './phone-task-handlers.js';
import type { Route } from './route-dispatch.js';
import { callSessionTool, hasSessionTools } from './session-handler.js';

/**
 * Every route under `/api/`: method, path, who may call it, handler. `request-handler.ts` has
 * already checked the request's origin and token, and asks the tables in this order.
 */

const COORDINATORS = ['coordinator', 'coordinator-agent'] as const;
const OWN_TASK = ['canvas', 'subtask', ...COORDINATORS] as const;
const PHONES = ['mobile', 'paired'] as const;

const ownerIsProjectChat = (ctx: AgentRequest) => isKanbanAgentTaskId(ctx.taskId);

/** Coordinator and sub-task tokens are shared across tasks, and a child lands
 *  through land_self or its parent: only a top-level task's own agent asks. */
function isTopLevelTask({ agent }: AgentRequest): boolean {
  const profile = agent?.record.session?.capabilities.profile;
  return profile === undefined || profile === 'ordinary';
}

/** What an agent does for its own task; `forOwnTask` has checked that the task is its own. */
export const AGENT_ROUTES: readonly Route<AgentRequest>[] = [
  { method: 'GET', path: '/api/mindmaps/:taskId', roles: OWN_TASK, handler: readMindMap },
  { method: 'POST', path: '/api/mindmaps/:taskId', roles: OWN_TASK, handler: updateMindMap },
  { method: 'GET', path: '/api/reasoning/:taskId', roles: OWN_TASK, handler: readReasoning },
  { method: 'POST', path: '/api/reasoning/:taskId', roles: OWN_TASK, handler: updateReasoning },
  { method: 'POST', path: '/api/canvas/:taskId', roles: OWN_TASK, handler: openCanvas },
  { method: 'POST', path: '/api/tours/:taskId', roles: OWN_TASK, handler: publishTour },
  { method: 'POST', path: '/api/confidence/:taskId', roles: OWN_TASK, handler: publishConfidence },
  { method: 'GET', path: '/api/cards/:taskId', roles: OWN_TASK, handler: listCards },
  { method: 'POST', path: '/api/cards/:taskId', roles: OWN_TASK, handler: publishCard },
  { method: 'GET', path: '/api/card-config/:taskId', roles: OWN_TASK, handler: readCardConfig },
  { method: 'POST', path: '/api/card-config/:taskId', roles: OWN_TASK, handler: changeCardConfig },
  { method: 'POST', path: '/api/pr-drafts/:taskId', roles: OWN_TASK, handler: publishPrDraft },
  {
    method: 'POST',
    path: '/api/finish-items/:taskId',
    roles: OWN_TASK,
    handler: publishFinishItems,
  },
  {
    method: 'POST',
    path: '/api/github-lists/:taskId',
    roles: OWN_TASK,
    handler: publishGitHubList,
  },
  {
    method: 'POST',
    path: '/api/task-suggestions/:taskId',
    roles: OWN_TASK,
    handler: changeTaskSuggestions,
  },
  {
    method: 'POST',
    path: '/api/visualizations/:taskId',
    roles: OWN_TASK,
    handler: offerVisualization,
  },
  {
    method: 'POST',
    path: '/api/finish-requests/:taskId',
    roles: ['canvas'],
    only: isTopLevelTask,
    denied: 'Only a top-level task’s own agent can request its finish.',
    handler: requestFinish,
  },
  // Shared tokens reach many tasks; only Project chat's own agent flags itself.
  {
    method: 'POST',
    path: '/api/decision-flags/:taskId',
    roles: ['canvas'],
    only: ownerIsProjectChat,
    denied: 'Only Project chat’s own agent can flag a decision.',
    handler: flagDecision,
  },
  {
    method: 'POST',
    path: '/api/schedule-proposals/:taskId',
    roles: ['canvas'],
    only: ownerIsProjectChat,
    denied: 'Only Project chat’s own agent can propose a schedule.',
    handler: proposeSchedule,
  },
  { method: 'GET', path: '/api/memory/:taskId', roles: OWN_TASK, handler: readMemory },
  { method: 'POST', path: '/api/memory/:taskId', roles: OWN_TASK, handler: proposeMemory },
  { method: 'POST', path: '/api/library/:taskId', roles: OWN_TASK, handler: askLibrary },
  // The notice goes to the asking agent's terminal or chat, so only a token tied to one agent asks.
  {
    method: 'POST',
    path: '/api/consults/:taskId',
    roles: ['canvas'],
    denied: 'Only a task’s own agent can consult another agent.',
    handler: askAnotherAgent,
  },
];

export const SESSION_ROUTES: readonly Route<ApiRequest>[] = [
  {
    method: 'POST',
    path: '/api/session/tools',
    roles: ['canvas'],
    only: hasSessionTools,
    denied: 'This session has no coordination capabilities.',
    handler: callSessionTool,
  },
];

const PUSH = { path: '/api/mobile/push', roles: ['paired'], denied: 'pairing required' } as const;

export const PUSH_ROUTES: readonly Route<ApiRequest>[] = [
  { ...PUSH, method: 'GET', handler: readPushStatus },
  { ...PUSH, method: 'PUT', handler: subscribePush },
  { ...PUSH, method: 'DELETE', handler: unsubscribePush },
];

/**
 * What a phone may do. The connection link's `mobile` token reads what its terminals show
 * anyway; everything that changes something, or could name any file, needs the `paired` token.
 */
export const PHONE_ROUTES: readonly Route<ApiRequest>[] = [
  { method: 'GET', path: '/api/mobile/projects', roles: ['paired'], handler: listProjects },
  { method: 'GET', path: '/api/mobile/agents', roles: ['paired'], handler: listAgentChoices },
  { method: 'POST', path: '/api/mobile/tasks', roles: ['paired'], handler: createTask },
  {
    method: 'POST',
    path: '/api/mobile/project-chat',
    roles: ['paired'],
    denied: 'pairing required',
    handler: sendToProjectChat,
  },
  { method: 'GET', path: '/api/mobile/tasks/:taskId/diff', roles: PHONES, handler: readTaskDiff },
  {
    method: 'GET',
    path: '/api/mobile/tasks/:taskId/images',
    roles: PHONES,
    handler: listTaskImages,
  },
  { method: 'GET', path: '/api/mobile/tasks/:taskId/image', roles: PHONES, handler: readTaskImage },
  {
    method: 'GET',
    path: '/api/mobile/tasks/:taskId/file',
    roles: ['paired'],
    handler: readTaskFile,
  },
  {
    method: 'POST',
    path: '/api/mobile/tasks/:taskId/close',
    roles: ['paired'],
    handler: closeTask,
  },
  { method: 'GET', path: '/api/mobile/notes/:taskId', roles: PHONES, handler: readTaskNotes },
  {
    method: 'PUT',
    path: '/api/mobile/notes/:taskId',
    roles: ['paired'],
    denied: 'pairing required',
    handler: writeTaskNotes,
  },
  {
    method: 'GET',
    path: '/api/mobile/tasks/:taskId/readiness',
    roles: PHONES,
    handler: readMergeReadiness,
  },
  {
    method: 'POST',
    path: '/api/mobile/tasks/:taskId/merge',
    roles: ['paired'],
    handler: mergeTask,
  },
  {
    method: 'GET',
    path: '/api/mobile/tasks/:taskId/fix-ci',
    roles: ['paired'],
    handler: readFixCiPrompt,
  },
  {
    method: 'POST',
    path: '/api/mobile/tasks/:taskId/fix-ci',
    roles: ['paired'],
    handler: sendFixCiPrompt,
  },
  {
    method: 'GET',
    path: '/api/mobile/tasks/:taskId/cloud',
    roles: ['paired'],
    handler: readCloudHandoff,
  },
  {
    method: 'POST',
    path: '/api/mobile/tasks/:taskId/cloud',
    roles: ['paired'],
    handler: startCloudHandoff,
  },
];

/**
 * Pairing and the agents' terminals. Any other method on these paths is an unknown route.
 * Mobile and paired tokens are NOT read-only overall — the WebSocket lets them
 * type into agent PTYs; that is the intended "interact with your terminals"
 * feature. Coordinator agents reach their own tasks and canvases, never other
 * agents' terminals.
 */
export const SHARED_ROUTES: readonly Route<ApiRequest>[] = [
  { method: 'POST', path: '/api/pair/verify', roles: PHONES, handler: verifyPairing },
  { method: 'GET', path: '/api/agents', roles: ['coordinator', ...PHONES], handler: listAgents },
  {
    method: 'GET',
    path: '/api/agents/:agentId',
    roles: ['coordinator', ...PHONES],
    handler: readAgent,
  },
];

/** The coordinators' own API; phones never reach it, as anyone on the local network may hold
 *  their tokens. `answerCoordinator` applies the checks these routes share. */
export const COORDINATOR_ROUTES: readonly CoordinatorRoute[] = [
  { method: 'POST', path: '/api/wait-signal', roles: COORDINATORS, handler: handleWaitSignal },
  { method: 'POST', path: '/api/tasks', roles: COORDINATORS, handler: handleCreateTask },
  { method: 'GET', path: '/api/tasks', roles: COORDINATORS, handler: handleListTasks },
  { method: 'GET', path: '/api/tasks/:taskId', roles: COORDINATORS, handler: handleGetTaskStatus },
  { method: 'DELETE', path: '/api/tasks/:taskId', roles: COORDINATORS, handler: handleCloseTask },
  {
    method: 'POST',
    path: '/api/tasks/:taskId/prompt',
    roles: COORDINATORS,
    handler: handleSendPrompt,
  },
  {
    method: 'POST',
    path: '/api/tasks/:taskId/wait',
    roles: COORDINATORS,
    handler: handleWaitForIdle,
  },
  {
    method: 'POST',
    path: '/api/tasks/:taskId/review-merge',
    roles: COORDINATORS,
    handler: handleReviewAndMerge,
  },
  {
    method: 'GET',
    path: '/api/tasks/:taskId/diff',
    roles: COORDINATORS,
    handler: handleGetTaskDiff,
  },
  {
    method: 'GET',
    path: '/api/tasks/:taskId/output',
    roles: COORDINATORS,
    handler: handleGetTaskOutput,
  },
  {
    method: 'POST',
    path: '/api/tasks/:taskId/done',
    roles: ['subtask', ...COORDINATORS],
    evenWhenDisabled: true,
    handler: handleSignalDone,
  },
  {
    method: 'POST',
    path: '/api/tasks/:taskId/land',
    roles: ['subtask', ...COORDINATORS],
    handler: handleLandSelf,
  },
  {
    method: 'POST',
    path: '/api/tasks/:taskId/merge',
    roles: COORDINATORS,
    handler: handleMergeTask,
  },
];
