// electron/remote/server.ts

import { createServer, type IncomingMessage, type ServerResponse } from 'http';
import { existsSync, readFile, readFileSync, rmSync, statSync } from 'fs';
import { join, resolve, relative, extname, isAbsolute, dirname } from 'path';
import { WebSocketServer, WebSocket } from 'ws';
import {
  randomBytes,
  randomInt,
  randomUUID,
  timingSafeEqual,
  createHash,
  createHmac,
} from 'crypto';
import { networkInterfaces, type NetworkInterfaceInfo } from 'os';
import { atomicWriteFileSync } from '../mcp/atomic.js';
import { warn } from '../log.js';
import { createMobilePush, parsePushSubscription } from './push.js';
import {
  deviceNameFromUserAgent,
  parsePairedDevicesFile,
  type PairedDeviceInfo,
  type StoredPairedDevice,
} from './paired-devices.js';
import {
  writeToAgent,
  resizeAgent,
  setAgentRemoteSize,
  scrollAgent,
  killAgent,
  subscribeToAgent,
  subscribeToAgentRendered,
  unsubscribeFromAgent,
  getAgentScrollback,
  getActiveAgentIds,
  getAgentMeta,
  getAgentCols,
  getAgentRows,
  onPtyEvent,
} from '../ipc/pty.js';
import { getAgentActivityEvidence } from '../agent-hooks/observations.js';
import {
  MAX_PROJECT_CHAT_MESSAGE_CHARS,
  parseClientMessage,
  type AddressesMessage,
  type ServerMessage,
  type RemoteAgent,
  type RemoteAgentChoice,
  type RemoteAttentionState,
  type RemoteTaskContext,
  type RemoteCloseResult,
  type RemoteCloudHandoff,
  type RemoteMergeReadiness,
  type RemoteMergeResult,
  type RemoteProjectChatMessage,
  type RemoteProjectChatSendResult,
  type RemoteTaskDiff,
  type RemoteTaskFile,
  type RemoteTaskImage,
} from './protocol.js';
import {
  createChatSubscriptions,
  runRemoteChatAction,
  type RemoteChatSource,
} from './chat-bridge.js';
import { parseMindMapUpdate, type MindMapDocument, type MindMapUpdate } from '../shared/mindmap.js';
import { parseReasoningUpdate } from '../shared/reasoning-feed.js';
import { parseCanvasRequest, type CanvasRequest } from '../shared/canvas-view.js';
import { parseAgentTourPayload, type AgentTourPayload } from '../shared/agent-tour.js';
import {
  CONFIDENCE_LIMITS,
  parseConfidencePayload,
  type ConfidencePayload,
} from '../shared/task-confidence.js';
import {
  isGitHubAgentTaskId,
  parseGitHubList,
  type GitHubCustomList,
} from '../shared/github-list.js';
import {
  DECISION_FLAG_LIMITS,
  parseDecisionFlag,
  type DecisionFlagInput,
} from '../shared/project-chat-decision.js';
import {
  parseScheduleProposal,
  SCHEDULE_PROPOSAL_LIMITS,
  type ScheduleProposalInput,
  type ScheduleProposalResult,
} from '../shared/schedule-proposal.js';
import {
  DOCUMENT_AGENT_TASK_PREFIX,
  isKanbanAgentTaskId,
  kanbanAgentTaskId,
} from '../shared/project-page-agents.js';
import {
  CARD_PUBLISH_MAX_BYTES,
  parseCardPublishRequest,
  type CardPublishRequest,
} from '../shared/card-publish.js';
import {
  CARD_CONFIG_MAX_BYTES,
  parseCardConfigChange,
  type CardConfigChange,
} from '../shared/card-config.js';
import { PR_DRAFT_LIMITS, parsePrDraft, type PrDraft } from '../shared/pr-draft.js';
import { FINISH_ITEMS_LIMITS, parseFinishItems } from '../shared/finish-items.js';
import {
  parseTaskSuggestionRequest,
  TASK_SUGGESTION_LIMITS,
  type TaskSuggestionRequest,
  type TaskSuggestionResult,
} from '../shared/task-suggestion.js';
import {
  parseVisualizationOffer,
  VISUALIZATION_LIMITS,
  type VisualizationOffer,
  type VisualizationOfferResult,
} from '../shared/visualization.js';
import {
  FINISH_REQUEST_LIMITS,
  parseFinishRequest,
  type FinishRequestInput,
  type FinishRequestResult,
} from '../shared/finish-request.js';
import { MEMORY_LIMITS, parseMemoryProposal, type MemoryProposalInput } from '../shared/memory.js';
import { LIBRARY_AGENT_LIMITS, parseLibraryAgentRequest } from '../shared/library.js';
import type {
  SessionCaller,
  SessionCapabilities,
  SessionRequest,
} from '../shared/delegation-types.js';
import type { ReasoningDocument } from '../shared/reasoning.js';
import type { ReasoningUpdate } from '../shared/reasoning-state.js';
import type { Coordinator } from '../mcp/coordinator.js';
import { validateBranchName } from '../mcp/validation.js';
import type { ApiTaskDetail } from '../mcp/types.js';
import { parseLandSelfInput } from '../mcp/land-self-input.js';
import { parseSignalDoneInput } from '../shared/completion-report.js';
import { CODEX_MODEL_PATTERN } from '../shared/ask-code-models.js';

// --- MCP log ring buffer ---
export interface MCPLogEntry {
  ts: number;
  level: 'info' | 'error';
  msg: string;
}

const MAX_LOG_ENTRIES = 200;
const REST_COORDINATOR_SENTINEL = 'api';
const MAX_REST_PROMPT_BYTES = 16 * 1024;
const MAX_NOTES_BYTES = 100 * 1024;
/** Give the TUI a read of its own for a prefix keystroke before the paste lands. */
const PREFIX_KEY_DELAY_MS = 50;
// Device pairing: a mobile client proves it can see the desktop by entering a
// short-lived PIN, which elevates it to a "paired" token allowed to create tasks.
const PAIRING_PIN_TTL_MS = 5 * 60_000;
const PAIRING_MAX_ATTEMPTS = 5;
const mcpLogs: MCPLogEntry[] = [];

function mcpLog(level: 'info' | 'error', msg: string): void {
  const entry: MCPLogEntry = { ts: Date.now(), level, msg };
  mcpLogs.push(entry);
  if (mcpLogs.length > MAX_LOG_ENTRIES) mcpLogs.splice(0, mcpLogs.length - MAX_LOG_ENTRIES);
  console.warn(`[MCP ${level}] ${msg}`);
}

function sanitizePromptText(prompt: string): string {
  return (
    prompt
      // eslint-disable-next-line no-control-regex -- REST prompts are written to a PTY.
      .replace(/[\x00-\x1f\x7f]/g, ' ')
      .trim()
  );
}

function validateRestPrompt(
  value: unknown,
  required: boolean,
): string | undefined | { error: string } {
  if (value === undefined) {
    return required ? { error: 'prompt must be a non-empty string' } : undefined;
  }
  if (typeof value !== 'string')
    return { error: required ? 'prompt must be a non-empty string' : 'prompt must be a string' };
  const sanitized = sanitizePromptText(value);
  if (!sanitized) return required ? { error: 'prompt must be a non-empty string' } : undefined;
  if (Buffer.byteLength(sanitized, 'utf8') > MAX_REST_PROMPT_BYTES) {
    return { error: `prompt must be ${MAX_REST_PROMPT_BYTES} bytes or fewer` };
  }
  return sanitized;
}

export function getMCPLogs(): MCPLogEntry[] {
  return mcpLogs.slice();
}

interface OriginHeaders {
  origin?: string;
  host?: string;
}

/**
 * Browser clients send an `Origin` header on WebSocket upgrades and on
 * cross-site fetches; non-browser clients (the MCP coordinator client, curl)
 * send none. A page this server itself served has an Origin whose host equals
 * the request's `Host`; any other Origin is some other site — a tab open on
 * the LAN, a page that guessed the desktop's address — using the user's
 * browser to reach the server. WebSockets are exempt from the same-origin
 * policy, so without this a foreign page could at least open a socket and
 * probe. (Auth still needs the token, which lives in the SPA's own
 * localStorage and is unreadable cross-origin; that, not this check, is what
 * defeats DNS rebinding.) No Origin is allowed: the token still gates every
 * API route and socket.
 */
export function isBrowserOriginAllowed(headers: OriginHeaders): boolean {
  const origin = headers.origin;
  if (origin === undefined) return true;
  const host = headers.host;
  if (!host) return false;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false; // "null" (sandboxed/opaque origin) or garbage
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  return parsed.host.toLowerCase() === host.toLowerCase();
}

/**
 * Content-Security-Policy for the mobile SPA. The SPA is a Solid bundle with
 * inline `style` attributes, an xterm canvas, and one WebSocket back to this
 * server; nothing loads from anywhere else. Scripts are restricted to the
 * bundle so an injected string can never become code in the page that holds
 * the terminal token. The socket target is derived from the request's Host so
 * `connect-src` stays tight whichever IP the phone reached us on.
 */
export function buildRemoteCsp(host: string | undefined): string {
  // Host lands inside a header value: only accept hostname/IP/port characters
  // so a crafted Host cannot append directives.
  const safeHost = host && /^[A-Za-z0-9.\-:[\]]{1,255}$/.test(host) ? host : null;
  const socketSources = safeHost ? ` ws://${safeHost} wss://${safeHost}` : '';
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self'${socketSources}`,
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
  ].join('; ');
}

/**
 * Map a server `listen` error to a friendlier one for the UI, turning the
 * cryptic "listen EADDRINUSE 0.0.0.0:7777" into actionable text. Preserves
 * `.code` so the MCP free-port scan can still detect EADDRINUSE and retry.
 */
export function toFriendlyListenError(
  err: NodeJS.ErrnoException,
  port: number,
): NodeJS.ErrnoException {
  if (err.code === 'EADDRINUSE') {
    const friendly = new Error(
      `Port ${port} is already in use — another Parallel Code instance may be running. ` +
        `Close it or free the port, then try again.`,
    ) as NodeJS.ErrnoException;
    friendly.code = 'EADDRINUSE';
    return friendly;
  }
  return err;
}

/** Strip the token query param before logging or displaying a server URL. */
export function redactServerUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    u.searchParams.delete('token');
    return u.toString();
  } catch {
    return rawUrl;
  }
}

const MIME: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

interface RemoteServer {
  /** Stop transport; explicit desktop disconnect also revokes remembered phones. */
  stop: (forgetDevices?: boolean) => Promise<void>;
  registerCanvasAgent: (
    taskId: string,
    agentId: string,
    isActive?: () => boolean,
    session?: { sessionInstanceId: string; capabilities: SessionCapabilities },
  ) => string;
  unregisterCanvasAgent: (agentId: string) => void;
  getSessionAgents: () => SessionCaller[];
  hasCanvasAgents: () => boolean;
  /** Move the listener to another interface; rejects and keeps the old one when the new
   *  bind fails, or rejects with a dead handle (`listening` false) when neither binds. */
  rebind: (host: string) => Promise<void>;
  /** False once the handle has nothing listening and must be dropped by its owner. */
  readonly listening: boolean;
  /** Enable remembered phones only when the desktop explicitly enables remote access. */
  enableRememberedDevices: (filePath: string) => void;
  /**
   * Revoke every phone credential, paired tokens and the QR code's view-only token,
   * while the server keeps running for canvas agents.
   */
  forgetRememberedDevices: () => void;
  /** Paired phones, oldest first, without credentials or anything derived from them. */
  listPairedDevices: () => PairedDeviceInfo[];
  /** Revoke one paired phone; false when no phone has this ID. */
  revokePairedDevice: (id: string) => boolean;
  /** The token a coordinator's agent authenticates with; it is valid only with that task ID. */
  coordinatorTokenFor: (coordinatorTaskId: string) => string;
  /** App-wide coordinator credential; main process only, never written into an agent config. */
  token: string;
  subtaskToken: string;
  mobileToken: string;
  port: number;
  /** Mobile-scoped URL (embedded mobileToken). Safe to send to the renderer. */
  url: string;
  tailscaleUrl: string | null;
  wifiUrl: string | null;
  connectedClients: () => number;
  /** The agents whose terminal or chat a connected phone has open. */
  shownAgentIds: () => string[];
  bindHost: string;
  /** Mint a fresh pairing PIN (shown on the desktop) for a phone to enter. */
  generatePairingPin: () => { pin: string; expiresAt: number };
}

/** A project the mobile "New task" screen can target. */
export interface RemoteProject {
  id: string;
  name: string;
  color?: string;
  icon?: string;
  /** The project the desktop last created a task in. */
  lastUsed?: boolean;
  agentName?: string;
  /** Reasoning levels the project's agent takes; empty when it takes none. */
  efforts?: readonly string[];
  /** The level the agent's own arguments set, which "Default" keeps. */
  configuredEffort?: string;
}

/** The task a paired phone asked for; agent, model and reasoning fall back to the desktop default. */
export type MobileTaskRequest = {
  projectId: string;
  name: string;
  prompt: string;
  agentId?: string;
  model?: string;
  effort?: string;
};

/**
 * Host-only bridges for containers and VMs, which a phone can never reach. Case
 * matters: Windows' "vEthernet" adapters can carry the real LAN.
 */
const VIRTUAL_INTERFACE =
  /^(docker\d|br-|veth|virbr|vmnet|vboxnet|podman|cni|flannel|cali|lxcbr|lxdbr)/;
/** 172.16.0.0/12: Docker's default pool, but also many office networks. */
const PRIVATE_172 = /^172\.(1[6-9]|2\d|3[01])\./;

/**
 * Pick the phone-reachable IPs (WiFi and Tailscale). `lan` lists every local
 * address: a desktop on Wi-Fi and Ethernet has one per interface, and the phone
 * needs the others when the one it saved goes away.
 */
export function pickNetworkIps(nets: NodeJS.Dict<NetworkInterfaceInfo[]>): {
  wifi: string | null;
  tailscale: string | null;
  lan: string[];
} {
  let tailscale: string | null = null;
  const lan: string[] = [];
  // Container networks can also sit on interfaces named otherwise (WSL's vEthernet,
  // for one), so a 172.16/12 address comes last rather than first.
  const lastResort: string[] = [];

  for (const [name, addrs] of Object.entries(nets)) {
    if (VIRTUAL_INTERFACE.test(name)) continue;
    for (const addr of addrs ?? []) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      if (addr.address.startsWith('100.')) tailscale ??= addr.address;
      else if (PRIVATE_172.test(addr.address)) lastResort.push(addr.address);
      else lan.push(addr.address);
    }
  }
  lan.push(...lastResort);

  return { wifi: lan[0] ?? null, tailscale, lan };
}

function getNetworkIps(): { wifi: string | null; tailscale: string | null; lan: string[] } {
  return pickNetworkIps(networkInterfaces());
}

/** Build the agent list, deduplicated by taskId (keeps main agent per task). */
export function buildAgentList(
  getTaskName: (taskId: string) => string,
  getAgentStatus: (agentId: string) => {
    status: 'running' | 'exited';
    exitCode: number | null;
    lastLine: string;
  },
  getTaskAttention: (taskId: string) => RemoteAttentionState,
  getTaskContext?: (taskId: string) => RemoteTaskContext | undefined,
  getCollapsedTaskIds?: () => string[],
): RemoteAgent[] {
  const byTask = new Map<string, RemoteAgent>();
  for (const agentId of getActiveAgentIds()) {
    const meta = getAgentMeta(agentId);
    if (!meta) continue;
    // Skip shell/sub-terminals — mobile should only show the main agent
    if (meta.isShell) continue;
    const info = getAgentStatus(agentId);
    const agent: RemoteAgent = {
      agentId,
      taskId: meta.taskId,
      taskName: getTaskName(meta.taskId),
      status: info.status,
      exitCode: info.exitCode,
      lastLine: info.lastLine,
      attention: getTaskAttention(meta.taskId),
      ...getTaskContext?.(meta.taskId),
    };
    // Prefer running agents over exited ones for the same task
    const existing = byTask.get(meta.taskId);
    if (!existing || (agent.status === 'running' && existing.status !== 'running')) {
      byTask.set(meta.taskId, agent);
    }
  }

  if (getCollapsedTaskIds) {
    for (const taskId of getCollapsedTaskIds()) {
      const existing = byTask.get(taskId);
      if (existing) {
        existing.collapsed = true;
      } else {
        const ctx = getTaskContext?.(taskId);
        byTask.set(taskId, {
          agentId: `collapsed:${taskId}`,
          taskId,
          taskName: ctx?.taskName || getTaskName(taskId),
          status: 'exited',
          exitCode: null,
          lastLine: ctx?.lastLine ?? '',
          attention: getTaskAttention(taskId),
          collapsed: true,
          ...ctx,
        });
      }
    }
  }

  return Array.from(byTask.values());
}

