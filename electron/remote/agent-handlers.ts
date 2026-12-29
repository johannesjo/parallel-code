import { parseMindMapUpdate } from '../shared/mindmap.js';
import { parseReasoningUpdate } from '../shared/reasoning-feed.js';
import { parseCanvasRequest } from '../shared/canvas-view.js';
import { parseAgentTourPayload } from '../shared/agent-tour.js';
import { CONFIDENCE_LIMITS, parseConfidencePayload } from '../shared/task-confidence.js';
import { isGitHubAgentTaskId, parseGitHubList } from '../shared/github-list.js';
import { DECISION_FLAG_LIMITS, parseDecisionFlag } from '../shared/project-chat-decision.js';
import { parseScheduleProposal, SCHEDULE_PROPOSAL_LIMITS } from '../shared/schedule-proposal.js';
import { DOCUMENT_AGENT_TASK_PREFIX } from '../shared/project-page-agents.js';
import { CARD_PUBLISH_MAX_BYTES, parseCardPublishRequest } from '../shared/card-publish.js';
import { CARD_CONFIG_MAX_BYTES, parseCardConfigChange } from '../shared/card-config.js';
import { parsePrDraft, PR_DRAFT_LIMITS } from '../shared/pr-draft.js';
import { FINISH_ITEMS_LIMITS, parseFinishItems } from '../shared/finish-items.js';
import { parseTaskSuggestionRequest, TASK_SUGGESTION_LIMITS } from '../shared/task-suggestion.js';
import { parseVisualizationOffer, VISUALIZATION_LIMITS } from '../shared/visualization.js';
import { FINISH_REQUEST_LIMITS, parseFinishRequest } from '../shared/finish-request.js';
import { MEMORY_LIMITS, parseMemoryProposal } from '../shared/memory.js';
import { LIBRARY_AGENT_LIMITS, parseLibraryAgentRequest } from '../shared/library.js';
import type { AgentRequest } from './agent-request.js';
import { abortOnClientClose, readJsonBody } from './http-helpers.js';

type AgentHandler = (ctx: AgentRequest) => void;

/** A published tour inlines its own context; the shared parser caps it again. */
const TOUR_MAX_BODY_BYTES = 256 * 1024;
/** 100 items with full-length titles and reasons, plus JSON overhead. */
const GITHUB_LIST_MAX_BODY_BYTES = 1024 * 1024;
// A consult question is capped at 64,000 characters; multibyte text and JSON escaping need room.
const CONSULT_MAX_BODY_BYTES = 512 * 1024;
// The renderer reports failures as plain messages; 409 tells the agent to read again, 400 to fix its input.
const CANVAS_CONFLICT =
  /read (it )?again|has changed|changed during|no longer available|still being written|revision changed|publish sequence 0/i;
const CANVAS_UNAVAILABLE = /not available|did not respond|unavailable/i;

function httpError(status: number, message: string): Error & { status: number } {
  return Object.assign(new Error(message), { status });
}

function canvasErrorStatus(err: unknown): number {
  const status = (err as { status?: unknown }).status;
  if (typeof status === 'number') return status;
  const message = String(err);
  if (message.includes('Body too large')) return 413;
  if (CANVAS_CONFLICT.test(message)) return 409;
  return CANVAS_UNAVAILABLE.test(message) ? 503 : 400;
}

/** Answer with what the desktop makes of the request, holding one of the task's few slots. */
function answered(run: (ctx: AgentRequest) => Promise<unknown>): AgentHandler {
  return (ctx) => {
    // Coordinator sub-tasks share one token; cap per task so they do not starve each other.
    const caller = ctx.role === 'coordinator-agent' ? 'coordinator' : ctx.role;
    const release = ctx.canvasAgents.acquireSlot(`${caller}:${ctx.taskId}`);
    if (!release)
      return ctx.reply(429, {
        error: 'Too many concurrent canvas requests. Wait for earlier ones to finish.',
      });
    void run(ctx)
      .then((result) => ctx.reply(200, result))
      .catch((err) => ctx.reply(canvasErrorStatus(err), { error: String(err) }))
      .finally(release);
  };
}

export const openCanvas = answered(async ({ opts, req, taskId }) => {
  if (!opts.openCanvas) throw httpError(503, 'Canvas unavailable');
  const request = parseCanvasRequest(await readJsonBody(req));
  await opts.openCanvas(taskId, request);
  return { ok: true, ...request };
});

