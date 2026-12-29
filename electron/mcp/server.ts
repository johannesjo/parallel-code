#!/usr/bin/env node
// MCP server entry point — standalone Node.js script.
// Speaks MCP over stdio to Claude Code, delegates to the Electron app via HTTP.

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import fs from 'node:fs';
import { MCPClient } from './client.js';
import { parseMindMapUpdate } from '../shared/mindmap.js';
import { parseReasoningUpdate } from '../shared/reasoning-feed.js';
import { parseCanvasRequest } from '../shared/canvas-view.js';
import { parseAgentTourPayload } from '../shared/agent-tour.js';
import { parseConfidencePayload } from '../shared/task-confidence.js';
import { parseCardPublishRequest } from '../shared/card-publish.js';
import { parseCardConfigChange } from '../shared/card-config.js';
import { parsePrDraft } from '../shared/pr-draft.js';
import { parseFinishItems } from '../shared/finish-items.js';
import {
  parseMemoryProposal,
  parseMemoryReadInput,
  selectMemoryEntries,
} from '../shared/memory.js';
import { parseLibraryReadInput, parseLibrarySearchInput } from '../shared/library.js';
import { parseTaskSuggestionRequest } from '../shared/task-suggestion.js';
import { parseVisualizationOffer } from '../shared/visualization.js';
import { parseFinishRequest } from '../shared/finish-request.js';
import { parseDecisionFlag } from '../shared/project-chat-decision.js';
import { parseScheduleProposal } from '../shared/schedule-proposal.js';
import { isGitHubAgentTaskId, parseGitHubList } from '../shared/github-list.js';
import {
  LEGACY_WAIT_DEFAULT_MS,
  LEGACY_WAIT_MAX_MS,
  selectTools,
  serverInstructions,
} from './mcp-tool-list.js';
import { validateBranchName } from './validation.js';
import { formatDiffForTool } from './diff-format.js';
import type { LandSelfInput } from './types.js';
import type { SessionCapabilities, SessionProfile } from '../shared/delegation-types.js';
import { parseSignalDoneInput } from '../shared/completion-report.js';
import { toolOutputSchemas } from './tool-output-schemas.js';
import { CONSULT_TOOLS, isConsultTool } from './consult-tools.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function structuredResult(name: string, result: unknown): Record<string, unknown> {
  if (name === 'list_tasks') {
    if (!Array.isArray(result)) throw new Error('list_tasks returned an unexpected response.');
    return { tasks: result };
  }
  if (!isRecord(result)) throw new Error(`${name} returned an unexpected response.`);
  return result;
}

function formatToolResult(name: string, result: unknown, legacyDone = false) {
  if (name === 'signal_done') {
    if (
      !result ||
      typeof result !== 'object' ||
      !('ok' in result) ||
      result.ok !== true ||
      !('completion' in result) ||
      !result.completion
    )
      throw new Error('Completion signal was rejected.');
  }
  // Validate before building content: JSON.stringify(undefined) is not a valid text value.
  const structuredContent = name in toolOutputSchemas ? structuredResult(name, result) : undefined;
  return {
    content: [
      {
        type: 'text' as const,
        text: legacyDone
          ? 'Done signal sent. The coordinator has been notified.'
          : JSON.stringify(result, null, 2),
      },
    ],
    ...(structuredContent ? { structuredContent } : {}),
  };
}

function toolError(text: string) {
  return { content: [{ type: 'text' as const, text }], isError: true };
}

function requireTaskId(p: Record<string, unknown>): string {
  if (typeof p.taskId !== 'string' || !p.taskId.trim())
    throw new Error('taskId must be a non-empty string');
  return p.taskId;
}