/**
 * Add the desktop's running chats. A chat stands in for its task's terminal
 * entry: the terminal only takes the conversation back by ending the chat.
 */
function withChatAgents(
  terminals: RemoteAgent[],
  chats: ReturnType<RemoteChatSource['list']>,
  describe: (taskId: string) => Omit<RemoteAgent, 'agentId' | 'taskId' | 'status' | 'exitCode'>,
): RemoteAgent[] {
  const chatTasks = new Set(chats.map((chat) => chat.taskId));
  return [
    ...terminals.filter((agent) => !chatTasks.has(agent.taskId)),
    ...chats.map(({ agentId, taskId, status }) => ({
      ...describe(taskId),
      agentId,
      taskId,
      status,
      exitCode: null,
      kind: 'chat' as const,
    })),
  ];
}

/**
 * Add the tasks whose agent waits to be resumed. Such a task has no process, so
 * neither the terminals nor the chats list it, and it would vanish from the phone.
 */
export function withSuspendedTasks(
  agents: RemoteAgent[],
  suspendedTaskIds: string[],
  describe: (taskId: string) => Omit<RemoteAgent, 'agentId' | 'taskId' | 'status' | 'exitCode'>,
): RemoteAgent[] {
  // The desktop reports suspension a moment after the process list changes, so
  // a task listed with a process has been resumed already.
  const listed = new Set(agents.map((agent) => agent.taskId));
  return [
    ...agents,
    ...suspendedTaskIds
      .filter((taskId) => !listed.has(taskId))
      .map((taskId) => ({
        ...describe(taskId),
        agentId: `suspended:${taskId}`,
        taskId,
        status: 'exited' as const,
        exitCode: null,
        suspended: true,
      })),
  ];
}

/** The project page agents that run beside the tasks and are not tasks themselves. */
function isPageAgentTaskId(taskId: string): boolean {
  return (
    isGitHubAgentTaskId(taskId) ||
    isKanbanAgentTaskId(taskId) ||
    taskId.startsWith(DOCUMENT_AGENT_TASK_PREFIX)
  );
}

/** The project of a Project chat task id, or undefined for any other task. */
function projectOfProjectChat(taskId: string): string | undefined {
  const projectId = taskId.slice(kanbanAgentTaskId('').length);
  return isKanbanAgentTaskId(taskId) && projectId ? projectId : undefined;
}

/**
 * Pins each project's Project chat above the tasks and drops the other page
 * agents, which are not tasks: their sessions would otherwise show as tasks
 * named after their project. Project chat is listed while the desktop describes
 * it, which it does while that Project chat is in use.
 */
export function withProjectChats(
  agents: RemoteAgent[],
  projectChatTaskIds: string[],
  describe: (taskId: string) => Omit<RemoteAgent, 'agentId' | 'taskId' | 'status' | 'exitCode'>,
): RemoteAgent[] {
  const live = new Map(agents.map((agent) => [agent.taskId, agent]));
  const chats: RemoteAgent[] = [];
  for (const taskId of new Set(projectChatTaskIds)) {
    const projectId = projectOfProjectChat(taskId);
    if (!projectId) continue;
    const session = live.get(taskId);
    // Its own entry: no lane, and never minimized, since it is not on the board.
    const { lane: _lane, collapsed: _collapsed, kind: _kind, ...context } = describe(taskId);
    chats.push({
      ...context,
      agentId: session?.agentId ?? `project-chat:${taskId}`,
      taskId,
      status: session?.status ?? 'exited',
      exitCode: session?.exitCode ?? null,
      // A native chat has no terminal to stream, so the phone opens the conversation.
      ...(session?.kind && { kind: session.kind }),
      ...(session?.suspended && { suspended: true }),
      projectChat: projectId,
    });
  }
  return [...chats, ...agents.filter((agent) => !isPageAgentTaskId(agent.taskId))];
}

/** A phone's message to Project chat: line breaks kept, other control characters dropped. */
function projectChatMessage(value: unknown): string | { error: string } {
  if (typeof value !== 'string') return { error: 'text must be a non-empty string' };
  const text = value
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex -- written to Project chat's terminal.
    .replace(/[\x00-\x09\x0b-\x1f\x7f]/g, ' ')
    .trim();
  if (!text) return { error: 'text must be a non-empty string' };
  if (text.length > MAX_PROJECT_CHAT_MESSAGE_CHARS)
    return { error: `text must be ${MAX_PROJECT_CHAT_MESSAGE_CHARS} characters or fewer` };
  return text;
}

/** The renderer's answer, as the phone may see it. */
function projectChatSendResult(value: unknown): RemoteProjectChatSendResult {
  const raw = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  return {
    status: raw.status === 'sending' ? 'sending' : 'waiting',
    ...(typeof raw.reason === 'string' && raw.reason && { reason: raw.reason.slice(0, 200) }),
  };
}

/** Read and JSON-parse a request body with a hard size cap. */
type CanvasOps = Pick<
  Parameters<typeof startRemoteServer>[0],
  | 'readMindMap'
  | 'updateMindMap'
  | 'readReasoning'
  | 'updateReasoning'
  | 'openCanvas'
  | 'publishTour'
  | 'publishConfidence'
  | 'listCards'
  | 'publishCard'
  | 'readCardConfig'
  | 'changeCardConfig'
  | 'publishPrDraft'
  | 'publishFinishItems'
  | 'publishGitHubList'
  | 'changeTaskSuggestions'
  | 'offerVisualization'
  | 'requestFinish'
  | 'flagDecision'
  | 'proposeSchedule'
  | 'readMemory'
  | 'proposeMemory'
  | 'searchLibrary'
  | 'readLibrary'
>;
type CanvasRoute =
  | 'mindmaps'
  | 'reasoning'
  | 'canvas'
  | 'tours'
  | 'confidence'
  | 'cards'
  | 'card-config'
  | 'pr-drafts'
  | 'finish-items'
  | 'github-lists'
  | 'task-suggestions'
  | 'visualizations'
  | 'finish-requests'
  | 'decision-flags'
  | 'schedule-proposals'
  | 'memory'
  | 'library'
  | 'consults';
/** A published tour inlines its own context; the shared parser caps it again. */
const TOUR_MAX_BODY_BYTES = 256 * 1024;
/** 100 items with full-length titles and reasons, plus JSON overhead. */
const GITHUB_LIST_MAX_BODY_BYTES = 1024 * 1024;
// Several failed jobs at 4,000 log characters each; the chat route allows the same.
const FIX_CI_MAX_PROMPT_CHARS = 60_000;
const FIX_CI_MAX_BODY_BYTES = 256 * 1024;
// The cloud prompt becomes one argv entry; Windows caps a whole command line near 32k characters.
const CLOUD_MAX_PROMPT_CHARS = 8_000;
const CANVAS_MAX_IN_FLIGHT = 4;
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

async function canvasRequest(
  ops: CanvasOps,
  req: IncomingMessage,
  taskId: string,
  route: CanvasRoute,
): Promise<unknown> {
  if (route === 'canvas') {
    if (req.method !== 'POST') throw httpError(405, 'Method not allowed');
    if (!ops.openCanvas) throw httpError(503, 'Canvas unavailable');
    const request = parseCanvasRequest(await readJsonBody(req));
    await ops.openCanvas(taskId, request);
    return { ok: true, ...request };
  }
  if (route === 'tours') {
    if (req.method !== 'POST') throw httpError(405, 'Method not allowed');
    if (!ops.publishTour) throw httpError(503, 'Tours unavailable');
    const payload = parseAgentTourPayload(await readJsonBody(req, TOUR_MAX_BODY_BYTES));
    await ops.publishTour(taskId, payload);
    return { ok: true, subject: payload.subject };
  }
  if (route === 'confidence') {
    if (req.method !== 'POST') throw httpError(405, 'Method not allowed');
    if (!ops.publishConfidence) throw httpError(503, 'Confidence ratings unavailable');
    const payload = parseConfidencePayload(await readJsonBody(req, CONFIDENCE_LIMITS.payloadBytes));
    await ops.publishConfidence(taskId, payload);
    return { ok: true, scores: payload.scores.length };
  }
  if (route === 'cards') {
    if (req.method === 'GET') {
      if (!ops.listCards) throw httpError(503, 'Cards unavailable');
      return ops.listCards(taskId);
    }
    if (!ops.publishCard) throw httpError(503, 'Cards unavailable');
    const request = parseCardPublishRequest(await readJsonBody(req, CARD_PUBLISH_MAX_BYTES));
    await ops.publishCard(taskId, request);
    return { ok: true, card: request.card };
  }
  if (route === 'card-config') {
    if (req.method === 'GET') {
      if (!ops.readCardConfig) throw httpError(503, 'Cards unavailable');
      return ops.readCardConfig(taskId);
    }
    if (!ops.changeCardConfig) throw httpError(503, 'Cards unavailable');
    const change = parseCardConfigChange(await readJsonBody(req, CARD_CONFIG_MAX_BYTES));
    return ops.changeCardConfig(taskId, change);
  }
  if (route === 'pr-drafts') {
    if (req.method !== 'POST') throw httpError(405, 'Method not allowed');
    if (!ops.publishPrDraft) throw httpError(503, 'Pull request drafts unavailable');
    const draft = parsePrDraft(await readJsonBody(req, PR_DRAFT_LIMITS.payloadBytes));
    await ops.publishPrDraft(taskId, draft);
    return { ok: true, title: draft.title };
  }
  if (route === 'finish-items') {
    if (req.method !== 'POST') throw httpError(405, 'Method not allowed');
    if (!ops.publishFinishItems) throw httpError(503, 'Finish items unavailable');
    const items = parseFinishItems(await readJsonBody(req, FINISH_ITEMS_LIMITS.payloadBytes));
    await ops.publishFinishItems(taskId, items);
    return { ok: true, items: items.length };
  }
  if (route === 'task-suggestions') {
    if (req.method !== 'POST') throw httpError(405, 'Method not allowed');
    if (!ops.changeTaskSuggestions) throw httpError(503, 'Task suggestions unavailable');
    const request = parseTaskSuggestionRequest(
      await readJsonBody(req, TASK_SUGGESTION_LIMITS.payloadBytes),
    );
    return ops.changeTaskSuggestions(taskId, request);
  }
  if (route === 'visualizations') {
    if (req.method !== 'POST') throw httpError(405, 'Method not allowed');
    if (!ops.offerVisualization) throw httpError(503, 'Visualizations unavailable');
    const offer = parseVisualizationOffer(
      await readJsonBody(req, VISUALIZATION_LIMITS.payloadBytes),
    );
    return ops.offerVisualization(taskId, offer);
  }
  if (route === 'finish-requests') {
    if (req.method !== 'POST') throw httpError(405, 'Method not allowed');
    if (!ops.requestFinish) throw httpError(503, 'Finish requests unavailable');
    const input = parseFinishRequest(await readJsonBody(req, FINISH_REQUEST_LIMITS.payloadBytes));
    return ops.requestFinish(taskId, input);
  }
  if (route === 'decision-flags') {
    if (req.method !== 'POST') throw httpError(405, 'Method not allowed');
    if (!ops.flagDecision) throw httpError(503, 'Decision flags unavailable');
    const input = parseDecisionFlag(await readJsonBody(req, DECISION_FLAG_LIMITS.payloadBytes));
    return ops.flagDecision(taskId, input);
  }
  if (route === 'schedule-proposals') {
    if (req.method !== 'POST') throw httpError(405, 'Method not allowed');
    if (!ops.proposeSchedule) throw httpError(503, 'Schedule proposals unavailable');
    const input = parseScheduleProposal(
      await readJsonBody(req, SCHEDULE_PROPOSAL_LIMITS.payloadBytes),
    );
    return ops.proposeSchedule(taskId, input);
  }
  // The GitHub page's agent and a document workspace's agent change no code in
  // the project, so they have nothing to record about it or look up in its past.
  const codeTask = !isGitHubAgentTaskId(taskId) && !taskId.startsWith(DOCUMENT_AGENT_TASK_PREFIX);
  if (route === 'library') {
    if (!codeTask) throw httpError(403, 'The project Library is for tasks that work on the code.');
    if (req.method !== 'POST') throw httpError(405, 'Method not allowed');
    const request = parseLibraryAgentRequest(
      await readJsonBody(req, LIBRARY_AGENT_LIMITS.payloadBytes),
    );
    const { searchLibrary, readLibrary } = ops;
    if (!searchLibrary || !readLibrary) throw httpError(503, 'Project Library unavailable');
    return request.action === 'search'
      ? searchLibrary(taskId, request)
      : readLibrary(taskId, request.id);
  }
  if (route === 'memory') {
    if (!codeTask) throw httpError(403, 'Project memory is for tasks that work on the code.');
    if (req.method === 'GET') {
      if (!ops.readMemory) throw httpError(503, 'Project memory unavailable');
      return ops.readMemory(taskId);
    }
    if (!ops.proposeMemory) throw httpError(503, 'Project memory unavailable');
    const input = parseMemoryProposal(await readJsonBody(req, MEMORY_LIMITS.payloadBytes));
    return ops.proposeMemory(taskId, input);
  }
  if (route === 'github-lists') {
    if (req.method !== 'POST') throw httpError(405, 'Method not allowed');
    if (!ops.publishGitHubList) throw httpError(503, 'GitHub lists unavailable');
    const { list } = parseGitHubList(await readJsonBody(req, GITHUB_LIST_MAX_BODY_BYTES));
    await ops.publishGitHubList(taskId, list);
    return { ok: true, name: list.name };
  }
  const reasoning = route === 'reasoning';
  if (req.method === 'GET') {
    const read = reasoning ? ops.readReasoning : ops.readMindMap;
    if (!read) throw httpError(503, 'Canvas unavailable');
    return read(taskId);
  }
  if (reasoning) {
    if (!ops.updateReasoning) throw httpError(503, 'Reasoning unavailable');
    const body = await readJsonBody(req, 1024 * 1024);
    return ops.updateReasoning(taskId, parseReasoningUpdate(body));
  }
  if (!ops.updateMindMap) throw httpError(503, 'Mind maps unavailable');
  const body = await readJsonBody(req, 8 * 1024 * 1024);
  return ops.updateMindMap(taskId, parseMindMapUpdate(body));
}

/** Sub-task ownership proof: the per-task done token must match exactly. */
function doneTokenMatches(req: IncomingMessage, expected: string | null | undefined): boolean {
  const incoming = req.headers['x-done-token'];
  return Boolean(
    expected &&
    typeof incoming === 'string' &&
    Buffer.byteLength(incoming) === Buffer.byteLength(expected) &&
    timingSafeEqual(Buffer.from(incoming), Buffer.from(expected)),
  );
}

/** Whether a phone UI path can be served; like existsSync, a failed stat means no. */
function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function readJsonBody(
  req: IncomingMessage,
  maxBytes = 64 * 1024,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk: Buffer) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > maxBytes) {
        tooLarge = true;
        // Reject but keep draining: destroying the socket here would tear down
        // the connection before the caller's error reply (e.g. 413) can be
        // written, and the client would see a reset instead of the response.
        reject(new Error('Body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) return;
      // Decode once from the full buffer so a multi-byte UTF-8 char split
      // across chunk boundaries isn't corrupted (matters for non-ASCII prompts).
      const data = Buffer.concat(chunks).toString('utf8');
      let parsed: unknown;
      try {
        parsed = data ? JSON.parse(data) : {};
      } catch {
        reject(new Error('Invalid JSON request body'));
        return;
      }
      // Every route reads named fields; `null` would throw on access and surface as a 500.
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        reject(new Error('Invalid JSON request body'));
        return;
      }
      resolve(parsed as Record<string, unknown>);
    });
    req.on('error', reject);
  });
}

export type JsonReply = (status: number, body: unknown) => void;

type TokenClass = 'coordinator' | 'subtask' | 'mobile' | 'paired' | 'canvas';