export const publishTour = answered(async ({ opts, req, taskId }) => {
  if (!opts.publishTour) throw httpError(503, 'Tours unavailable');
  const payload = parseAgentTourPayload(await readJsonBody(req, TOUR_MAX_BODY_BYTES));
  await opts.publishTour(taskId, payload);
  return { ok: true, subject: payload.subject };
});

export const publishConfidence = answered(async ({ opts, req, taskId }) => {
  if (!opts.publishConfidence) throw httpError(503, 'Confidence ratings unavailable');
  const payload = parseConfidencePayload(await readJsonBody(req, CONFIDENCE_LIMITS.payloadBytes));
  await opts.publishConfidence(taskId, payload);
  return { ok: true, scores: payload.scores.length };
});

export const listCards = answered(async ({ opts, taskId }) => {
  if (!opts.listCards) throw httpError(503, 'Cards unavailable');
  return opts.listCards(taskId);
});

export const publishCard = answered(async ({ opts, req, taskId }) => {
  if (!opts.publishCard) throw httpError(503, 'Cards unavailable');
  const request = parseCardPublishRequest(await readJsonBody(req, CARD_PUBLISH_MAX_BYTES));
  await opts.publishCard(taskId, request);
  return { ok: true, card: request.card };
});

export const readCardConfig = answered(async ({ opts, taskId }) => {
  if (!opts.readCardConfig) throw httpError(503, 'Cards unavailable');
  return opts.readCardConfig(taskId);
});

export const changeCardConfig = answered(async ({ opts, req, taskId }) => {
  if (!opts.changeCardConfig) throw httpError(503, 'Cards unavailable');
  const change = parseCardConfigChange(await readJsonBody(req, CARD_CONFIG_MAX_BYTES));
  return opts.changeCardConfig(taskId, change);
});

export const publishPrDraft = answered(async ({ opts, req, taskId }) => {
  if (!opts.publishPrDraft) throw httpError(503, 'Pull request drafts unavailable');
  const draft = parsePrDraft(await readJsonBody(req, PR_DRAFT_LIMITS.payloadBytes));
  await opts.publishPrDraft(taskId, draft);
  return { ok: true, title: draft.title };
});

export const publishFinishItems = answered(async ({ opts, req, taskId }) => {
  if (!opts.publishFinishItems) throw httpError(503, 'Finish items unavailable');
  const items = parseFinishItems(await readJsonBody(req, FINISH_ITEMS_LIMITS.payloadBytes));
  await opts.publishFinishItems(taskId, items);
  return { ok: true, items: items.length };
});

export const changeTaskSuggestions = answered(async ({ opts, req, taskId }) => {
  if (!opts.changeTaskSuggestions) throw httpError(503, 'Task suggestions unavailable');
  const request = parseTaskSuggestionRequest(
    await readJsonBody(req, TASK_SUGGESTION_LIMITS.payloadBytes),
  );
  return opts.changeTaskSuggestions(taskId, request);
});

export const offerVisualization = answered(async ({ opts, req, taskId }) => {
  if (!opts.offerVisualization) throw httpError(503, 'Visualizations unavailable');
  const offer = parseVisualizationOffer(await readJsonBody(req, VISUALIZATION_LIMITS.payloadBytes));
  return opts.offerVisualization(taskId, offer);
});

export const requestFinish = answered(async ({ opts, req, taskId }) => {
  if (!opts.requestFinish) throw httpError(503, 'Finish requests unavailable');
  const input = parseFinishRequest(await readJsonBody(req, FINISH_REQUEST_LIMITS.payloadBytes));
  return opts.requestFinish(taskId, input);
});

export const flagDecision = answered(async ({ opts, req, taskId }) => {
  if (!opts.flagDecision) throw httpError(503, 'Decision flags unavailable');
  const input = parseDecisionFlag(await readJsonBody(req, DECISION_FLAG_LIMITS.payloadBytes));
  return opts.flagDecision(taskId, input);
});

export const proposeSchedule = answered(async ({ opts, req, taskId }) => {
  if (!opts.proposeSchedule) throw httpError(503, 'Schedule proposals unavailable');
  const input = parseScheduleProposal(
    await readJsonBody(req, SCHEDULE_PROPOSAL_LIMITS.payloadBytes),
  );
  return opts.proposeSchedule(taskId, input);
});