/** Defaults and caps a legacy wait; see LEGACY_WAIT_DEFAULT_MS for why the ceiling exists. */
function legacyWaitTimeout(p: Record<string, unknown>): number {
  const timeout = p.timeoutMs;
  if (timeout === undefined) return LEGACY_WAIT_DEFAULT_MS;
  if (typeof timeout !== 'number' || !Number.isFinite(timeout) || timeout <= 0)
    throw new Error('timeoutMs must be a positive finite number.');
  return Math.min(timeout, LEGACY_WAIT_MAX_MS);
}

export interface MCPToolHandlerContext {
  client: MCPClient;
  taskId: string;
  coordinatorId: string;
  canvasOnly?: boolean;
  sessionCapabilities?: SessionCapabilities;
  /** Launched with --consult-tools: the user turned consults on for this session. */
  consultTools?: boolean;
  /** Aborted when the MCP client cancels this tool call. */
  signal?: AbortSignal;
}

export async function handleMCPToolCall(
  {
    client,
    taskId,
    coordinatorId,
    canvasOnly,
    sessionCapabilities,
    consultTools,
    signal,
  }: MCPToolHandlerContext,
  name: string,
  params: unknown,
) {
  // Outside selectTools: consults depend on a user setting, not on the session's role.
  if (isConsultTool(name)) {
    if (!consultTools || !taskId)
      return toolError(`Error: '${name}' is not available to this session.`);
    return handleConsultTool(client, taskId, name, params, signal);
  }
  const canvasTool = [
    'mindmap_read',
    'mindmap_update',
    'reasoning_read',
    'reasoning_update',
    'canvas_open',
    'tour_publish',
    'confidence_publish',
    'card_list',
    'card_publish',
    'card_config_read',
    'card_config_save',
    'card_config_remove',
    'pr_draft_publish',
    'finish_items_publish',
    'github_list_publish',
    'suggest_task',
    'withdraw_task_suggestion',
    'visualization_save',
    'request_finish',
    'flag_decision',
    'schedule_propose',
    'memory_read',
    'memory_propose',
    'library_search',
    'library_read',
  ].includes(name);
  if (
    sessionCapabilities &&
    !selectTools(taskId, coordinatorId, false, sessionCapabilities).some(
      (tool) => tool.name === name,
    )
  )
    return {
      content: [{ type: 'text', text: `Error: '${name}' is not available to this session.` }],
      isError: true,
    };
  if (name === 'github_list_publish' && !isGitHubAgentTaskId(taskId))
    return toolError(`Error: only the GitHub page's agent can publish GitHub lists.`);
  // Legacy launches enforce exactly what selectTools advertises.
  if (
    !sessionCapabilities &&
    !selectTools(taskId, coordinatorId, canvasOnly).some((tool) => tool.name === name)
  )
    return toolError(
      canvasOnly
        ? `Error: '${name}' is not available to canvas sessions.`
        : canvasTool && !taskId && !coordinatorId
          ? `Error: '${name}' requires a task-scoped MCP session.`
          : taskId && !coordinatorId
            ? `Error: '${name}' is not available to sub-tasks. Only land_self, signal_done and canvas tools are permitted.`
            : `Error: '${name}' is not available to this session.`,
    );

  try {
    if (sessionCapabilities && !canvasTool) {
      if (params !== undefined && (!params || typeof params !== 'object' || Array.isArray(params)))
        throw new Error('Tool arguments must be an object.');
      const scopedParams: Record<string, unknown> =
        name === 'signal_done'
          ? { ...parseSignalDoneInput(params) }
          : { ...(params as Record<string, unknown> | undefined) };
      if (['wait_for_idle', 'wait_for_signal_done', 'wait_for_agent_prompt'].includes(name)) {
        const timeout = scopedParams.timeoutMs;
        if (
          timeout !== undefined &&
          (typeof timeout !== 'number' || !Number.isFinite(timeout) || timeout <= 0)
        )
          throw new Error('timeoutMs must be a positive finite number.');
        scopedParams.timeoutMs = Math.min(typeof timeout === 'number' ? timeout : 30000, 60000);
      }
      const result = await client.callSessionTool(name, scopedParams, signal);
      return formatToolResult(name, result);
    }
    // MCP tools/call may omit `arguments`; canvas parsers validate their own payloads.
    if (!canvasTool && params !== undefined && !isRecord(params))
      throw new Error('Tool arguments must be an object.');
    const p: Record<string, unknown> = isRecord(params) ? params : {};
    switch (name) {
      case 'reasoning_read':
      case 'reasoning_update': {
        const id = taskId || coordinatorId;
        if (!id) throw new Error('A task-scoped MCP session is required.');
        const result =
          name === 'reasoning_read'
            ? await client.readReasoning(id)
            : await client.updateReasoning(id, parseReasoningUpdate(params));
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      }
      case 'canvas_open': {
        const id = taskId || coordinatorId;
        if (!id) throw new Error('A task-scoped MCP session is required.');
        const result = await client.openCanvas(id, parseCanvasRequest(params));
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      }
      case 'tour_publish': {
        const id = taskId || coordinatorId;
        if (!id) throw new Error('A task-scoped MCP session is required.');
        const result = await client.publishTour(id, parseAgentTourPayload(params));
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      }
      case 'confidence_publish': {
        const id = taskId || coordinatorId;
        if (!id) throw new Error('A task-scoped MCP session is required.');
        const result = await client.publishConfidence(id, parseConfidencePayload(params));
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      }
      case 'card_list': {
        const id = taskId || coordinatorId;
        if (!id) throw new Error('A task-scoped MCP session is required.');
        const result = await client.listCards(id);
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      }
      case 'card_config_read': {
        const id = taskId || coordinatorId;
        if (!id) throw new Error('A task-scoped MCP session is required.');
        const result = await client.readCardConfig(id);
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      }
      case 'card_config_save':
      case 'card_config_remove': {
        const id = taskId || coordinatorId;
        if (!id) throw new Error('A task-scoped MCP session is required.');
        const action = name === 'card_config_save' ? 'save' : 'remove';
        const result = await client.changeCardConfig(id, parseCardConfigChange({ ...p, action }));
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      }
      case 'card_publish': {
        const id = taskId || coordinatorId;
        if (!id) throw new Error('A task-scoped MCP session is required.');
        const request = parseCardPublishRequest(params);
        // The app checks the values against the card, the Confidence card's classic payload included.
        const result = await client.publishCard(id, request);
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      }
      case 'pr_draft_publish': {
        if (!taskId) throw new Error('A task-scoped MCP session is required.');
        const result = await client.publishPrDraft(taskId, parsePrDraft(params));
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      }
      case 'finish_items_publish': {
        if (!taskId) throw new Error('A task-scoped MCP session is required.');
        const result = await client.publishFinishItems(taskId, parseFinishItems(params));
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      }
      case 'github_list_publish': {
        const id = taskId || coordinatorId;
        if (!id) throw new Error('A task-scoped MCP session is required.');
        const result = await client.publishGitHubList(id, parseGitHubList(params).list);
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      }
      case 'suggest_task':
      case 'withdraw_task_suggestion': {
        if (!taskId) throw new Error('A task-scoped MCP session is required.');
        const request = parseTaskSuggestionRequest({
          ...p,
          action: name === 'suggest_task' ? 'suggest' : 'withdraw',
        });
        const result = await client.changeTaskSuggestions(taskId, request);
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      }
      case 'visualization_save': {
        if (!taskId) throw new Error('A task-scoped MCP session is required.');
        const result = await client.offerVisualization(taskId, parseVisualizationOffer(p));
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      }
      case 'request_finish': {
        if (!taskId) throw new Error('A task-scoped MCP session is required.');
        const result = await client.requestFinish(taskId, parseFinishRequest(params));
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      }
      case 'flag_decision': {
        if (!taskId) throw new Error('A task-scoped MCP session is required.');
        const result = await client.flagDecision(taskId, parseDecisionFlag(params));
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      }
      case 'schedule_propose': {
        if (!taskId) throw new Error('A task-scoped MCP session is required.');
        const result = await client.proposeSchedule(taskId, parseScheduleProposal(params));
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      }
      case 'memory_read': {
        if (!taskId) throw new Error('A task-scoped MCP session is required.');
        const { ids } = parseMemoryReadInput(params);
        const result = await client.readMemory(taskId);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(selectMemoryEntries(result.entries, ids), null, 2),
            },
          ],
        };
      }
      case 'memory_propose': {
        if (!taskId) throw new Error('A task-scoped MCP session is required.');
        const result = await client.proposeMemory(taskId, parseMemoryProposal(params));
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      }
      case 'library_search':
      case 'library_read': {
        if (!taskId) throw new Error('A task-scoped MCP session is required.');
        const result =
          name === 'library_search'
            ? await client.searchLibrary(taskId, parseLibrarySearchInput(params))
            : await client.readLibrary(taskId, parseLibraryReadInput(params).id);
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      }
      case 'mindmap_read':
      case 'mindmap_update': {
        const id = taskId || coordinatorId;
        if (!id) throw new Error('A task-scoped MCP session is required.');
        const result =
          name === 'mindmap_read'
            ? await client.readMindMap(id)
            : await client.updateMindMap(id, parseMindMapUpdate(params));
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      }

      case 'create_task': {
        if (typeof p.prompt !== 'string' || !p.prompt.trim()) {
          return {
            content: [{ type: 'text', text: 'Error: prompt must be a non-empty string' }],
            isError: true,
          };
        }
        const rawBranch = p.baseBranch;
        const baseBranch =
          rawBranch !== undefined ? validateBranchName(rawBranch, 'baseBranch') : undefined;
        const result = await client.createTask({
          name: p.name as string,
          prompt: p.prompt,
          coordinatorTaskId: coordinatorId || undefined,
          baseBranch,
        });
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      }

      case 'list_tasks': {
        const tasks = await client.listTasks();
        return formatToolResult(name, tasks);
      }

      case 'get_task_status': {
        const result = await client.getTaskStatus(requireTaskId(p));
        return formatToolResult(name, result);
      }

      case 'send_prompt': {
        if (typeof p.taskId !== 'string' || !p.taskId.trim()) {
          return {
            content: [{ type: 'text', text: 'Error: taskId must be a non-empty string' }],
            isError: true,
          };
        }
        if (typeof p.prompt !== 'string' || !p.prompt.trim()) {
          return {
            content: [{ type: 'text', text: 'Error: prompt must be a non-empty string' }],
            isError: true,
          };
        }
        const result = await client.sendPrompt(p.taskId, p.prompt);
        return {
          content: [
            {
              type: 'text',
              text: result.queued
                ? 'Prompt queued. It will be sent after the current initial prompt, user hold, or open question clears.'
                : 'Prompt sent successfully.',
            },
          ],
        };
      }

      case 'wait_for_idle': {
        const result = await client.waitForIdle(requireTaskId(p), legacyWaitTimeout(p));
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      }

      case 'get_task_diff': {
        const result = await client.getTaskDiff(requireTaskId(p));
        return {
          content: [{ type: 'text', text: formatDiffForTool(result) }],
        };
      }

      case 'get_task_output': {
        const result = await client.getTaskOutput(requireTaskId(p));
        return {
          content: [
            { type: 'text', text: typeof result?.output === 'string' ? result.output : '' },
          ],
        };
      }

      case 'merge_task': {
        const result = await client.mergeTask(requireTaskId(p), {
          squash: p.squash as boolean | undefined,
          message: p.message as string | undefined,
          cleanup: p.cleanup as boolean | undefined,
          skipVerification: p.skipVerification as boolean | undefined,
        });
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      }

      case 'close_task': {
        await client.closeTask(requireTaskId(p));
        return { content: [{ type: 'text', text: 'Task closed successfully.' }] };
      }

      case 'wait_for_signal_done': {
        if (!coordinatorId) {
          return {
            content: [
              {
                type: 'text',
                text: 'Error: wait_for_signal_done is only available to coordinators (no --coordinator-id configured).',
              },
            ],
            isError: true,
          };
        }
        const result = await client.waitForSignalDone(coordinatorId, legacyWaitTimeout(p), signal);
        return formatToolResult(name, result);
      }

      case 'signal_done': {
        if (!taskId) {
          return {
            content: [
              {
                type: 'text',
                text: 'Error: signal_done is only available to sub-tasks (no --task-id configured).',
              },
            ],
            isError: true,
          };
        }
        const result = await client.signalDone(taskId, parseSignalDoneInput(params));
        return formatToolResult(name, result, true);
      }

      case 'land_self': {
        if (!taskId) {
          return {
            content: [
              {
                type: 'text',
                text: 'Error: land_self is only available to sub-tasks (no --task-id configured).',
              },
            ],
            isError: true,
          };
        }
        const result = await client.landSelf(taskId, p as unknown as LandSelfInput);
        return formatToolResult(name, result);
      }

      default:
        return {
          content: [{ type: 'text', text: `Unknown tool: ${name}` }],
          isError: true,
        };
    }
  } catch (err) {
    return {
      content: [
        { type: 'text', text: `Error: ${err instanceof Error ? err.message : String(err)}` },
      ],
      isError: true,
    };
  }
}