export function createJsonReply(
  res: ServerResponse,
  securityHeaders: Record<string, string>,
): JsonReply {
  return (status: number, body: unknown) => {
    if (res.headersSent) return;
    res.writeHead(status, { ...securityHeaders, 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
}

export async function readCoordinatorBody(
  req: IncomingMessage,
  jsonReply: JsonReply,
): Promise<Record<string, unknown>> {
  try {
    return await readJsonBody(req, 1_000_000);
  } catch (err) {
    if (err instanceof Error && err.message === 'Body too large') {
      jsonReply(413, { error: 'Request body too large' });
    } else if (err instanceof Error && err.message === 'Invalid JSON request body') {
      jsonReply(400, { error: 'Invalid JSON request body' });
    }
    throw err;
  }
}

export function requireOwnedTask(
  orch: Coordinator,
  taskId: string,
  callerCoordinatorId: string | undefined,
  jsonReply: JsonReply,
): ApiTaskDetail | null {
  const detail = orch.getTaskStatus(taskId);
  if (!detail) {
    jsonReply(404, { error: 'task not found' });
    return null;
  }
  if (callerCoordinatorId && detail.coordinatorTaskId !== callerCoordinatorId) {
    jsonReply(403, { error: 'forbidden' });
    return null;
  }
  return detail;
}

/** Shared per-request context passed to every coordinator route handler. */
interface CoordinatorRouteContext {
  orch: Coordinator;
  tokenClass: TokenClass | null;
  callerCoordinatorId: string | undefined;
  jsonReply: JsonReply;
  readBody: () => Promise<Record<string, unknown>>;
  requireTask: (taskId: string) => ApiTaskDetail | null;
  hasMatchingDoneToken: (taskId: string) => boolean;
  /** Aborted when the client disconnects before the reply. */
  clientGone: AbortSignal;
}

/** Long-polls must release server-side waiters when the agent cancels the tool call. */
function abortOnClientClose(res: ServerResponse): AbortSignal {
  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });
  return controller.signal;
}

/** Largest delay setTimeout accepts; larger values fire immediately. */
export const MAX_WAIT_TIMEOUT_MS = 2 ** 31 - 1;

export function parseWaitTimeout(
  raw: unknown,
): { ok: true; value: number | undefined } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, value: undefined };
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0)
    return { ok: false, error: 'timeoutMs must be a positive finite number' };
  return { ok: true, value: Math.min(raw, MAX_WAIT_TIMEOUT_MS) };
}

function handleWaitSignal(ctx: CoordinatorRouteContext): void {
  ctx
    .readBody()
    .then(async (body) => {
      // Use the verified header coordinator ID exclusively — any caller with
      // a valid coordinator token must supply X-Coordinator-Id (enforced above).
      // Ignoring the body field matches the create_task pattern and prevents
      // an unscoped body value from flowing unchecked to waitForSignalDone.
      const coordinatorTaskId = ctx.callerCoordinatorId ?? REST_COORDINATOR_SENTINEL;
      const timeout = parseWaitTimeout(body.timeoutMs);
      if (!timeout.ok) return ctx.jsonReply(400, { error: timeout.error });
      const requestId = body.requestId;
      // Kept as a map key for the whole wait; the MCP client sends a UUID.
      if (requestId !== undefined && (typeof requestId !== 'string' || requestId.length > 128))
        return ctx.jsonReply(400, {
          error: 'requestId must be a string of 128 characters or fewer',
        });
      mcpLog('info', `wait_for_signal_done coordinator=${coordinatorTaskId}`);
      const result = await ctx.orch.waitForSignalDone(coordinatorTaskId, timeout.value, {
        requestId,
        signal: ctx.clientGone,
      });
      mcpLog(
        'info',
        `wait_for_signal_done OK taskId=${result.taskId} remaining=${result.remaining}`,
      );
      ctx.jsonReply(200, result);
    })
    .catch((err) => {
      mcpLog('error', `wait_for_signal_done FAIL: ${String(err)}`);
      ctx.jsonReply(500, { error: String(err) });
    });
}

function handleCreateTask(ctx: CoordinatorRouteContext): void {
  ctx
    .readBody()
    .then(async (body) => {
      if (typeof body.name !== 'string' || !body.name)
        return ctx.jsonReply(400, { error: 'name must be a non-empty string' });
      if (body.name.length > 200)
        return ctx.jsonReply(400, { error: 'name must be 200 characters or fewer' });
      // Strip control characters to prevent prompt injection via task name
      // appearing verbatim in coordinator notification messages.
      // eslint-disable-next-line no-control-regex
      body.name = (body.name as string).replace(/[\x00-\x1f\x7f]/g, ' ').trim();
      if (!body.name) return ctx.jsonReply(400, { error: 'name must be a non-empty string' });
      const prompt = validateRestPrompt(body.prompt, true);
      if (typeof prompt !== 'string') return ctx.jsonReply(400, prompt);
      if (body.projectId !== undefined && typeof body.projectId !== 'string')
        return ctx.jsonReply(400, { error: 'projectId must be a string' });
      if (body.gitIsolation !== undefined)
        return ctx.jsonReply(400, {
          error: 'gitIsolation is not supported; only worktree isolation is implemented',
        });
      let baseBranch: string | undefined;
      if (body.baseBranch !== undefined) {
        try {
          baseBranch = validateBranchName(body.baseBranch, 'baseBranch');
        } catch (e) {
          return ctx.jsonReply(400, { error: String(e) });
        }
      }
      // For coordinator-token callers, the authoritative coordinator ID is
      // the verified X-Coordinator-Id header (callerCoordinatorId). Reject
      // any body value that tries to create a task under a different coordinator,
      // since that would let coordinator A impersonate coordinator B.
      if (
        ctx.callerCoordinatorId &&
        typeof body.coordinatorTaskId === 'string' &&
        body.coordinatorTaskId !== ctx.callerCoordinatorId
      ) {
        return ctx.jsonReply(403, {
          error: 'coordinatorTaskId in body does not match X-Coordinator-Id header',
        });
      }
      const coordinatorTaskId = ctx.callerCoordinatorId ?? REST_COORDINATOR_SENTINEL;
      mcpLog(
        'info',
        `create_task name=${body.name} baseBranch=${baseBranch ?? 'default'} promptBytes=${Buffer.byteLength(prompt, 'utf8')}`,
      );
      const result = await ctx.orch.createTask({
        name: body.name as string,
        prompt,
        coordinatorTaskId,
        projectId: body.projectId as string | undefined,
        baseBranch,
      });
      mcpLog('info', `create_task OK id=${result.id}`);
      ctx.jsonReply(201, ctx.orch.getTaskStatus(result.id));
    })
    .catch((err) => {
      mcpLog('error', `create_task FAIL: ${String(err)}`);
      ctx.jsonReply(500, { error: String(err) });
    });
}

function handleListTasks(ctx: CoordinatorRouteContext): void {
  mcpLog('info', 'list_tasks');
  const all = ctx.orch.listTasks();
  const tasks = ctx.callerCoordinatorId
    ? all.filter((t) => t.coordinatorTaskId === ctx.callerCoordinatorId)
    : all;
  ctx.jsonReply(200, tasks);
}

function handleGetTaskStatus(ctx: CoordinatorRouteContext, taskId: string): void {
  mcpLog('info', `get_task_status id=${taskId}`);
  const detail = ctx.requireTask(taskId);
  if (detail) ctx.jsonReply(200, detail);
}

function handleSendPrompt(ctx: CoordinatorRouteContext, taskId: string): void {
  ctx
    .readBody()
    .then(async (body) => {
      const prompt = validateRestPrompt(body.prompt, true);
      if (!prompt || typeof prompt !== 'string') return ctx.jsonReply(400, prompt);
      if (!ctx.requireTask(taskId)) return;
      mcpLog('info', `send_prompt id=${taskId}`);
      const result = await ctx.orch.sendPrompt(taskId, prompt);
      ctx.jsonReply(200, { ok: true, ...result });
    })
    .catch((err) => {
      mcpLog('error', `send_prompt FAIL: ${String(err)}`);
      ctx.jsonReply(500, { error: String(err) });
    });
}

function handleWaitForIdle(ctx: CoordinatorRouteContext, taskId: string): void {
  ctx
    .readBody()
    .then(async (body) => {
      const timeout = parseWaitTimeout(body.timeoutMs);
      if (!timeout.ok) return ctx.jsonReply(400, { error: timeout.error });
      if (!ctx.requireTask(taskId)) return;
      mcpLog('info', `wait_for_idle id=${taskId}`);
      const idleResult = await ctx.orch.waitForIdle(taskId, timeout.value);
      const status = ctx.orch.getTaskStatus(taskId);
      mcpLog(
        'info',
        `wait_for_idle OK id=${taskId} status=${status?.status} reason=${idleResult.reason}`,
      );
      ctx.jsonReply(200, { status: status?.status ?? 'unknown', reason: idleResult.reason });
    })
    .catch((err) => {
      mcpLog('error', `wait_for_idle FAIL: ${String(err)}`);
      ctx.jsonReply(500, { error: String(err) });
    });
}

function handleReviewAndMerge(ctx: CoordinatorRouteContext, taskId: string): void {
  ctx
    .readBody()
    .then(async (body) => {
      if (body.squash !== undefined && typeof body.squash !== 'boolean')
        return ctx.jsonReply(400, { error: 'squash must be a boolean' });
      if (body.message !== undefined && typeof body.message !== 'string')
        return ctx.jsonReply(400, { error: 'message must be a string' });
      if (!ctx.requireTask(taskId)) return;
      mcpLog('info', `review_and_merge_task id=${taskId}`);
      const result = await ctx.orch.reviewAndMergeTask(taskId, {
        squash: body.squash as boolean | undefined,
        message: body.message as string | undefined,
      });
      mcpLog('info', `review_and_merge_task OK id=${taskId}`);
      ctx.jsonReply(200, result);
    })
    .catch((err) => {
      mcpLog('error', `review_and_merge_task FAIL: ${String(err)}`);
      ctx.jsonReply(500, { error: String(err) });
    });
}

function handleGetTaskDiff(ctx: CoordinatorRouteContext, taskId: string): void {
  if (!ctx.requireTask(taskId)) return;
  mcpLog('info', `get_task_diff id=${taskId}`);
  ctx.orch
    .getTaskDiff(taskId)
    .then((result) => ctx.jsonReply(200, result))
    .catch((err) => {
      mcpLog('error', `get_task_diff FAIL: ${String(err)}`);
      ctx.jsonReply(500, { error: String(err) });
    });
}

function handleGetTaskOutput(ctx: CoordinatorRouteContext, taskId: string): void {
  if (!ctx.requireTask(taskId)) return;
  mcpLog('info', `get_task_output id=${taskId}`);
  try {
    const output = ctx.orch.getTaskOutput(taskId);
    ctx.jsonReply(200, { output });
  } catch (err) {
    mcpLog('error', `get_task_output FAIL: ${String(err)}`);
    ctx.jsonReply(500, { error: String(err) });
  }
}

function handleSignalDone(ctx: CoordinatorRouteContext, taskId: string): void {
  if (!ctx.requireTask(taskId)) return;
  // Subtask callers must provide the per-task X-Done-Token header so a compromised
  // sub-task cannot signal completion for tasks it doesn't own.
  // Coordinator-class callers are intentionally exempt: a coordinator token is
  // scoped to its own sub-tasks via callerCoordinatorId (enforced above), and
  // trusting coordinators to call signal_done on their children matches the
  // intended authority model. The done-token is a sub-task ownership proof, not
  // a coordinator authority proof.
  if (ctx.tokenClass === 'subtask') {
    if (!ctx.hasMatchingDoneToken(taskId)) {
      return ctx.jsonReply(403, { error: 'forbidden' });
    }
  }
  ctx
    .readBody()
    .then(async (body) => {
      let input;
      try {
        input = parseSignalDoneInput(body);
      } catch (err) {
        return ctx.jsonReply(400, { error: String(err) });
      }
      const assertCurrent = () => {
        if (!ctx.requireTask(taskId)) throw new Error('Completion task is no longer available.');
        if (ctx.tokenClass === 'subtask' && !ctx.hasMatchingDoneToken(taskId)) {
          ctx.jsonReply(403, { error: 'forbidden' });
          throw new Error('Completion task ownership changed.');
        }
      };
      assertCurrent();
      mcpLog('info', `signal_done id=${taskId}`);
      const result = await ctx.orch.signalDone(taskId, input, assertCurrent);
      ctx.jsonReply(200, result);
    })
    .catch((err) => {
      mcpLog('error', `signal_done FAIL: ${String(err)}`);
      ctx.jsonReply(
        err instanceof Error && err.message === 'Invalid JSON request body' ? 400 : 409,
        { error: String(err) },
      );
    });
}

function handleLandSelf(ctx: CoordinatorRouteContext, taskId: string): void {
  ctx
    .readBody()
    .then(async (body) => {
      const landDetail = ctx.orch.getTaskStatus(taskId);
      if (!landDetail) return ctx.jsonReply(404, { error: 'task not found' });
      if (ctx.tokenClass !== 'subtask') return ctx.jsonReply(403, { error: 'forbidden' });
      if (!ctx.hasMatchingDoneToken(taskId)) return ctx.jsonReply(403, { error: 'forbidden' });

      const parsed = parseLandSelfInput(body);
      if (typeof parsed === 'string') return ctx.jsonReply(400, { error: parsed });

      mcpLog('info', `land_self id=${taskId}`);
      const result = await ctx.orch.landSelf(taskId, parsed);
      mcpLog('info', `land_self OK id=${taskId}`);
      ctx.jsonReply(200, result);
    })
    .catch((err) => {
      mcpLog('error', `land_self FAIL: ${String(err)}`);
      ctx.jsonReply(500, { error: String(err) });
    });
}

function handleMergeTask(ctx: CoordinatorRouteContext, taskId: string): void {
  ctx
    .readBody()
    .then(async (body) => {
      if (body.squash !== undefined && typeof body.squash !== 'boolean')
        return ctx.jsonReply(400, { error: 'squash must be a boolean' });
      if (body.message !== undefined && typeof body.message !== 'string')
        return ctx.jsonReply(400, { error: 'message must be a string' });
      if (body.cleanup !== undefined && typeof body.cleanup !== 'boolean')
        return ctx.jsonReply(400, { error: 'cleanup must be a boolean' });
      if (body.skipVerification !== undefined && typeof body.skipVerification !== 'boolean')
        return ctx.jsonReply(400, { error: 'skipVerification must be a boolean' });
      if (!ctx.requireTask(taskId)) return;
      mcpLog('info', `merge_task id=${taskId} squash=${body.squash ?? false}`);
      const result = await ctx.orch.mergeTask(taskId, {
        squash: body.squash as boolean | undefined,
        message: body.message as string | undefined,
        cleanup: body.cleanup as boolean | undefined,
        skipVerification: body.skipVerification as boolean | undefined,
      });
      mcpLog('info', `merge_task OK id=${taskId}`);
      ctx.jsonReply(200, result);
    })
    .catch((err) => {
      mcpLog('error', `merge_task FAIL: ${String(err)}`);
      ctx.jsonReply(500, { error: String(err) });
    });
}

function handleCloseTask(ctx: CoordinatorRouteContext, taskId: string): void {
  if (!ctx.requireTask(taskId)) return;
  mcpLog('info', `close_task id=${taskId}`);
  ctx.orch
    .closeTask(taskId)
    .then(() => {
      mcpLog('info', `close_task OK id=${taskId}`);
      ctx.jsonReply(200, { ok: true });
    })
    .catch((err) => {
      mcpLog('error', `close_task FAIL: ${String(err)}`);
      ctx.jsonReply(500, { error: String(err) });
    });
}

/** Routes with no task ID in the path: list/create tasks, wait-signal. */
const COORDINATOR_ROOT_ROUTES: Array<{
  pathname: string;
  method: string;
  handler: (ctx: CoordinatorRouteContext) => void;
}> = [
  { pathname: '/api/wait-signal', method: 'POST', handler: handleWaitSignal },
  { pathname: '/api/tasks', method: 'POST', handler: handleCreateTask },
  { pathname: '/api/tasks', method: 'GET', handler: handleListTasks },
];

/** Routes scoped to `/api/tasks/:taskId[/subpath]`, keyed by subpath + method. */
const COORDINATOR_TASK_ROUTES: Array<{
  subpath: string | null;
  method: string;
  handler: (ctx: CoordinatorRouteContext, taskId: string) => void;
}> = [
  { subpath: null, method: 'GET', handler: handleGetTaskStatus },
  { subpath: 'prompt', method: 'POST', handler: handleSendPrompt },
  { subpath: 'wait', method: 'POST', handler: handleWaitForIdle },
  { subpath: 'review-merge', method: 'POST', handler: handleReviewAndMerge },
  { subpath: 'diff', method: 'GET', handler: handleGetTaskDiff },
  { subpath: 'output', method: 'GET', handler: handleGetTaskOutput },
  { subpath: 'done', method: 'POST', handler: handleSignalDone },
  { subpath: 'land', method: 'POST', handler: handleLandSelf },
  { subpath: 'merge', method: 'POST', handler: handleMergeTask },
  { subpath: null, method: 'DELETE', handler: handleCloseTask },
];