/** The GitHub page's agent and a document workspace's agent change no code in
 *  the project, so they have nothing to record about it or look up in its past. */
function requireCodeTask(taskId: string, refusal: string): void {
  if (isGitHubAgentTaskId(taskId) || taskId.startsWith(DOCUMENT_AGENT_TASK_PREFIX))
    throw httpError(403, refusal);
}

export const askLibrary = answered(async ({ opts, req, taskId }) => {
  requireCodeTask(taskId, 'The project Library is for tasks that work on the code.');
  const request = parseLibraryAgentRequest(
    await readJsonBody(req, LIBRARY_AGENT_LIMITS.payloadBytes),
  );
  const { searchLibrary, readLibrary } = opts;
  if (!searchLibrary || !readLibrary) throw httpError(503, 'Project Library unavailable');
  return request.action === 'search'
    ? searchLibrary(taskId, request)
    : readLibrary(taskId, request.id);
});

const MEMORY_REFUSAL = 'Project memory is for tasks that work on the code.';

export const readMemory = answered(async ({ opts, taskId }) => {
  requireCodeTask(taskId, MEMORY_REFUSAL);
  if (!opts.readMemory) throw httpError(503, 'Project memory unavailable');
  return opts.readMemory(taskId);
});

export const proposeMemory = answered(async ({ opts, req, taskId }) => {
  requireCodeTask(taskId, MEMORY_REFUSAL);
  if (!opts.proposeMemory) throw httpError(503, 'Project memory unavailable');
  const input = parseMemoryProposal(await readJsonBody(req, MEMORY_LIMITS.payloadBytes));
  return opts.proposeMemory(taskId, input);
});

export const publishGitHubList = answered(async ({ opts, req, taskId }) => {
  if (!opts.publishGitHubList) throw httpError(503, 'GitHub lists unavailable');
  const { list } = parseGitHubList(await readJsonBody(req, GITHUB_LIST_MAX_BODY_BYTES));
  await opts.publishGitHubList(taskId, list);
  return { ok: true, name: list.name };
});

export const readReasoning = answered(async ({ opts, taskId }) => {
  if (!opts.readReasoning) throw httpError(503, 'Canvas unavailable');
  return opts.readReasoning(taskId);
});

export const updateReasoning = answered(async ({ opts, req, taskId }) => {
  if (!opts.updateReasoning) throw httpError(503, 'Reasoning unavailable');
  const body = await readJsonBody(req, 1024 * 1024);
  return opts.updateReasoning(taskId, parseReasoningUpdate(body));
});

export const readMindMap = answered(async ({ opts, taskId }) => {
  if (!opts.readMindMap) throw httpError(503, 'Canvas unavailable');
  return opts.readMindMap(taskId);
});

export const updateMindMap = answered(async ({ opts, req, taskId }) => {
  if (!opts.updateMindMap) throw httpError(503, 'Mind maps unavailable');
  const body = await readJsonBody(req, 8 * 1024 * 1024);
  return opts.updateMindMap(taskId, parseMindMapUpdate(body));
});

/** Ask another agent. The notice goes to the asking agent's terminal or chat. */
export function askAnotherAgent({
  opts,
  req,
  res,
  reply,
  taskId,
  agent,
  canvasAgents,
}: AgentRequest): void {
  const { consult } = opts;
  if (!consult || !agent) return reply(503, { error: 'Consults unavailable' });
  const { agentId, record } = agent;
  const caller = {
    taskId,
    agentId,
    signal: abortOnClientClose(res),
    assertCurrent() {
      if (canvasAgents.get(agentId) !== record || !canvasAgents.isActive([agentId, record]))
        throw httpError(403, 'Agent session expired.');
    },
  };
  void readJsonBody(req, CONSULT_MAX_BODY_BYTES)
    .then(async (body) => {
      caller.assertCurrent();
      if (body.action !== 'result' || !body.waitMs) return consult(caller, body);
      const release = canvasAgents.acquireSlot(`consult:${agentId}`);
      if (!release) throw httpError(429, 'Too many concurrent consult waits.');
      try {
        return await consult(caller, body);
      } finally {
        release();
      }
    })
    .then((result) => reply(200, result))
    .catch((err) =>
      reply(canvasErrorStatus(err), { error: err instanceof Error ? err.message : String(err) }),
    );
}