async function handleConsultTool(
  client: MCPClient,
  taskId: string,
  name: string,
  params: unknown,
  signal?: AbortSignal,
) {
  try {
    if (!params || typeof params !== 'object' || Array.isArray(params))
      throw new Error('Tool arguments must be an object.');
    const p = params as Record<string, unknown>;
    const body =
      name === 'consult'
        ? { action: 'start', agent: p.agent, question: p.question, requestId: p.requestId }
        : name === 'consult_result'
          ? { action: 'result', consultId: p.consultId, waitMs: p.waitMs }
          : { action: 'cancel', consultId: p.consultId };
    const result = await client.consult(taskId, body, signal);
    return { content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }] };
  } catch (error) {
    return toolError(`Error: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function parseArgs(argv: string[]): {
  url: string;
  taskId: string;
  coordinatorId: string;
  canvasOnly: boolean;
  consultTools: boolean;
  tokenFile: string;
  sessionCapabilities?: SessionCapabilities;
} {
  let profile: SessionProfile | undefined;
  let canCreate = false;
  let peers = false;
  let canvasOnly = false;
  let consultTools = false;
  let url = '';
  let tokenFile = ''; // set for Codex: its inline config cannot carry the token privately
  let taskId = ''; // set for sub-tasks: enables signal_done
  let coordinatorId = ''; // set for coordinator: sent as coordinatorTaskId in create_task
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--session-profile') {
      const value = argv[++i];
      if (
        value !== 'ordinary' &&
        value !== 'child-review' &&
        value !== 'child-automatic' &&
        value !== 'page'
      )
        throw new Error('Invalid --session-profile.');
      profile = value;
    } else if (argv[i] === '--allow-create') {
      canCreate = true;
    } else if (argv[i] === '--peer-tools') {
      peers = true;
    } else if (argv[i] === '--canvas-only') {
      canvasOnly = true;
    } else if (argv[i] === '--consult-tools') {
      consultTools = true;
    } else if (argv[i] === '--url' && argv[i + 1]) {
      url = argv[++i];
    } else if (argv[i] === '--task-id' && argv[i + 1]) {
      taskId = argv[++i];
    } else if (argv[i] === '--coordinator-id' && argv[i + 1]) {
      coordinatorId = argv[++i];
    } else if (argv[i] === '--token-file' && argv[i + 1]) {
      tokenFile = argv[++i];
    }
  }
  if (profile && (!taskId || coordinatorId || canvasOnly))
    throw new Error(
      'Session profiles require --task-id and cannot use coordinator or canvas-only mode.',
    );
  if (!profile && (canCreate || peers))
    throw new Error('Session capability flags require --session-profile.');
  return {
    url,
    taskId,
    coordinatorId,
    canvasOnly,
    consultTools,
    tokenFile,
    ...(profile ? { sessionCapabilities: { profile, canCreate, peers } } : {}),
  };
}

/** The token file is the app-written 0600 MCP config; an unreadable file yields no token. */
export function readTokenFile(file: string): string {
  try {
    const config = JSON.parse(fs.readFileSync(file, 'utf8')) as {
      mcpServers?: { 'parallel-code'?: { env?: { PARALLEL_CODE_MCP_TOKEN?: unknown } } };
    };
    const token = config?.mcpServers?.['parallel-code']?.env?.PARALLEL_CODE_MCP_TOKEN;
    if (typeof token === 'string') return token;
    console.error(`MCP token file ${file} has no PARALLEL_CODE_MCP_TOKEN entry.`);
    return '';
  } catch (error) {
    // The caller only sees the generic usage error; name the real cause here.
    console.error(`Could not read MCP token file ${file}:`, error);
    return '';
  }
}

async function main(): Promise<void> {
  const { url, taskId, coordinatorId, canvasOnly, consultTools, tokenFile, sessionCapabilities } =
    parseArgs(process.argv.slice(2));
  const token = tokenFile ? readTokenFile(tokenFile) : (process.env.PARALLEL_CODE_MCP_TOKEN ?? '');
  const doneToken = process.env.PARALLEL_CODE_MCP_DONE_TOKEN || undefined;

  if (!url || !token) {
    console.error(
      'Usage: node server.js --url <remote-server-url> [--task-id <taskId>] [--coordinator-id <coordinatorId>]\n' +
        'Token must be set via PARALLEL_CODE_MCP_TOKEN or --token-file <mcp-config.json>.',
    );
    process.exit(1);
  }

  // Reject coordinator/task IDs that contain HTTP header-unsafe characters.
  // The coordinator ID is forwarded as the X-Coordinator-Id header (a newline would allow
  // header injection into every outgoing request); the task ID is only URL-encoded into
  // paths, but is rejected too so both launch values stay consistent.
  if (coordinatorId && /[\r\n]/.test(coordinatorId)) {
    console.error('Invalid --coordinator-id: must not contain newline characters.');
    process.exit(1);
  }
  if (taskId && /[\r\n]/.test(taskId)) {
    console.error('Invalid --task-id: must not contain newline characters.');
    process.exit(1);
  }

  const client = new MCPClient(url, token, coordinatorId || undefined, doneToken);
  const server = new Server(
    { name: 'parallel-code', version: '1.0.0' },
    {
      capabilities: { tools: {} },
      instructions: serverInstructions({
        taskId,
        coordinatorId,
        canvasOnly,
        sessionCapabilities,
        consultTools,
      }),
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const tools = selectTools(taskId, coordinatorId, canvasOnly, sessionCapabilities);
    return { tools: consultTools && taskId ? [...tools, ...CONSULT_TOOLS] : tools };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const { name, arguments: params } = request.params;
    return handleMCPToolCall(
      {
        client,
        taskId,
        coordinatorId,
        canvasOnly,
        sessionCapabilities,
        consultTools,
        signal: extra.signal,
      },
      name,
      params,
    );
  });

  const transport = new StdioServerTransport();
  // The SDK listens for data and errors only. EOF must abort outstanding HTTP waits
  // before they can consume a result that no client is left to read.
  process.stdin.once('end', () => void server.close());
  await server.connect(transport);
}

if (process.env.NODE_ENV !== 'test') {
  main().catch((err) => {
    console.error('MCP server failed to start:', err);
    process.exit(1);
  });
}