export function startRemoteServer(opts: {
  port: number;
  host?: string;
  staticDir: string;
  getTaskName: (taskId: string) => string;
  getAgentStatus: (agentId: string) => {
    status: 'running' | 'exited';
    exitCode: number | null;
    lastLine: string;
  };
  getCoordinator: () => Coordinator | null;
  /** Hears what a client typed into an agent's prompt, once it is written there. */
  onTerminalInput?: (agentId: string, data: string) => void;
  isOrchestrationEnabled?: () => boolean;
  callSessionTool?: (
    caller: SessionRequest,
    name: string,
    params: Record<string, unknown>,
  ) => Promise<unknown>;
  /** List projects the mobile "New task" screen can target (renderer-backed). */
  getProjects?: () => Promise<RemoteProject[]>;
  /** List agents and models the mobile "New task" screen offers (renderer-backed). */
  getAgentChoices?: () => Promise<RemoteAgentChoice[]>;
  /** Create a top-level task on behalf of a paired phone (renderer-backed). */
  createTaskFromMobile?: (req: MobileTaskRequest) => Promise<{ taskId: string }>;
  readMindMap?: (taskId: string) => Promise<MindMapDocument>;
  readReasoning?: (taskId: string) => Promise<ReasoningDocument>;
  updateReasoning?: (taskId: string, update: ReasoningUpdate) => Promise<ReasoningDocument>;
  updateMindMap?: (taskId: string, update: MindMapUpdate) => Promise<MindMapDocument>;
  /** Open or focus a canvas view for the agent's own task, optionally at a node (renderer-backed). */
  openCanvas?: (taskId: string, request: CanvasRequest) => Promise<void>;
  /** Show a tour the agent wrote for its own task (renderer-backed). */
  publishTour?: (taskId: string, payload: AgentTourPayload) => Promise<unknown>;
  /** Show a confidence rating the agent published for its own task (renderer-backed). */
  publishConfidence?: (taskId: string, payload: ConfidencePayload) => Promise<unknown>;
  /** List the cards the agent may fill on its own task (renderer-backed). */
  listCards?: (taskId: string) => Promise<unknown>;
  /** Replace a card's values with what the agent published for its own task (renderer-backed). */
  publishCard?: (taskId: string, request: CardPublishRequest) => Promise<unknown>;
  /** Read every card definition for an agent that edits them (renderer-backed). */
  readCardConfig?: (taskId: string) => Promise<unknown>;
  /** Save or remove a card definition for an agent; some changes wait for the user (renderer-backed). */
  changeCardConfig?: (taskId: string, change: CardConfigChange) => Promise<unknown>;
  /** Fill the Create pull request dialog with a draft the agent wrote for its own task (renderer-backed). */
  publishPrDraft?: (taskId: string, draft: PrDraft) => Promise<unknown>;
  /** Store the loose ends the agent recorded for its own task's Finish dialog (renderer-backed). */
  publishFinishItems?: (taskId: string, items: string[]) => Promise<unknown>;
  /** Queue or withdraw a separate task the agent suggests from its own task (renderer-backed). */
  changeTaskSuggestions?: (
    taskId: string,
    request: TaskSuggestionRequest,
  ) => Promise<TaskSuggestionResult>;
  /** Offer a page for Visualizations from the agent's own task; the user adds it (renderer-backed). */
  offerVisualization?: (
    taskId: string,
    offer: VisualizationOffer,
  ) => Promise<VisualizationOfferResult>;
  /** Ask to finish the agent's own top-level task; the user merges from its card unless
   *  they approved merging, in the chat or on the card (renderer-backed). */
  requestFinish?: (taskId: string, input: FinishRequestInput) => Promise<FinishRequestResult>;
  /** Mark Project chat as waiting for the user's decision (renderer-backed). */
  flagDecision?: (
    taskId: string,
    input: DecisionFlagInput,
  ) => Promise<{ ok: true; message: string }>;
  /** Save a schedule Project chat proposes, off until the user turns it on (renderer-backed). */
  proposeSchedule?: (
    taskId: string,
    input: ScheduleProposalInput,
  ) => Promise<ScheduleProposalResult>;
  /** Start, read or cancel a consult the agent asks another agent; the caller is its own agent. */
  consult?: (taskId: string, agentId: string, body: unknown) => Promise<unknown>;
  /** The active project memory the agent's task may see (renderer resolves the project). */
  readMemory?: (taskId: string) => Promise<unknown>;
  /** Propose a memory entry from the agent's task; the user reviews it in the app. */
  proposeMemory?: (taskId: string, input: MemoryProposalInput) => Promise<unknown>;
  /** Search the Library of the agent's own project (the renderer resolves the project). */
  searchLibrary?: (taskId: string, input: { query: string; limit: number }) => Promise<unknown>;
  /** Read one Library entry of the agent's own project; another project's id is not found. */
  readLibrary?: (taskId: string, id: string) => Promise<unknown>;
  /** Show an issue list the agent ordered and grouped on its project's GitHub page. */
  publishGitHubList?: (taskId: string, list: GitHubCustomList) => Promise<unknown>;
  /** Read a task's notes (renderer-backed). */
  getTaskNotes?: (taskId: string) => Promise<string>;
  /** Read merge readiness for the phone's merge dialog (renderer-backed). */
  getMergeReadiness?: (taskId: string) => Promise<RemoteMergeReadiness>;
  /** The failed-checks prompt for a task's PR, or null when nothing failed (renderer-backed). */
  getFixCiPrompt?: (taskId: string) => Promise<string | null>;
  /** Send a phone-reviewed Fix CI prompt to the task's agent (renderer-backed). */
  sendFixCiPrompt?: (taskId: string, prompt: string) => Promise<void>;
  /** Whether a task can continue in a cloud session, with its default prompt (renderer-backed). */
  getCloudHandoff?: (taskId: string) => Promise<RemoteCloudHandoff>;
  /** Optionally push, then start a cloud session for a paired phone (renderer-backed). */
  startCloudHandoff?: (req: {
    taskId: string;
    prompt: string;
    push: boolean;
    commit: boolean;
  }) => Promise<void>;
  /** Merge a task on behalf of a paired phone (renderer-backed). */
  mergeTaskFromMobile?: (req: {
    taskId: string;
    squash: boolean;
    cleanup: boolean;
    setAside: boolean;
  }) => Promise<RemoteMergeResult>;
  /** Persist a task's notes (renderer-backed). */
  setTaskNotes?: (taskId: string, notes: string) => Promise<void>;
  /** Close a task (renderer-backed); unless `force`, refuses when work would be lost. */
  closeTaskFromMobile?: (taskId: string, force: boolean) => Promise<RemoteCloseResult>;
  /** A task's diff against its base branch (renderer-backed). */
  getTaskDiff?: (taskId: string) => Promise<RemoteTaskDiff>;
  /** An image in a task's folder as a data URL; refuses paths outside it. */
  getTaskImage?: (taskId: string, filePath: string) => Promise<string>;
  /** A text file in a task's folder; refuses paths outside it and files that hold secrets. */
  getTaskFile?: (taskId: string, filePath: string) => Promise<RemoteTaskFile>;
  /** The newest images in a task's folder (renderer-backed folder lookup). */
  listTaskImages?: (taskId: string) => Promise<RemoteTaskImage[]>;
  /** Renderer-derived task attention state (needs input, working, ready, …). */
  getTaskAttention?: (taskId: string) => RemoteAttentionState;
  getTaskContext?: (taskId: string) => RemoteTaskContext | undefined;
  getCollapsedTaskIds?: () => string[];
  /** Tasks whose agent was not started at launch and waits to be resumed. */
  getSuspendedTaskIds?: () => string[];
  /** The Project chat tasks the desktop describes, pinned above the tasks on phones. */
  getProjectChatTaskIds?: () => string[];
  /** Hand a paired phone's message to a project's Project chat (renderer-backed). */
  sendToProjectChatFromMobile?: (
    req: RemoteProjectChatMessage,
  ) => Promise<RemoteProjectChatSendResult>;
  /** The desktop's built-in chats; without it phones only see terminals. */
  chats?: RemoteChatSource;
  /** Ping interval for dropping silent sockets; tests shorten it. */
  heartbeatMs?: number;
}): Promise<RemoteServer> {
  // Defensive default for the optional signature: every real caller wires
  // attention via mobileTaskBridge, so 'idle' is only used if a future caller
  // omits it.
  const getTaskAttention: (taskId: string) => RemoteAttentionState =
    opts.getTaskAttention ?? (() => 'idle');
  const describeTask = (taskId: string) => ({
    taskName: opts.getTaskName(taskId),
    lastLine: '',
    attention: getTaskAttention(taskId),
    ...opts.getTaskContext?.(taskId),
  });
  const agentList = (): RemoteAgent[] => {
    const withProcess = withChatAgents(
      buildAgentList(
        opts.getTaskName,
        opts.getAgentStatus,
        getTaskAttention,
        opts.getTaskContext,
        opts.getCollapsedTaskIds,
      ),
      opts.chats?.list() ?? [],
      describeTask,
    );
    return withProjectChats(
      withSuspendedTasks(withProcess, opts.getSuspendedTaskIds?.() ?? [], describeTask),
      opts.getProjectChatTaskIds?.() ?? [],
      describeTask,
    );
  };
  const token = randomBytes(24).toString('base64url');
  const subtaskToken = randomBytes(24).toString('base64url');
  // Rotated when phones are disconnected while canvas agents keep the server running.
  let mobileToken = randomBytes(24).toString('base64url');
  const ips = getNetworkIps();

  const canvasAgents = new Map<
    string,
    {
      taskId: string;
      token: Buffer;
      isActive?: () => boolean;
      session?: { sessionInstanceId: string; capabilities: SessionCapabilities };
    }
  >();
  const canvasActive = ([agentId, owner]: [
    string,
    { taskId: string; isActive?: () => boolean },
  ]) => (owner.isActive ? owner.isActive() : getAgentMeta(agentId)?.taskId === owner.taskId);
  // Renderer round-trips wait up to 120 s each; a small per-task cap keeps one agent from pinning memory.
  const canvasInFlight = new Map<string, number>();
  function acquireCanvasSlot(key: string): (() => void) | undefined {
    const count = canvasInFlight.get(key) ?? 0;
    if (count >= CANVAS_MAX_IN_FLIGHT) return;
    canvasInFlight.set(key, count + 1);
    return () => {
      const remaining = (canvasInFlight.get(key) ?? 1) - 1;
      if (remaining > 0) canvasInFlight.set(key, remaining);
      else canvasInFlight.delete(key);
    };
  }
  const canvasOwner = (candidate: string | null) =>
    [...canvasAgents].find(([, owner]) => {
      const incoming = Buffer.from(candidate ?? '');
      return incoming.length === owner.token.length && timingSafeEqual(incoming, owner.token);
    });
  const tokenBuf = Buffer.from(token);
  const subtaskTokenBuf = Buffer.from(subtaskToken);
  let mobileTokenBuf = Buffer.from(mobileToken);

  // Keep at most eight phones. Only hashes persist; bearer credentials stay on the phones.
  // Eviction rejects future authentication; existing sockets stay open until reconnect.
  const MAX_PAIRED_TOKENS = 8;
  /** `id` is random per run, so the desktop UI never sees anything derived from a credential. */
  type PairedDevice = Omit<StoredPairedDevice, 'hash'> & {
    id: string;
    hash: Buffer;
    remembered: boolean;
  };
  let pairedDevices: PairedDevice[] = [];
  let pairedDevicesPath: string | undefined;
  const push = createMobilePush((hash) => isPairedToken(Buffer.from(hash, 'hex')));
  const rememberedHexes = () =>
    pairedDevices.filter((d) => d.remembered).map((d) => d.hash.toString('hex'));

  function enableRememberedDevices(filePath: string): void {
    if (pairedDevicesPath === filePath) return;
    let stored: StoredPairedDevice[] = [];
    try {
      if (existsSync(filePath)) {
        stored = parsePairedDevicesFile(JSON.parse(readFileSync(filePath, 'utf8'))).slice(
          -MAX_PAIRED_TOKENS,
        );
      }
    } catch {
      // A damaged/unreadable credential file must not strand a running server.
      // Reject old credentials, but allow fresh PIN pairing to recover access.
      warn(
        'Remote',
        'Could not restore remembered phones. Pair this phone again to restore access.',
      );
    }
    pairedDevicesPath = filePath;
    const restored = stored.map((device) => ({
      ...device,
      id: randomUUID(),
      hash: Buffer.from(device.hash, 'hex'),
      remembered: true,
    }));
    pairedDevices = [...restored, ...pairedDevices].slice(-MAX_PAIRED_TOKENS);
    push.enable(join(dirname(filePath), 'phone-push.json'), rememberedHexes());
  }

  function saveRememberedDevices(devices: readonly PairedDevice[]): void {
    if (!pairedDevicesPath) throw new Error('Remembering devices is unavailable');
    const stored: StoredPairedDevice[] = devices
      .filter((d) => d.remembered)
      .map(({ hash, name, pairedAt }) => ({ hash: hash.toString('hex'), name, pairedAt }));
    atomicWriteFileSync(pairedDevicesPath, JSON.stringify(stored), { mode: 0o600 });
  }

  const describe = (e: unknown) => (e instanceof Error ? e.message : String(e));

  /** Persist a revocation already applied in memory. A file that cannot be rewritten is deleted
   *  instead: a stale file the next run reads back would revive the revoked phone, and an absent
   *  one only means pairing again. Deleting needs a writable directory, which a full disk still
   *  has even when the atomic write's temp file does not. */
  function persistRevocation(): void {
    if (!pairedDevicesPath) return;
    try {
      saveRememberedDevices(pairedDevices);
    } catch (error) {
      try {
        rmSync(pairedDevicesPath, { force: true });
        warn(
          'remote',
          `Could not update the remembered devices file, so it was removed; remembered phones must pair again after a restart: ${describe(error)}`,
        );
      } catch (removeError) {
        warn(
          'remote',
          `Could not update the remembered devices file; revoked phones are refused for this run but the next start will accept them again: ${describe(error)}; ${describe(removeError)}`,
        );
      }
    }
  }

  /** Disconnect every paired phone, session-only ones included. Clearing the credential file
   *  alone would not revoke anything: `isPairedToken` authenticates against `pairedDevices`,
   *  and re-enabling the same file is a no-op, so the file is never re-read. Sockets authenticate
   *  once on connect, so an open one keeps reading output and sending input until it is closed. */
  function revokePairedDevices(): void {
    // Revoke before persisting. A credential file that cannot be written — read-only directory,
    // full disk — must not leave every paired phone holding a working token.
    pairedDevices = [];
    push.revoke();
    for (const [client, type] of clientTokenTypes) if (type === 'paired') client.terminate();
    persistRevocation();
  }

  /** Revoke one phone: its token, its open sockets and its notifications. Others stay paired. */
  function revokePairedDevice(id: string): boolean {
    const device = pairedDevices.find((d) => d.id === id);
    if (!device) return false;
    pairedDevices = pairedDevices.filter((d) => d !== device);
    push.retainOwners();
    for (const [client, hash] of clientPairedHashes) {
      if (hash.equals(device.hash)) client.terminate();
    }
    if (device.remembered) persistRevocation();
    // A phone whose paired token is refused falls back to the QR link's view-only token, so
    // that token goes too. Other paired phones keep their own tokens; phones that only watch
    // through the QR link scan the new code.
    rotateMobileToken();
    return true;
  }

  function listPairedDevices(): PairedDeviceInfo[] {
    const connected = [...clientPairedHashes.values()];
    return pairedDevices.map((d) => ({
      id: d.id,
      name: d.name ?? null,
      pairedAt: d.pairedAt ?? null,
      remembered: d.remembered,
      connected: connected.some((hash) => hash.equals(d.hash)),
    }));
  }

  /** Replace the QR code's view-only token and close the sockets that used it. */
  function rotateMobileToken(): void {
    mobileToken = randomBytes(24).toString('base64url');
    mobileTokenBuf = Buffer.from(mobileToken);
    for (const [client, type] of clientTokenTypes) if (type === 'mobile') client.terminate();
  }

  /** End every phone's access while the server keeps running for canvas agents. */
  function disconnectPhones(): void {
    revokePairedDevices();
    // The QR code's view-only token too: enabling remote access again must not revive
    // a link shared before the disconnect.
    rotateMobileToken();
  }

  // At most one pending PIN at a time — a fresh mint replaces any prior one.
  let pairing: { pinBuf: Buffer; expiresAt: number; attemptsLeft: number } | null = null;
  let stopping = false;

  function isPairedToken(buf: Buffer): boolean {
    // Timing-safe membership check; length guard avoids timingSafeEqual throwing.
    return pairedDevices.some(
      ({ hash }) => hash.length === buf.length && timingSafeEqual(buf, hash),
    );
  }

  function classifyCandidate(candidate: string | null | undefined): TokenClass | null {
    if (!candidate) return null;
    const buf = Buffer.from(candidate);
    if (buf.length === tokenBuf.length && timingSafeEqual(buf, tokenBuf)) return 'coordinator';
    if (buf.length === subtaskTokenBuf.length && timingSafeEqual(buf, subtaskTokenBuf))
      return 'subtask';
    if (buf.length === mobileTokenBuf.length && timingSafeEqual(buf, mobileTokenBuf))
      return 'mobile';
    if (isPairedToken(createHash('sha256').update(buf).digest())) return 'paired';
    if (canvasOwner(candidate)) return 'canvas';
    return null;
  }

  /**
   * The request's path and query, or null when its target cannot be parsed
   * (`//`, say), which would otherwise throw out of the handler before auth.
   * Routing needs no Host, and a client can send any Host.
   */
  function requestUrl(req: IncomingMessage): URL | null {
    try {
      return new URL(req.url ?? '/', 'http://localhost');
    } catch {
      return null;
    }
  }

  /** Query-string tokens leak into logs and history, so only the legacy WebSocket URL
   *  handshake may use them; every /api/* route requires the Authorization header. */
  function extractRawToken(req: IncomingMessage, allowQuery = false): string | null {
    const auth = req.headers.authorization;
    if (auth?.startsWith('Bearer ')) return auth.slice(7);
    if (!allowQuery) return null;
    return requestUrl(req)?.searchParams.get('token') ?? null;
  }

  function classifyToken(req: IncomingMessage): TokenClass | null {
    return classifyCandidate(extractRawToken(req, true));
  }

  /** Each coordinator agent gets a token derived from the app secret and its own task ID. The
   *  secret stays in the main process, so an agent cannot claim another coordinator's ID. */
  function coordinatorTokenFor(coordinatorTaskId: string): string {
    return createHmac('sha256', tokenBuf).update(coordinatorTaskId).digest('base64url');
  }

  /** Whether the bearer is the agent token issued to the coordinator its X-Coordinator-Id names. */
  function isCoordinatorAgent(req: IncomingMessage, candidate: string | null): boolean {
    const coordinatorId = req.headers['x-coordinator-id'];
    if (typeof coordinatorId !== 'string' || !coordinatorId || !candidate) return false;
    const expected = Buffer.from(coordinatorTokenFor(coordinatorId));
    const buf = Buffer.from(candidate);
    return buf.length === expected.length && timingSafeEqual(buf, expected);
  }

  function generatePairingPin(): { pin: string; expiresAt: number } {
    if (stopping) throw new Error('Remote server is stopping');
    // 6-digit zero-padded PIN; single active PIN, short TTL, capped attempts.
    const pin = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const expiresAt = Date.now() + PAIRING_PIN_TTL_MS;
    pairing = { pinBuf: Buffer.from(pin), expiresAt, attemptsLeft: PAIRING_MAX_ATTEMPTS };
    return { pin, expiresAt };
  }

  /** Verify a submitted PIN; on success mints and returns a paired token. */
  function verifyPairingPin(
    submitted: string,
    remember: boolean,
    name: string,
  ): { ok: true; token: string } | { ok: false } {
    if (stopping || !pairing || Date.now() > pairing.expiresAt) {
      pairing = null;
      return { ok: false };
    }
    if (pairing.attemptsLeft <= 0) return { ok: false };
    const submittedBuf = Buffer.from(submitted);
    const match =
      submittedBuf.length === pairing.pinBuf.length &&
      timingSafeEqual(submittedBuf, pairing.pinBuf);
    if (!match) {
      pairing.attemptsLeft -= 1;
      if (pairing.attemptsLeft <= 0) pairing = null;
      return { ok: false };
    }
    pairing = null; // single-use
    const pairedToken = randomBytes(24).toString('base64url');
    const hash = createHash('sha256').update(pairedToken).digest();
    const device = { id: randomUUID(), hash, name, pairedAt: Date.now(), remembered: remember };
    const next = [...pairedDevices, device].slice(-MAX_PAIRED_TOKENS);
    const rememberedCount = (list: PairedDevice[]) => list.filter((d) => d.remembered).length;
    // Saved when this phone is remembered or the cap evicted a remembered one.
    if (remember || rememberedCount(next) !== rememberedCount(pairedDevices)) {
      saveRememberedDevices(next);
    }
    pairedDevices = next;
    push.retainOwners();
    return { ok: true, token: pairedToken };
  }

  const SECURITY_HEADERS: Record<string, string> = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
  };

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = requestUrl(req);
    if (!url) {
      res.writeHead(400, SECURITY_HEADERS);
      res.end();
      return;
    }

    // --- API routes (require auth) ---
    if (url.pathname.startsWith('/api/')) {
      if (!isBrowserOriginAllowed(req.headers)) {
        res.writeHead(403, { ...SECURITY_HEADERS, 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'forbidden origin' }));
        return;
      }
      const rawToken = extractRawToken(req);
      // An agent's coordinator token proves its X-Coordinator-Id, so every coordinator check
      // below may trust that header; the app-wide token never leaves the main process.
      const coordinatorAgent = isCoordinatorAgent(req, rawToken);
      const tokenClass: TokenClass | null = coordinatorAgent
        ? 'coordinator'
        : classifyCandidate(rawToken);
      if (tokenClass === null) {
        res.writeHead(401, { ...SECURITY_HEADERS, 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }

      const jsonEnd = (status: number, body: unknown) => {
        if (res.headersSent) return;
        res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      // Authentication happens before the body arrives. A phone forgotten, or a server
      // stopped, while its body was still uploading must not act on that token.
      const stillPaired = () => !stopping && classifyCandidate(rawToken) === 'paired';

      const mapMatch = url.pathname.match(
        /^\/api\/(mindmaps|reasoning|canvas|tours|confidence|cards|card-config|pr-drafts|finish-items|github-lists|task-suggestions|visualizations|finish-requests|decision-flags|schedule-proposals|memory|library|consults)\/([^/]+)$/,
      );
      if (mapMatch) {
        const route = mapMatch[1] as CanvasRoute;
        let taskId: string;
        try {
          taskId = decodeURIComponent(mapMatch[2]);
        } catch {
          return jsonEnd(400, { error: 'Invalid task ID' });
        }
        if (!/^[a-zA-Z0-9_-]{1,128}$/.test(taskId))
          return jsonEnd(400, { error: 'Invalid task ID' });
        const orch = opts.getCoordinator();
        const rawToken = extractRawToken(req);
        const canvas = canvasOwner(rawToken);
        const authorized =
          (tokenClass === 'canvas' && canvas?.[1].taskId === taskId && canvasActive(canvas)) ||
          (tokenClass === 'coordinator' &&
            req.headers['x-coordinator-id'] === taskId &&
            orch?.isRegisteredCoordinator(taskId)) ||
          (tokenClass === 'subtask' && doneTokenMatches(req, orch?.getTaskDoneToken(taskId)));
        if (!authorized)
          return jsonEnd(403, { error: 'This session can only access its own task’s canvas.' });
        // Coordinator and sub-task tokens are shared across tasks, and a child lands
        // through land_self or its parent: only a top-level task's own agent asks.
        const profile = canvas?.[1].session?.capabilities.profile;
        if (
          route === 'finish-requests' &&
          (tokenClass !== 'canvas' || (profile !== undefined && profile !== 'ordinary'))
        )
          return jsonEnd(403, {
            error: 'Only a top-level task’s own agent can request its finish.',
          });
        // Shared tokens reach many tasks; only Project chat's own agent flags itself.
        if (route === 'decision-flags' && (tokenClass !== 'canvas' || !isKanbanAgentTaskId(taskId)))
          return jsonEnd(403, { error: 'Only Project chat’s own agent can flag a decision.' });
        if (
          route === 'schedule-proposals' &&
          (tokenClass !== 'canvas' || !isKanbanAgentTaskId(taskId))
        )
          return jsonEnd(403, { error: 'Only Project chat’s own agent can propose a schedule.' });
        if (req.method !== 'GET' && req.method !== 'POST')
          return jsonEnd(405, { error: 'Method not allowed' });
        if (route === 'consults') {
          // The notice goes to the asking agent's terminal or chat, so only a token tied to one agent asks.
          if (tokenClass !== 'canvas' || !canvas)
            return jsonEnd(403, { error: 'Only a task’s own agent can consult another agent.' });
          if (req.method !== 'POST') return jsonEnd(405, { error: 'Method not allowed' });
          const consult = opts.consult;
          if (!consult) return jsonEnd(503, { error: 'Consults unavailable' });
          const agentId = canvas[0];
          void readJsonBody(req, CONSULT_MAX_BODY_BYTES)
            .then((body) => consult(taskId, agentId, body))
            .then((result) => jsonEnd(200, result))
            .catch((err) =>
              jsonEnd(canvasErrorStatus(err), {
                error: err instanceof Error ? err.message : String(err),
              }),
            );
          return;
        }
        // Coordinator sub-tasks share one token; cap per task so they do not starve each other.
        const release = acquireCanvasSlot(`${tokenClass}:${taskId}`);
        if (!release)
          return jsonEnd(429, {
            error: 'Too many concurrent canvas requests. Wait for earlier ones to finish.',
          });
        void canvasRequest(opts, req, taskId, route)
          .then((result) => jsonEnd(200, result))
          .catch((err) => jsonEnd(canvasErrorStatus(err), { error: String(err) }))
          .finally(release);
        return;
      }
      // Canvas credentials have no access to task control, terminals or device pairing.
      if (url.pathname === '/api/session/tools') {
        const owner = canvasOwner(extractRawToken(req));
        if (tokenClass !== 'canvas' || !owner?.[1].session || !canvasActive(owner))
          return jsonEnd(403, { error: 'This session has no coordination capabilities.' });
        if (req.method !== 'POST') return jsonEnd(405, { error: 'Method not allowed' });
        if (!opts.callSessionTool) return jsonEnd(503, { error: 'Coordination unavailable' });
        const [agentId, record] = owner;
        const session = record.session;
        if (!session) return jsonEnd(403, { error: 'Session unavailable' });
        const release = acquireCanvasSlot(`session:${agentId}`);
        if (!release) return jsonEnd(429, { error: 'Too many concurrent session requests' });
        // Listen before reading the body; a client gone by dispatch time never emits `close` again.
        const clientGone = abortOnClientClose(res);
        void readJsonBody(req, 1_000_000)
          .then(async (body) => {
            if (
              typeof body.name !== 'string' ||
              !body.params ||
              typeof body.params !== 'object' ||
              Array.isArray(body.params)
            )
              return jsonEnd(400, { error: 'Invalid session tool request' });
            if (canvasAgents.get(agentId) !== record || !canvasActive(owner))
              return jsonEnd(403, { error: 'Session expired' });
            if (opts.isOrchestrationEnabled?.() === false && body.name !== 'signal_done')
              return jsonEnd(403, {
                error: 'Agent orchestration is disabled in Settings > Orchestration.',
              });
            const result = await opts.callSessionTool?.(
              { taskId: record.taskId, agentId, ...session, signal: clientGone },
              body.name,
              body.params as Record<string, unknown>,
            );
            jsonEnd(200, result);
          })
          .catch((err: unknown) => {
            const status =
              err &&
              typeof err === 'object' &&
              'statusCode' in err &&
              typeof err.statusCode === 'number'
                ? err.statusCode
                : 400;
            jsonEnd(status, {
              error: err instanceof Error ? err.message : 'Session request failed',
            });
          })
          .finally(release);
        return;
      }
      if (tokenClass === 'canvas') return jsonEnd(403, { error: 'forbidden' });

      if (url.pathname === '/api/mobile/push') {
        if (tokenClass !== 'paired') return jsonEnd(403, { error: 'pairing required' });
        const owner = createHash('sha256')
          .update(rawToken ?? '')
          .digest('hex');
        if (req.method === 'GET') {
          try {
            jsonEnd(200, push.status(owner));
          } catch {
            jsonEnd(503, { error: 'Phone notifications unavailable' });
          }
          return;
        }
        if (req.method !== 'PUT' && req.method !== 'DELETE')
          return jsonEnd(405, { error: 'Method not allowed' });
        void readJsonBody(req, 4096)
          .then((body) => {
            // Authentication happened before reading the body; disconnect may have happened since.
            if (stopping || !isPairedToken(Buffer.from(owner, 'hex')))
              return jsonEnd(401, { error: 'Phone disconnected' });
            try {
              if (req.method === 'PUT') parsePushSubscription(body);
              else if (!body || typeof body.endpoint !== 'string')
                throw new Error('Invalid push endpoint');
            } catch {
              return jsonEnd(400, { error: 'Invalid push subscription' });
            }
            try {
              if (req.method === 'PUT') push.replace(owner, body);
              else push.remove(owner, body.endpoint);
              jsonEnd(200, { ok: true });
            } catch {
              jsonEnd(503, { error: 'Could not save phone notification settings' });
            }
          })
          .catch(() => jsonEnd(400, { error: 'Invalid push subscription' }));
        return;
      }

      // --- Device pairing (mobile → paired elevation) ---
      // A phone holding the read-only mobile token submits the PIN shown on the
      // desktop to obtain a "paired" token allowed to create tasks. Proving the
      // user can read the desktop screen is the same trust basis as the QR code.
      if (url.pathname === '/api/pair/verify' && req.method === 'POST') {
        if (tokenClass !== 'mobile' && tokenClass !== 'paired')
          return jsonEnd(403, { error: 'forbidden' });
        readJsonBody(req)
          .then((body) => {
            const pin = typeof body.pin === 'string' ? body.pin.trim() : '';
            if (!/^\d{6}$/.test(pin)) return jsonEnd(400, { error: 'pin must be 6 digits' });
            if (body.remember !== undefined && typeof body.remember !== 'boolean') {
              return jsonEnd(400, { error: 'remember must be a boolean' });
            }
            let outcome;
            try {
              outcome = verifyPairingPin(
                pin,
                body.remember === true,
                deviceNameFromUserAgent(req.headers['user-agent']),
              );
            } catch {
              return jsonEnd(500, {
                error:
                  'Could not remember this device. Try a new code or uncheck Keep this device authenticated.',
              });
            }
            if (!outcome.ok)
              return jsonEnd(401, {
                error: 'That code is wrong or has expired. Check Connect phone on your computer.',
              });
            jsonEnd(201, { token: outcome.token });
          })
          .catch(() => jsonEnd(400, { error: 'bad request' }));
        return;
      }

      // --- Paired-mobile task creation ---
      // GET projects and agents for the pickers + POST a new top-level task. All
      // require the elevated "paired" token; the read-only mobile token is rejected here.
      if (
        url.pathname === '/api/mobile/projects' ||
        url.pathname === '/api/mobile/agents' ||
        url.pathname === '/api/mobile/tasks'
      ) {
        if (tokenClass !== 'paired') return jsonEnd(403, { error: 'forbidden' });

        if (url.pathname === '/api/mobile/agents' && req.method === 'GET') {
          if (!opts.getAgentChoices) return jsonEnd(503, { error: 'task creation unavailable' });
          opts
            .getAgentChoices()
            .then((agents) => jsonEnd(200, agents))
            .catch((err) => jsonEnd(500, { error: String(err) }));
          return;
        }

        if (url.pathname === '/api/mobile/projects' && req.method === 'GET') {
          if (!opts.getProjects) return jsonEnd(503, { error: 'task creation unavailable' });
          opts
            .getProjects()
            .then((projects) => jsonEnd(200, projects))
            .catch((err) => jsonEnd(500, { error: String(err) }));
          return;
        }

        if (url.pathname === '/api/mobile/tasks' && req.method === 'POST') {
          const createTask = opts.createTaskFromMobile;
          if (!createTask) return jsonEnd(503, { error: 'task creation unavailable' });
          readJsonBody(req)
            .then((body) => {
              if (!stillPaired()) return jsonEnd(401, { error: 'Phone disconnected' });
              const rawName = typeof body.name === 'string' ? body.name : '';
              // Strip control chars so a task name can't inject terminal/log escapes.
              // eslint-disable-next-line no-control-regex
              const name = rawName.replace(/[\x00-\x1f\x7f]/g, ' ').trim();
              if (!name) return jsonEnd(400, { error: 'name must be a non-empty string' });
              if (name.length > 200)
                return jsonEnd(400, { error: 'name must be 200 characters or fewer' });
              const prompt = validateRestPrompt(body.prompt, true);
              if (typeof prompt !== 'string') return jsonEnd(400, prompt);
              const projectId = typeof body.projectId === 'string' ? body.projectId : '';
              if (!projectId)
                return jsonEnd(400, { error: 'projectId must be a non-empty string' });
              const request: MobileTaskRequest = { projectId, name, prompt };
              // Optional: older phones omit both and get the desktop default agent.
              if (body.agentId !== undefined) {
                if (typeof body.agentId !== 'string' || !body.agentId || body.agentId.length > 200)
                  return jsonEnd(400, { error: 'agentId must be a non-empty string' });
                request.agentId = body.agentId;
              }
              if (body.model !== undefined) {
                // The renderer checks the model against the agent's list; this
                // only keeps the value a plain CLI argument.
                if (typeof body.model !== 'string' || !CODEX_MODEL_PATTERN.test(body.model))
                  return jsonEnd(400, { error: 'model is not a valid model name' });
                request.model = body.model;
              }
              if (body.effort !== undefined) {
                // The renderer checks the level against the agent's choices.
                if (typeof body.effort !== 'string' || !/^[a-z]{1,20}$/.test(body.effort))
                  return jsonEnd(400, { error: 'effort is not a valid reasoning level' });
                request.effort = body.effort;
              }
              createTask(request)
                .then((r) => jsonEnd(201, { taskId: r.taskId }))
                .catch((err) => jsonEnd(500, { error: String(err) }));
            })
            .catch(() => jsonEnd(400, { error: 'bad request' }));
          return;
        }

        return jsonEnd(405, { error: 'method not allowed' });
      }

      // --- Project chat (paired) ---
      // A message for a project's Project chat. It reaches only Project chat and
      // follows the desktop's rules for it: never over a draft, held while it
      // works, kept in its outbox while it does not run.
      if (url.pathname === '/api/mobile/project-chat') {
        if (tokenClass !== 'paired') return jsonEnd(403, { error: 'pairing required' });
        if (req.method !== 'POST') return jsonEnd(405, { error: 'method not allowed' });
        const send = opts.sendToProjectChatFromMobile;
        if (!send) return jsonEnd(503, { error: 'Project chat unavailable' });
        readJsonBody(req)
          .then((body) => {
            const projectId = body.projectId;
            if (
              typeof projectId !== 'string' ||
              !projectId ||
              projectId.length > 200 ||
              projectId === '__proto__' ||
              projectId === 'constructor' ||
              projectId === 'prototype'
            )
              return jsonEnd(400, { error: 'projectId must be a project id' });
            const text = projectChatMessage(body.text);
            if (typeof text !== 'string') return jsonEnd(400, text);
            send({ projectId, text })
              .then((result) => jsonEnd(200, projectChatSendResult(result)))
              .catch((err) =>
                jsonEnd(500, { error: err instanceof Error ? err.message : String(err) }),
              );
          })
          .catch(() => jsonEnd(400, { error: 'bad request' }));
        return;
      }

      // --- Task diff (read: mobile + paired) ---
      // The same changes the desktop's diff view shows. Read-only, like notes:
      // the view-only token already streams the terminals that made them.
      const diffMatch = url.pathname.match(/^\/api\/mobile\/tasks\/([^/]+)\/diff$/);
      if (diffMatch) {
        if (tokenClass !== 'mobile' && tokenClass !== 'paired')
          return jsonEnd(403, { error: 'forbidden' });
        if (req.method !== 'GET') return jsonEnd(405, { error: 'method not allowed' });
        const getTaskDiff = opts.getTaskDiff;
        if (!getTaskDiff) return jsonEnd(503, { error: 'diff unavailable' });
        let taskId: string;
        try {
          taskId = decodeURIComponent(diffMatch[1]);
        } catch {
          return jsonEnd(400, { error: 'invalid task id' });
        }
        if (taskId === '__proto__' || taskId === 'constructor' || taskId === 'prototype') {
          return jsonEnd(400, { error: 'invalid task id' });
        }
        getTaskDiff(taskId)
          .then((diff) => jsonEnd(200, diff))
          .catch((err) => jsonEnd(500, { error: String(err) }));
        return;
      }

      // --- Task images (read: mobile + paired) ---
      // Screenshots and generated images: the folder's newest (`images`), or one
      // the chat links to or the diff changed (`image`). Read-only like the diff,
      // and confined to the task folder.
      const imageMatch = url.pathname.match(/^\/api\/mobile\/tasks\/([^/]+)\/(image|images)$/);
      if (imageMatch) {
        if (tokenClass !== 'mobile' && tokenClass !== 'paired')
          return jsonEnd(403, { error: 'forbidden' });
        if (req.method !== 'GET') return jsonEnd(405, { error: 'method not allowed' });
        const { getTaskImage, listTaskImages } = opts;
        if (!getTaskImage || !listTaskImages) return jsonEnd(503, { error: 'images unavailable' });
        let taskId: string;
        try {
          taskId = decodeURIComponent(imageMatch[1]);
        } catch {
          return jsonEnd(400, { error: 'invalid task id' });
        }
        if (taskId === '__proto__' || taskId === 'constructor' || taskId === 'prototype') {
          return jsonEnd(400, { error: 'invalid task id' });
        }
        const reply = (pending: Promise<unknown>) =>
          pending
            .then((body) => jsonEnd(200, body))
            .catch((err: unknown) =>
              jsonEnd(400, { error: err instanceof Error ? err.message : String(err) }),
            );
        if (imageMatch[2] === 'images') {
          void reply(listTaskImages(taskId).then((images) => ({ images })));
          return;
        }
        const filePath = url.searchParams.get('path');
        if (!filePath || filePath.length > 4096 || filePath.includes('\0'))
          return jsonEnd(400, { error: 'invalid path' });
        void reply(getTaskImage(taskId, filePath).then((dataUrl) => ({ dataUrl })));
        return;
      }

      // --- Paired-mobile task file ---
      // A text file the chat links to. Unlike a diff or an image this can name any
      // source file, so it needs the paired token, not just the connection link.
      const fileMatch = url.pathname.match(/^\/api\/mobile\/tasks\/([^/]+)\/file$/);
      if (fileMatch) {
        if (tokenClass !== 'paired') return jsonEnd(403, { error: 'forbidden' });
        if (req.method !== 'GET') return jsonEnd(405, { error: 'method not allowed' });
        if (!opts.getTaskFile) return jsonEnd(503, { error: 'files unavailable' });
        let taskId: string;
        try {
          taskId = decodeURIComponent(fileMatch[1]);
        } catch {
          return jsonEnd(400, { error: 'invalid task id' });
        }
        if (taskId === '__proto__' || taskId === 'constructor' || taskId === 'prototype') {
          return jsonEnd(400, { error: 'invalid task id' });
        }
        const filePath = url.searchParams.get('path');
        if (!filePath || filePath.length > 4096 || filePath.includes('\0'))
          return jsonEnd(400, { error: 'invalid path' });
        void opts
          .getTaskFile(taskId, filePath)
          .then((file) => jsonEnd(200, file))
          .catch((err: unknown) =>
            jsonEnd(400, { error: err instanceof Error ? err.message : String(err) }),
          );
        return;
      }

      // --- Paired-mobile task close ---
      // Closing stops the task's agents and removes its worktree, so it needs
      // the paired token. Without `force` the desktop refuses when work would
      // be lost and answers 409 with its Close task dialog's warnings.
      const closeMatch = url.pathname.match(/^\/api\/mobile\/tasks\/([^/]+)\/close$/);
      if (closeMatch) {
        if (tokenClass !== 'paired') return jsonEnd(403, { error: 'forbidden' });
        if (req.method !== 'POST') return jsonEnd(405, { error: 'method not allowed' });
        const closeTask = opts.closeTaskFromMobile;
        if (!closeTask) return jsonEnd(503, { error: 'task close unavailable' });
        let taskId: string;
        try {
          taskId = decodeURIComponent(closeMatch[1]);
        } catch {
          return jsonEnd(400, { error: 'invalid task id' });
        }
        if (taskId === '__proto__' || taskId === 'constructor' || taskId === 'prototype') {
          return jsonEnd(400, { error: 'invalid task id' });
        }
        readJsonBody(req)
          .then((body) => {
            if (!stillPaired()) return jsonEnd(401, { error: 'Phone disconnected' });
            if (body.force !== undefined && typeof body.force !== 'boolean')
              return jsonEnd(400, { error: 'force must be a boolean' });
            closeTask(taskId, body.force === true)
              .then((result) =>
                result.closed
                  ? jsonEnd(200, { ok: true })
                  : jsonEnd(409, { error: 'closing would lose work', warnings: result.warnings }),
              )
              .catch((err) => jsonEnd(500, { error: String(err) }));
          })
          .catch(() => jsonEnd(400, { error: 'bad request' }));
        return;
      }

      // --- Task notes (read: mobile + paired; write: paired) ---
      // The notes textarea shown on the desktop task panel. The QR-code mobile
      // token may read notes; writing them (text that lands in the desktop UI
      // and can be sent to an agent as a prompt) needs the paired token, like
      // every other write.
      const notesMatch = url.pathname.match(/^\/api\/mobile\/notes\/([^/]+)$/);
      if (notesMatch) {
        if (tokenClass !== 'mobile' && tokenClass !== 'paired')
          return jsonEnd(403, { error: 'forbidden' });
        // decodeURIComponent throws URIError on a malformed escape (e.g. "%").
        // This handler has no outer try/catch, so an unguarded throw here would
        // take down the main process — reject with 400 instead.
        let taskId: string;
        try {
          taskId = decodeURIComponent(notesMatch[1]);
        } catch {
          return jsonEnd(400, { error: 'invalid task id' });
        }
        // Reject prototype-chain keys at the boundary. The renderer also guards
        // with Object.hasOwn, but blocking here keeps a mobile-token request
        // from ever reaching a setStore path with a dangerous key.
        if (taskId === '__proto__' || taskId === 'constructor' || taskId === 'prototype') {
          return jsonEnd(400, { error: 'invalid task id' });
        }

        if (req.method === 'GET') {
          if (!opts.getTaskNotes) return jsonEnd(503, { error: 'notes unavailable' });
          opts
            .getTaskNotes(taskId)
            .then((notes) => jsonEnd(200, { notes }))
            .catch((err) => jsonEnd(500, { error: String(err) }));
          return;
        }

        if (req.method === 'PUT') {
          if (tokenClass !== 'paired') return jsonEnd(403, { error: 'pairing required' });
          const setTaskNotes = opts.setTaskNotes;
          if (!setTaskNotes) return jsonEnd(503, { error: 'notes unavailable' });
          // Cap the body generously above MAX_NOTES_BYTES so the precise byte
          // check below is the effective limit (readJsonBody's 64 KB default
          // would otherwise reject valid large notes with a generic "Body too
          // large"). The 2x headroom covers JSON escaping of quotes/newlines in
          // a full-size note; the exact limit is enforced on the decoded string.
          readJsonBody(req, MAX_NOTES_BYTES * 2 + 4096)
            .then((body) => {
              if (!stillPaired()) return jsonEnd(401, { error: 'Phone disconnected' });
              if (typeof body.notes !== 'string')
                return jsonEnd(400, { error: 'notes must be a string' });
              if (Buffer.byteLength(body.notes, 'utf8') > MAX_NOTES_BYTES)
                return jsonEnd(400, { error: `notes must be ${MAX_NOTES_BYTES} bytes or fewer` });
              setTaskNotes(taskId, body.notes)
                .then(() => jsonEnd(200, { ok: true }))
                .catch((err) => jsonEnd(500, { error: String(err) }));
            })
            .catch(() => jsonEnd(400, { error: 'bad request' }));
          return;
        }

        return jsonEnd(405, { error: 'method not allowed' });
      }

      // --- Merge readiness (read: mobile + paired) ---
      // Read-only, so it follows diff/notes. Phones render these checks verbatim
      // before merging; the merge itself is the paired-only write below.
      const readinessMatch = url.pathname.match(/^\/api\/mobile\/tasks\/([^/]+)\/readiness$/);
      if (readinessMatch) {
        if (tokenClass !== 'mobile' && tokenClass !== 'paired')
          return jsonEnd(403, { error: 'forbidden' });
        if (req.method !== 'GET') return jsonEnd(405, { error: 'method not allowed' });
        const getMergeReadiness = opts.getMergeReadiness;
        if (!getMergeReadiness) return jsonEnd(503, { error: 'readiness unavailable' });
        let taskId: string;
        try {
          taskId = decodeURIComponent(readinessMatch[1]);
        } catch {
          return jsonEnd(400, { error: 'invalid task id' });
        }
        if (taskId === '__proto__' || taskId === 'constructor' || taskId === 'prototype') {
          return jsonEnd(400, { error: 'invalid task id' });
        }
        getMergeReadiness(taskId)
          .then((result) => jsonEnd(200, result))
          .catch((err) => jsonEnd(500, { error: String(err) }));
        return;
      }

      // --- Paired-mobile task merge ---
      // Merging runs real git against the base branch, so it needs the paired
      // token. `cleanup` is opt-in and defaults off, so a tap never deletes a
      // worktree or branch the way the desktop checkbox explicitly allows.
      const mergeMatch = url.pathname.match(/^\/api\/mobile\/tasks\/([^/]+)\/merge$/);
      if (mergeMatch) {
        if (tokenClass !== 'paired') return jsonEnd(403, { error: 'forbidden' });
        if (req.method !== 'POST') return jsonEnd(405, { error: 'method not allowed' });
        const mergeTaskFromMobile = opts.mergeTaskFromMobile;
        if (!mergeTaskFromMobile) return jsonEnd(503, { error: 'task merge unavailable' });
        let taskId: string;
        try {
          taskId = decodeURIComponent(mergeMatch[1]);
        } catch {
          return jsonEnd(400, { error: 'invalid task id' });
        }
        if (taskId === '__proto__' || taskId === 'constructor' || taskId === 'prototype') {
          return jsonEnd(400, { error: 'invalid task id' });
        }
        readJsonBody(req)
          .then((body) => {
            if (!stillPaired()) return jsonEnd(401, { error: 'Phone disconnected' });
            if (body.squash !== undefined && typeof body.squash !== 'boolean')
              return jsonEnd(400, { error: 'squash must be a boolean' });
            if (body.cleanup !== undefined && typeof body.cleanup !== 'boolean')
              return jsonEnd(400, { error: 'cleanup must be a boolean' });
            if (body.setAside !== undefined && typeof body.setAside !== 'boolean')
              return jsonEnd(400, { error: 'setAside must be a boolean' });
            return mergeTaskFromMobile({
              taskId,
              squash: body.squash === true,
              cleanup: body.cleanup === true,
              setAside: body.setAside === true,
            }).then(
              ({ kept }) => jsonEnd(200, { ok: true, kept }),
              (err: unknown) => jsonEnd(500, { error: String(err) }),
            );
          })
          .catch(() => jsonEnd(400, { error: 'bad request' }));
        return;
      }

      // --- Paired-mobile Fix CI ---
      // GET builds the desktop's failed-checks prompt; POST sends the text the
      // phone showed back to the agent. The log tails are untrusted GitHub
      // content, so the user reads (and may edit) them before the agent does.
      const fixCiMatch = url.pathname.match(/^\/api\/mobile\/tasks\/([^/]+)\/fix-ci$/);
      if (fixCiMatch) {
        if (tokenClass !== 'paired') return jsonEnd(403, { error: 'forbidden' });
        if (req.method !== 'GET' && req.method !== 'POST')
          return jsonEnd(405, { error: 'method not allowed' });
        const getFixCiPrompt = opts.getFixCiPrompt;
        const sendFixCiPrompt = opts.sendFixCiPrompt;
        if (!getFixCiPrompt || !sendFixCiPrompt)
          return jsonEnd(503, { error: 'fix CI unavailable' });
        let taskId: string;
        try {
          taskId = decodeURIComponent(fixCiMatch[1]);
        } catch {
          return jsonEnd(400, { error: 'invalid task id' });
        }
        if (taskId === '__proto__' || taskId === 'constructor' || taskId === 'prototype') {
          return jsonEnd(400, { error: 'invalid task id' });
        }
        if (req.method === 'GET') {
          getFixCiPrompt(taskId)
            .then((prompt) => jsonEnd(200, { prompt }))
            .catch((err) => jsonEnd(500, { error: String(err) }));
          return;
        }
        readJsonBody(req, FIX_CI_MAX_BODY_BYTES)
          .then((body) => {
            if (!stillPaired()) return jsonEnd(401, { error: 'Phone disconnected' });
            if (
              typeof body.prompt !== 'string' ||
              !body.prompt.trim() ||
              body.prompt.length > FIX_CI_MAX_PROMPT_CHARS
            )
              return jsonEnd(400, { error: 'prompt must be a non-empty string' });
            return sendFixCiPrompt(taskId, body.prompt).then(
              () => jsonEnd(200, { ok: true }),
              (err: unknown) => jsonEnd(500, { error: String(err) }),
            );
          })
          .catch(() => jsonEnd(400, { error: 'bad request' }));
        return;
      }

      // --- Paired-mobile cloud handoff ---
      // GET says whether the task can continue on claude.ai, with the desktop's
      // default prompt; POST optionally pushes the branch, then starts the session
      // in a desktop terminal. Paired only: it pushes and launches a program.
      const cloudMatch = url.pathname.match(/^\/api\/mobile\/tasks\/([^/]+)\/cloud$/);
      if (cloudMatch) {
        if (tokenClass !== 'paired') return jsonEnd(403, { error: 'forbidden' });
        if (req.method !== 'GET' && req.method !== 'POST')
          return jsonEnd(405, { error: 'method not allowed' });
        const getCloudHandoff = opts.getCloudHandoff;
        const startCloudHandoff = opts.startCloudHandoff;
        if (!getCloudHandoff || !startCloudHandoff)
          return jsonEnd(503, { error: 'cloud handoff unavailable' });
        let taskId: string;
        try {
          taskId = decodeURIComponent(cloudMatch[1]);
        } catch {
          return jsonEnd(400, { error: 'invalid task id' });
        }
        if (taskId === '__proto__' || taskId === 'constructor' || taskId === 'prototype') {
          return jsonEnd(400, { error: 'invalid task id' });
        }
        if (req.method === 'GET') {
          getCloudHandoff(taskId)
            .then((result) => jsonEnd(200, result))
            .catch((err) => jsonEnd(500, { error: String(err) }));
          return;
        }
        readJsonBody(req)
          .then((body) => {
            if (!stillPaired()) return jsonEnd(401, { error: 'Phone disconnected' });
            if (
              typeof body.prompt !== 'string' ||
              !body.prompt.trim() ||
              body.prompt.length > CLOUD_MAX_PROMPT_CHARS
            )
              return jsonEnd(400, { error: 'prompt must be a non-empty string' });
            if (typeof body.push !== 'boolean')
              return jsonEnd(400, { error: 'push must be a boolean' });
            if (body.commit !== undefined && typeof body.commit !== 'boolean')
              return jsonEnd(400, { error: 'commit must be a boolean' });
            return startCloudHandoff({
              taskId,
              prompt: body.prompt,
              push: body.push,
              commit: body.commit === true,
            }).then(
              () => jsonEnd(200, { ok: true }),
              (err: unknown) => jsonEnd(500, { error: String(err) }),
            );
          })
          .catch(() => jsonEnd(400, { error: 'bad request' }));
        return;
      }

      // Coordinator agents reach their own tasks and canvases, never other agents' terminals.
      if (
        coordinatorAgent &&
        url.pathname !== '/api/tasks' &&
        url.pathname !== '/api/wait-signal' &&
        !url.pathname.startsWith('/api/tasks/')
      )
        return jsonEnd(403, { error: 'forbidden' });

      if (tokenClass === 'subtask') {
        const allowed =
          req.method === 'POST' && /^\/api\/tasks\/[^/]+\/(?:done|land)$/.test(url.pathname);
        if (!allowed) {
          res.writeHead(403, { ...SECURITY_HEADERS, 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'forbidden' }));
          return;
        }
      }
      // Mobile / paired tokens: the REST surface here is read-only agent status.
      // (NOTE: these tokens are NOT read-only overall — the WebSocket lets them
      // type into agent PTYs; that is the intended "interact with your terminals"
      // feature. Pairing gates the *additional* ability to create new tasks,
      // handled above.) Paired tokens get the same read routes here. Coordinator
      // routes stay excluded; all of these tokens are reachable by anyone on the
      // local network.
      if (tokenClass === 'mobile' || tokenClass === 'paired') {
        const allowed =
          req.method === 'GET' &&
          (url.pathname === '/api/agents' || /^\/api\/agents\/[^/]+$/.test(url.pathname));
        if (!allowed) {
          res.writeHead(403, { ...SECURITY_HEADERS, 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'forbidden' }));
          return;
        }
      }

      if (url.pathname === '/api/agents' && req.method === 'GET') {
        const list = agentList();
        res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'application/json' });
        res.end(JSON.stringify(list));
        return;
      }

      const agentMatch = url.pathname.match(/^\/api\/agents\/([^/]+)$/);
      if (agentMatch && req.method === 'GET') {
        const agentId = agentMatch[1];
        const scrollback = getAgentScrollback(agentId);
        if (scrollback === null) {
          res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'agent not found' }));
          return;
        }
        const meta = getAgentMeta(agentId);
        const info = meta ? opts.getAgentStatus(agentId) : null;
        res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            agentId,
            scrollback,
            status: info?.status ?? 'exited',
            exitCode: info?.exitCode ?? null,
          }),
        );
        return;
      }

      // --- Coordinator task API routes ---
      const orch = opts.getCoordinator();
      const isCoordinatorRoute =
        url.pathname === '/api/tasks' ||
        url.pathname === '/api/wait-signal' ||
        url.pathname.startsWith('/api/tasks/');
      const disabledAgentRoute = () =>
        isCoordinatorRoute &&
        (tokenClass === 'coordinator' || tokenClass === 'subtask') &&
        !(req.method === 'POST' && /^\/api\/tasks\/[^/]+\/done$/.test(url.pathname)) &&
        opts.isOrchestrationEnabled?.() === false;
      if (disabledAgentRoute())
        return jsonEnd(403, {
          error: 'Agent orchestration is disabled in Settings > Orchestration.',
        });
      if (!orch && isCoordinatorRoute) {
        res.writeHead(503, { ...SECURITY_HEADERS, 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'coordinator not available' }));
        return;
      }
      if (orch) {
        const jsonReply = createJsonReply(res, SECURITY_HEADERS);
        const readBody = async () => {
          const body = await readCoordinatorBody(req, jsonReply);
          if (disabledAgentRoute()) {
            jsonReply(403, {
              error: 'Agent orchestration is disabled in Settings > Orchestration.',
            });
            throw new Error('Agent orchestration disabled while reading the request');
          }
          return body;
        };

        // Extract the coordinator ID from the header (set by MCP coordinator clients).
        // Only honor it if it is a registered coordinator — prevents a caller from
        // injecting an arbitrary ID to scope against another coordinator's tasks.
        const callerCoordinatorId = (() => {
          const h = req.headers['x-coordinator-id'];
          if (typeof h !== 'string' || !h) return undefined;
          return orch.isRegisteredCoordinator(h) ? h : undefined;
        })();

        // Coordinator-class tokens must include a valid X-Coordinator-Id so they can
        // only access their own tasks. Without it, a stolen coordinator token could
        // list and control all coordinators' tasks. This guard applies to ALL
        // coordinator routes including wait-signal.
        if (tokenClass === 'coordinator' && !callerCoordinatorId) {
          jsonReply(403, { error: 'X-Coordinator-Id header required for task routes' });
          return;
        }

        const requireTask = (taskId: string) =>
          requireOwnedTask(orch, taskId, callerCoordinatorId, jsonReply);

        const hasMatchingDoneToken = (taskId: string): boolean =>
          doneTokenMatches(req, orch.getTaskDoneToken(taskId));

        const taskIdMatch = url.pathname.match(/^\/api\/tasks\/([^/]+)(?:\/(.+))?$/);

        const routeCtx: CoordinatorRouteContext = {
          orch,
          tokenClass,
          callerCoordinatorId,
          jsonReply,
          readBody,
          requireTask,
          hasMatchingDoneToken,
          clientGone: abortOnClientClose(res),
        };

        const rootRoute = COORDINATOR_ROOT_ROUTES.find(
          (route) => route.pathname === url.pathname && route.method === req.method,
        );
        if (rootRoute) {
          rootRoute.handler(routeCtx);
          return;
        }

        if (taskIdMatch) {
          // A malformed escape (e.g. "%") throws URIError, which this handler
          // would not catch; agent tokens reach this route.
          let taskId: string;
          try {
            taskId = decodeURIComponent(taskIdMatch[1]);
          } catch {
            return jsonEnd(400, { error: 'invalid task id' });
          }
          const subpath = taskIdMatch[2] ?? null;
          const taskRoute = COORDINATOR_TASK_ROUTES.find(
            (route) => route.subpath === subpath && route.method === req.method,
          );
          if (taskRoute) {
            taskRoute.handler(routeCtx, taskId);
            return;
          }
        }
      }

      res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
      return;
    }

    // --- Static file serving for mobile SPA (async) ---
    const filePath = url.pathname === '/' ? '/index.html' : url.pathname;
    const fullPath = resolve(opts.staticDir, filePath.replace(/^\/+/, ''));
    const rel = relative(opts.staticDir, fullPath);
    if (rel.startsWith('..') || isAbsolute(rel)) {
      res.writeHead(400, SECURITY_HEADERS);
      res.end('Bad request');
      return;
    }

    const serveFile = (path: string, ct: string, cc: string) => {
      // Electron streams ASAR entries through cached temporary extractions, which
      // can disappear while the app is running. readFile reads the archive directly.
      readFile(path, (error, data) => {
        if (error) {
          warn('remote', 'Failed to read phone UI asset', { code: error.code });
          res.writeHead(500, {
            ...SECURITY_HEADERS,
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          res.end('Unable to load the phone app. Restart Parallel Code and try again.');
          return;
        }
        res.writeHead(200, {
          ...SECURITY_HEADERS,
          // The policy governs documents; assets only need to be served by one.
          ...(ct.startsWith('text/html')
            ? { 'Content-Security-Policy': buildRemoteCsp(req.headers.host) }
            : {}),
          'Content-Type': ct,
          'Cache-Control': cc,
        });
        res.end(data);
      });
    };

    if (!isFile(fullPath)) {
      const indexPath = join(opts.staticDir, 'index.html');
      // Only app routes fall back to the page. A missing asset, such as a hashed
      // bundle from before an update, must fail: HTML in its place breaks the import.
      if (!extname(fullPath) && existsSync(indexPath)) {
        serveFile(indexPath, 'text/html', 'no-cache');
        return;
      }
      res.writeHead(404, SECURITY_HEADERS);
      res.end('Not found');
      return;
    }

    const ext = extname(fullPath);
    const contentType = MIME[ext] ?? 'application/octet-stream';
    // HTML and the web manifest must revalidate so app/manifest changes reach
    // already-installed PWA clients. Icons live at stable (non-content-hashed)
    // URLs, so cache them briefly rather than immutably. Only Vite's hashed
    // JS/CSS bundles are safe to pin immutable for a year.
    let cacheControl: string;
    if (ext === '.html' || ext === '.webmanifest' || filePath === '/sw.js') {
      cacheControl = 'no-cache';
    } else if (ext === '.png' || ext === '.svg' || ext === '.ico') {
      cacheControl = 'public, max-age=86400';
    } else {
      cacheControl = 'public, max-age=31536000, immutable';
    }
    serveFile(fullPath, contentType, cacheControl);
  });

  // --- WebSocket server ---
  const wss = new WebSocketServer({
    server,
    maxPayload: 64 * 1024,
    verifyClient: (info, cb) => {
      if (!isBrowserOriginAllowed(info.req.headers)) {
        cb(false, 403, 'Forbidden origin');
        return;
      }
      if (wss.clients.size >= 10) {
        cb(false, 429, 'Too many connections');
        return;
      }
      // Also accept token in URL query for backward compatibility, but
      // the preferred flow is first-message auth (avoids token in URL).
      cb(true);
    },
  });

  const clientSubs = new WeakMap<WebSocket, Map<string, (data: string) => void>>();
  // The agents each client asked to stream; unlike clientSubs, this outlives the PTY.
  const clientWants = new WeakMap<WebSocket, Set<string>>();
  // Which phone currently sizes each agent's PTY (see ViewSizeCommand).
  const viewSizeOwners = new Map<string, WebSocket>();
  const authenticatedClients = new Set<WebSocket>();
  const clientTokenTypes = new Map<WebSocket, 'coordinator' | 'mobile' | 'paired'>();
  /** Credential hash of each paired phone's socket, so revoking one phone closes only its sockets. */
  const clientPairedHashes = new Map<WebSocket, Buffer>();
  const pendingSubmissions = new Map<string, ReturnType<typeof setTimeout>>();
  const authTimers = new WeakMap<WebSocket, ReturnType<typeof setTimeout>>();
  const clientChats = new WeakMap<WebSocket, ReturnType<typeof createChatSubscriptions>>();
  // A phone on a slow link cannot drain a full conversation every frame interval;
  // past this backlog, chat frames wait rather than pile up in the send buffer.
  const SOCKET_BACKLOG_BYTES = 1024 * 1024;
  const MAX_AGENT_SUBSCRIPTIONS = 256;

  /** The project whose Project chat runs as this chat, if any. */
  function projectOfChat(agentId: string): string | undefined {
    const chat = opts.chats?.list().find((candidate) => candidate.agentId === agentId);
    return chat && projectOfProjectChat(chat.taskId);
  }

  /**
   * A message sent to Project chat like one to any other chat, as the Android app
   * does, follows the desktop's rules for it all the same. That app shows nothing
   * of what waits, so a message that would have to wait is refused with the reason.
   */
  async function sendChatToProjectChat(projectId: string, value: unknown): Promise<void> {
    const send = opts.sendToProjectChatFromMobile;
    if (!send) throw new Error('Project chat unavailable');
    const text = projectChatMessage(value);
    if (typeof text !== 'string') throw new Error(text.error);
    await send({ projectId, text, onlyNow: true });
  }

  /**
   * Stream an agent's terminal to a phone, starting from its rendered snapshot.
   * Also runs again when the agent's PTY respawns under the same ID (switching
   * a task back from chat to terminal), since the old PTY's subscribers die with it.
   */
  function streamAgent(ws: WebSocket, agentId: string): void {
    const subs = clientSubs.get(ws);
    const sendScrollback = (data: string, cols: number, rows: number) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      ws.send(
        JSON.stringify({
          type: 'scrollback',
          agentId,
          data,
          cols,
          rows,
        } satisfies ServerMessage),
      );
    };
    const sendRawScrollback = () => {
      const scrollback = getAgentScrollback(agentId);
      if (scrollback) sendScrollback(scrollback, getAgentCols(agentId), getAgentRows(agentId));
    };
    const cb = (encoded: string) => {
      if (ws.readyState === WebSocket.OPEN) {
        if (ws.bufferedAmount > SOCKET_BACKLOG_BYTES) {
          // Terminal chunks cannot be skipped safely. Release the queued bytes;
          // the phone reconnects and resets its terminal from scrollback replay.
          ws.terminate();
          return;
        }
        ws.send(
          JSON.stringify({
            type: 'output',
            agentId,
            data: encoded,
          } satisfies ServerMessage),
        );
      }
    };
    // Phones get the rendered screen and history; a live agent's raw
    // replay can be nothing but repaints of its last screen.
    const subscriber = subscribeToAgentRendered(
      agentId,
      (snapshot) => {
        if (snapshot) sendScrollback(snapshot.data, snapshot.cols, snapshot.rows);
        else sendRawScrollback();
      },
      {
        onOutput: cb,
        onResize: (cols, rows) => {
          if (ws.readyState !== WebSocket.OPEN) return;
          ws.send(
            JSON.stringify({ type: 'terminal-size', agentId, cols, rows } satisfies ServerMessage),
          );
        },
      },
    );
    if (subscriber) {
      subs?.set(agentId, subscriber);
    } else {
      // Not a live PTY session: replay what is left, as before.
      sendRawScrollback();
      if (subscribeToAgent(agentId, cb)) subs?.set(agentId, cb);
    }
  }

  function broadcast(msg: ServerMessage): void {
    const json = JSON.stringify(msg);
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN && authenticatedClients.has(client)) {
        client.send(json);
      }
    }
  }

  // Baseline existing tasks so enabling remote access does not replay old requests.
  push.snapshot(agentList());
  const publishAgents = () => {
    const list = agentList();
    push.snapshot(list);
    broadcast({ type: 'agents', list });
  };
  const unsubSpawn = onPtyEvent('spawn', (agentId, data) => {
    publishAgents();
    if ((data as { reattached?: boolean } | undefined)?.reattached) return;
    // A new PTY under a known ID (a task switched back from chat to terminal)
    // starts with no subscribers, and the phone still believes it is streaming.
    for (const client of wss.clients) {
      if (!clientWants.get(client)?.has(agentId)) continue;
      const stale = clientSubs.get(client)?.get(agentId);
      if (stale) unsubscribeFromAgent(agentId, stale);
      clientSubs.get(client)?.delete(agentId);
      streamAgent(client, agentId);
    }
  });

  const unsubChats =
    opts.chats?.onChange(() => {
      publishAgents();
      for (const client of wss.clients) clientChats.get(client)?.rebind();
    }) ?? (() => {});

  const unsubListChanged = onPtyEvent('list-changed', publishAgents);

  const unsubExit = onPtyEvent('exit', (agentId, data) => {
    canvasAgents.delete(agentId);
    const { exitCode } = (data ?? {}) as { exitCode?: number };
    broadcast({ type: 'status', agentId, status: 'exited', exitCode: exitCode ?? null });
    // Clean stale subscription entries from all connected clients
    for (const client of wss.clients) {
      clientSubs.get(client)?.delete(agentId);
    }
    setTimeout(() => {
      publishAgents();
    }, 100);
  });

  // A phone that leaves Wi-Fi sends no close frame, so without pings its socket
  // (and any PTY size it owns) would linger until TCP gives up, which for an
  // idle agent can be never. A socket that misses one ping is terminated, which
  // runs the close handler and hands view sizes back to the desktop.
  const awaitingPong = new WeakSet<WebSocket>();
  const heartbeat = setInterval(() => {
    for (const client of wss.clients) {
      if (awaitingPong.has(client)) {
        client.terminate();
        continue;
      }
      awaitingPong.add(client);
      client.ping();
    }
  }, opts.heartbeatMs ?? 30_000);
  heartbeat.unref();

  wss.on('connection', (ws, req) => {
    clientSubs.set(ws, new Map());
    clientWants.set(ws, new Set());
    ws.on('pong', () => awaitingPong.delete(ws));
    // A malformed or oversized frame makes ws emit 'error' on the socket, then
    // close it; with no listener that would throw in the main process.
    ws.on('error', (err) => warn('remote', 'WebSocket client error', { err: err.message }));
    if (opts.chats)
      clientChats.set(
        ws,
        createChatSubscriptions(
          opts.chats,
          (message) => {
            if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
          },
          () => ws.bufferedAmount > SOCKET_BACKLOG_BYTES,
        ),
      );

    // Support legacy URL-based auth (verifyClient accepted all connections).
    // Only coordinator token grants WS access; subtask and mobile tokens are denied.
    if (classifyToken(req) === 'coordinator') {
      authenticatedClients.add(ws);
      clientTokenTypes.set(ws, 'coordinator');
      const list = agentList();
      ws.send(JSON.stringify({ type: 'agents', list } satisfies ServerMessage));
    } else {
      // Close unauthenticated connections after 5 seconds. Distinct code from
      // 4001: the phone treats 4001 as "my token is stale" and discards it,
      // which a slow network must not trigger.
      const authTimer = setTimeout(() => {
        if (authenticatedClients.has(ws)) return;
        ws.close(4002, 'Auth timeout');
        // A client that never answers the close frame would hold one of the ten
        // connection slots for ws's 30 s closing timeout.
        setTimeout(() => ws.terminate(), 1_000).unref();
      }, 5_000);
      authTimers.set(ws, authTimer);
    }

    ws.on('message', (raw) => {
      const msg = parseClientMessage(String(raw));
      if (!msg) return;

      // Handle first-message auth. Coordinator, mobile, and paired tokens
      // grant WS access (with different write rights, below); subtask tokens
      // are denied.
      if (msg.type === 'auth') {
        const tokenType = classifyCandidate(msg.token);
        if (tokenType === 'coordinator' || tokenType === 'mobile' || tokenType === 'paired') {
          authenticatedClients.add(ws);
          clientTokenTypes.set(ws, tokenType);
          if (tokenType === 'paired') {
            clientPairedHashes.set(ws, createHash('sha256').update(msg.token).digest());
          }
          const timer = authTimers.get(ws);
          if (timer) clearTimeout(timer);
          const list = agentList();
          ws.send(JSON.stringify({ type: 'agents', list } satisfies ServerMessage));
          ws.send(
            JSON.stringify({ type: 'addresses', ...networkBaseUrls() } satisfies ServerMessage),
          );
        } else {
          ws.close(4001, 'Unauthorized');
        }
        return;
      }

      // Reject messages from unauthenticated clients
      if (!authenticatedClients.has(ws)) {
        ws.close(4001, 'Unauthorized');
        return;
      }

      // Write rights by token class. The mobile token travels in a QR-code
      // URL over plain HTTP, so it is view-only: anything that can capture
      // that URL must not be able to type into a shell on this machine.
      // Typing (`input`) needs the paired token — the phone proved it can
      // read the pairing PIN off the desktop screen. Resize (desktop owns the
      // geometry) and kill stay coordinator-only.
      const tokenType = clientTokenTypes.get(ws);
      if (
        (msg.type === 'input' || msg.type === 'chat-action') &&
        tokenType !== 'coordinator' &&
        tokenType !== 'paired'
      ) {
        ws.close(4003, 'Pairing required');
        return;
      }
      // A viewing phone may size or scroll the terminal once paired: both change
      // what the desktop pane shows, and typing already needs the same trust.
      if (
        (msg.type === 'view-size' || msg.type === 'scroll') &&
        tokenType !== 'coordinator' &&
        tokenType !== 'paired'
      ) {
        ws.close(4003, 'Pairing required');
        return;
      }
      if ((msg.type === 'resize' || msg.type === 'kill') && tokenType !== 'coordinator') {
        ws.close(4003, 'Forbidden');
        return;
      }

      switch (msg.type) {
        case 'chat-subscribe':
          clientChats.get(ws)?.subscribe(msg.agentId);
          break;

        case 'chat-unsubscribe':
          clientChats.get(ws)?.unsubscribe(msg.agentId);
          break;

        case 'chat-action': {
          const reply = (ok: boolean, error?: string) => {
            if (ws.readyState !== WebSocket.OPEN) return;
            ws.send(
              JSON.stringify({
                type: 'input-result',
                requestId: msg.requestId,
                ok,
                error,
              } satisfies ServerMessage),
            );
          };
          if (!opts.chats) {
            reply(false, 'Chat is not available from this computer.');
            break;
          }
          // From a paired phone only: these count as the user's own words.
          const projectId =
            tokenType === 'paired' && msg.action === 'send'
              ? projectOfChat(msg.agentId)
              : undefined;
          (projectId
            ? sendChatToProjectChat(projectId, msg.params.text)
            : runRemoteChatAction(opts.chats, msg)
          ).then(
            () => reply(true),
            (error: unknown) =>
              reply(false, error instanceof Error ? error.message : String(error)),
          );
          break;
        }

        case 'input': {
          const reply = (ok: boolean, error?: string) => {
            if (msg.requestId && ws.readyState === WebSocket.OPEN) {
              ws.send(
                JSON.stringify({
                  type: 'input-result',
                  requestId: msg.requestId,
                  ok,
                  error,
                } satisfies ServerMessage),
              );
            }
          };
          // Only a message has a draft; a key press comes without `submit`.
          const unavailable = () =>
            reply(
              false,
              `This agent is no longer available.${msg.submit ? ' Your draft has been kept.' : ''}`,
            );
          if (pendingSubmissions.has(msg.agentId)) {
            reply(false, 'Another message is being submitted. Try again in a moment.');
            break;
          }
          const writeInput = (data: string) => {
            // Read first: an answer to a dialog has the agent working again once it is written.
            const inDialog = getAgentActivityEvidence(msg.agentId)?.activity === 'waiting';
            writeToAgent(msg.agentId, data);
            if (!inDialog) opts.onTerminalInput?.(msg.agentId, data);
          };
          const writeText = () => {
            try {
              writeInput(msg.data);
            } catch {
              unavailable();
              return;
            }
            if (!msg.submit) {
              reply(true);
              return;
            }
            // Let the TUI finish processing pasted text before submitting it.
            const delay = Math.min(500, Math.max(50, msg.data.split('\n').length * 15));
            pendingSubmissions.set(
              msg.agentId,
              setTimeout(() => {
                pendingSubmissions.delete(msg.agentId);
                try {
                  writeInput(String.fromCharCode(13));
                  reply(true);
                } catch {
                  reply(
                    false,
                    'Text reached the terminal, but submission failed. Check the terminal before retrying.',
                  );
                }
              }, delay),
            );
          };
          if (!msg.prefixKey) {
            writeText();
            break;
          }
          try {
            writeInput(msg.prefixKey);
          } catch {
            unavailable();
            break;
          }
          // Keep holding the agent across the gap: the prefix needs its own
          // terminal read to register as a keystroke, and another phone
          // submitting into the shell prompt it opens would run as a command.
          pendingSubmissions.set(
            msg.agentId,
            setTimeout(() => {
              pendingSubmissions.delete(msg.agentId);
              writeText();
            }, PREFIX_KEY_DELAY_MS),
          );
          break;
        }

        case 'resize':
          try {
            resizeAgent(msg.agentId, msg.cols, msg.rows);
          } catch {
            /* agent gone */
          }
          break;

        case 'view-size': {
          const size =
            msg.cols !== undefined && msg.rows !== undefined
              ? { cols: msg.cols, rows: msg.rows }
              : null;
          // The last phone to size an agent owns it; only the owner hands it back.
          if (!size && viewSizeOwners.get(msg.agentId) !== ws) break;
          try {
            setAgentRemoteSize(msg.agentId, size);
            if (size) viewSizeOwners.set(msg.agentId, ws);
            else viewSizeOwners.delete(msg.agentId);
          } catch {
            viewSizeOwners.delete(msg.agentId);
          }
          break;
        }

        case 'scroll':
          scrollAgent(msg.agentId, msg.lines, msg.col, msg.row);
          break;

        case 'kill':
          try {
            killAgent(msg.agentId);
          } catch {
            /* agent gone */
          }
          break;

        case 'subscribe': {
          const wants = clientWants.get(ws);
          // Wants outlive their agents, so cap them: a phone streams a handful of agents, and
          // any string is accepted as an id.
          if (!wants || (wants.size >= MAX_AGENT_SUBSCRIPTIONS && !wants.has(msg.agentId))) break;
          wants.add(msg.agentId);
          if (clientSubs.get(ws)?.has(msg.agentId)) break;
          streamAgent(ws, msg.agentId);
          break;
        }

        case 'unsubscribe': {
          clientWants.get(ws)?.delete(msg.agentId);
          const subs = clientSubs.get(ws);
          const cb = subs?.get(msg.agentId);
          if (cb) {
            unsubscribeFromAgent(msg.agentId, cb);
            subs?.delete(msg.agentId);
          }
          break;
        }
      }
    });

    ws.on('close', () => {
      for (const [agentId, owner] of viewSizeOwners) {
        if (owner !== ws) continue;
        viewSizeOwners.delete(agentId);
        try {
          setAgentRemoteSize(agentId, null);
        } catch {
          /* agent gone */
        }
      }
      authenticatedClients.delete(ws);
      clientTokenTypes.delete(ws);
      clientPairedHashes.delete(ws);
      const timer = authTimers.get(ws);
      if (timer) clearTimeout(timer);
      const subs = clientSubs.get(ws);
      if (subs) {
        for (const [agentId, cb] of subs) {
          unsubscribeFromAgent(agentId, cb);
        }
      }
      clientChats.get(ws)?.dispose();
    });
  });

  let bindHost = opts.host ?? '0.0.0.0';
  let rebinding: Promise<void> | undefined;

  // ws forwards HTTP server errors to itself before the HTTP startup listener
  // runs. Handle that event so a port collision can reject startup and let the
  // caller try the next port, instead of throwing and leaving startup pending.
  wss.on('error', (err) => {
    console.error('[remote] Server error:', err.message);
  });

  const primaryIp = ips.wifi ?? ips.tailscale ?? '127.0.0.1';
  // url embeds the mobileToken — a view-only credential (see the WS write
  // gate above), so it is safe to surface in the UI and the QR code.
  // Coordinator token never leaves the main process.
  const phoneUrl = () => `http://${primaryIp}:${opts.port}?token=${mobileToken}`;
  /** Re-detects IPs each call so newly connected interfaces (e.g. Tailscale) are picked up. */
  function networkBaseUrls(): Omit<AddressesMessage, 'type'> {
    const cur = getNetworkIps();
    // result.port, not opts.port: it holds the bound port when opts.port is 0.
    const base = (ip: string) => `http://${ip}:${result.port}`;
    return {
      wifi: cur.wifi && base(cur.wifi),
      tailscale: cur.tailscale && base(cur.tailscale),
      lan: cur.lan.map(base),
    };
  }

  const result: RemoteServer = {
    unregisterCanvasAgent: (agentId) => {
      canvasAgents.delete(agentId);
    },
    registerCanvasAgent: (taskId, agentId, isActive, session) => {
      const existing = canvasAgents.get(agentId);
      if (
        existing?.taskId === taskId &&
        existing.session?.sessionInstanceId === session?.sessionInstanceId
      )
        return existing.token.toString();
      const secret = randomBytes(24).toString('base64url');
      canvasAgents.set(agentId, { taskId, token: Buffer.from(secret), isActive, session });
      return secret;
    },
    getSessionAgents: () =>
      [...canvasAgents].flatMap(([agentId, record]) =>
        record.session && canvasActive([agentId, record])
          ? [{ agentId, taskId: record.taskId, ...record.session }]
          : [],
      ),
    hasCanvasAgents: () => [...canvasAgents].some(canvasActive),
    coordinatorTokenFor,
    token,
    subtaskToken,
    get mobileToken() {
      return mobileToken;
    },
    port: opts.port,
    get bindHost() {
      return bindHost;
    },
    get listening() {
      return server.listening;
    },
    rebind: async (host) => {
      if (rebinding) await rebinding;
      if (bindHost === host) return;
      const previous = bindHost;
      // Keep the HTTP handler, credentials and WebSocket server when changing interfaces.
      rebinding = new Promise<void>((resolve, reject) => {
        // close() releases the listener at once but its callback waits for every socket,
        // including upgraded WebSockets, so drop them all and listen again immediately.
        for (const client of wss.clients) client.terminate();
        server.close();
        server.closeAllConnections();
        const listenOn = (target: string, done: (error?: Error) => void) => {
          const onListening = () => {
            server.off('error', onError);
            bindHost = target;
            done();
          };
          const onError = (error: Error) => {
            // listen() keeps its callback as a once('listening') handler after a failed
            // bind; drop ours so a fallback's success cannot resolve for the failed target.
            server.off('listening', onListening);
            done(error);
          };
          server.once('listening', onListening);
          server.once('error', onError);
          server.listen(result.port, target);
        };
        listenOn(host, (error) => {
          if (!error) return resolve();
          // The previous listener is already closed; get it back so the handle stays usable.
          listenOn(previous, (restoreError) => {
            if (!restoreError) return reject(error);
            // Nothing listens any more: release what stop() would, then hand back the failure.
            void result.stop().finally(() => reject(restoreError));
          });
        });
      });
      try {
        await rebinding;
      } finally {
        rebinding = undefined;
      }
    },
    get url() {
      return phoneUrl();
    },
    /** Re-detect network IPs so newly connected interfaces (e.g. Tailscale) are picked up. */
    get wifiUrl() {
      const { wifi } = networkBaseUrls();
      return wifi ? `${wifi}?token=${mobileToken}` : null;
    },
    get tailscaleUrl() {
      const { tailscale } = networkBaseUrls();
      return tailscale ? `${tailscale}?token=${mobileToken}` : null;
    },
    connectedClients: () => authenticatedClients.size,
    shownAgentIds: () =>
      [...authenticatedClients].flatMap((ws) => [
        ...(clientWants.get(ws) ?? []),
        ...(clientChats.get(ws)?.agentIds() ?? []),
      ]),
    generatePairingPin,
    enableRememberedDevices,
    forgetRememberedDevices: disconnectPhones,
    listPairedDevices,
    revokePairedDevice,
    stop: (forgetDevices = false) => {
      if (forgetDevices) revokePairedDevices();
      // server.close() drains pending HTTP bodies. They must not mint new
      // credentials after explicit disconnect has revoked remembered phones.
      stopping = true;
      push.stop();
      pairing = null;
      return new Promise<void>((resolve) => {
        for (const timer of pendingSubmissions.values()) clearTimeout(timer);
        pendingSubmissions.clear();
        unsubSpawn();
        unsubExit();
        unsubListChanged();
        unsubChats();
        clearInterval(heartbeat);
        for (const client of wss.clients) client.close();
        wss.close();
        const timeout = setTimeout(() => resolve(), 5_000);
        server.close(() => {
          clearTimeout(timeout);
          resolve();
        });
      });
    },
  };

  return new Promise<RemoteServer>((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      push.stop();
      unsubSpawn();
      unsubExit();
      unsubListChanged();
      unsubChats();
      clearInterval(heartbeat);
      wss.close();
      reject(toFriendlyListenError(err, opts.port));
    };
    server.once('error', onError);
    server.listen(opts.port, bindHost, () => {
      server.removeListener('error', onError);
      // Capture the actual bound port (important when opts.port === 0)
      const addr = server.address();
      if (addr && typeof addr === 'object') result.port = addr.port;
      resolve(result);
    });
  });
}
