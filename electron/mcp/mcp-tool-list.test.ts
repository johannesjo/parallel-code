import { describe, expect, it } from 'vitest';
import { parseReasoningUpdate } from '../shared/reasoning-feed.js';
import { AGENT_TOUR_LIMITS } from '../shared/agent-tour.js';
import { TOUR_CARD_LIMITS, TOUR_TONES } from '../shared/understanding-limits.js';
import { acceptUpdate, emptyHistory } from '../shared/reasoning-state.js';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import type { JsonSchemaType } from '@modelcontextprotocol/sdk/validation/types.js';
import type { SessionCapabilities } from '../shared/delegation-types.js';
import {
  selectTools,
  SUBTASK_TOOLS,
  COORDINATOR_TOOLS,
  MINDMAP_TOOLS,
  REASONING_TOOLS,
  CANVAS_VIEW_TOOLS,
  CANVAS_INSTRUCTIONS,
  TOUR_TOOLS,
  CONFIDENCE_TOOLS,
  CARD_TOOLS,
  PR_DRAFT_TOOLS,
  FINISH_ITEMS_TOOLS,
  GITHUB_LIST_TOOLS,
  TASK_SUGGESTION_TOOLS,
  VISUALIZATION_TOOLS,
  FINISH_REQUEST_TOOLS,
  FINISH_REQUEST_INSTRUCTIONS,
  DECISION_FLAG_INSTRUCTIONS,
  MEMORY_TOOLS,
  LIBRARY_TOOLS,
  TASK_SUGGESTION_INSTRUCTIONS,
  hasCanvasTools,
  APP_TASK_INSTRUCTIONS,
  CONFIDENCE_INSTRUCTIONS,
  serverInstructions,
  GITHUB_AGENT_INSTRUCTIONS,
  sessionInstructions,
  type ToolDef,
} from './mcp-tool-list.js';

describe('selectTools — role-based tool list', () => {
  it('sub-task (taskId set, no coordinatorId) gets only sub-task tools', () => {
    const tools = selectTools('task-abc', '');
    expect(tools).toEqual([
      ...SUBTASK_TOOLS,
      ...MINDMAP_TOOLS,
      ...REASONING_TOOLS,
      ...CANVAS_VIEW_TOOLS,
      ...TOUR_TOOLS,
      ...CONFIDENCE_TOOLS,
      ...CARD_TOOLS,
      ...PR_DRAFT_TOOLS,
      ...TASK_SUGGESTION_TOOLS,
      ...VISUALIZATION_TOOLS,
      ...MEMORY_TOOLS,
      ...LIBRARY_TOOLS,
    ]);
    expect(tools.map((t: ToolDef) => t.name)).toStrictEqual([
      'land_self',
      'signal_done',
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
      'suggest_task',
      'withdraw_task_suggestion',
      'visualization_save',
      'memory_read',
      'memory_propose',
      'library_search',
      'library_read',
    ]);
  });

  it('coordinator (coordinatorId set, no taskId) gets coordinator tools', () => {
    const tools = selectTools('', 'coordinator-xyz');
    expect(tools).toEqual([
      ...COORDINATOR_TOOLS,
      ...MINDMAP_TOOLS,
      ...REASONING_TOOLS,
      ...CANVAS_VIEW_TOOLS,
      ...TOUR_TOOLS,
      ...CONFIDENCE_TOOLS,
      ...CARD_TOOLS,
    ]);
  });

  it('coordinator tools do NOT include signal_done', () => {
    const tools = selectTools('', 'coordinator-xyz');
    expect(tools.map((t: ToolDef) => t.name)).not.toContain('signal_done');
  });

  it('coordinator tools include the expected lifecycle tools', () => {
    const names = selectTools('', 'coordinator-xyz').map((t: ToolDef) => t.name);
    for (const expected of [
      'create_task',
      'list_tasks',
      'get_task_status',
      'send_prompt',
      'wait_for_idle',
      'wait_for_signal_done',
      'get_task_diff',
      'get_task_output',
      'merge_task',
      'close_task',
    ]) {
      expect(names).toContain(expected);
    }
  });

  it('does not advertise deprecated review_and_merge_task', () => {
    const names = selectTools('', 'coordinator-xyz').map((t: ToolDef) => t.name);
    expect(names).not.toContain('review_and_merge_task');
  });

  it('plain agent (neither taskId nor coordinatorId) gets coordinator tools', () => {
    const tools = selectTools('', '');
    expect(tools).toEqual(COORDINATOR_TOOLS);
  });

  it('coordinator tool descriptions warn against resending assignments from startup placeholders', () => {
    const byName = new Map(COORDINATOR_TOOLS.map((tool) => [tool.name, tool.description]));
    expect(byName.get('create_task')).toContain('startup/default placeholder');
    expect(byName.get('send_prompt')).toContain('Do not resend the full original assignment');
    expect(byName.get('get_task_output')).toContain('Improve documentation in @filename');
  });

  it('create_task documents the main branch as the default base branch', () => {
    const createTask = COORDINATOR_TOOLS.find((tool) => tool.name === 'create_task');
    const properties = createTask?.inputSchema.properties as
      | Record<string, { description?: string }>
      | undefined;
    expect(properties?.baseBranch?.description).toContain('Defaults to the main branch');
  });

  it('create_task requires an initial prompt', () => {
    const createTask = COORDINATOR_TOOLS.find((tool) => tool.name === 'create_task');
    expect(createTask?.inputSchema.required).toContain('prompt');
  });

  it('create_task declares prompt as a string input', () => {
    const createTask = COORDINATOR_TOOLS.find((tool) => tool.name === 'create_task');
    const properties = createTask?.inputSchema.properties as
      | Record<string, { type?: string }>
      | undefined;
    expect(properties?.prompt?.type).toBe('string');
  });

  it('send_prompt requires a prompt', () => {
    const sendPrompt = COORDINATOR_TOOLS.find((tool) => tool.name === 'send_prompt');
    expect(sendPrompt?.inputSchema.required).toContain('prompt');
  });

  it('send_prompt requires a taskId', () => {
    const sendPrompt = COORDINATOR_TOOLS.find((tool) => tool.name === 'send_prompt');
    expect(sendPrompt?.inputSchema.required).toContain('taskId');
  });

  it('send_prompt declares taskId and prompt as string inputs', () => {
    const sendPrompt = COORDINATOR_TOOLS.find((tool) => tool.name === 'send_prompt');
    const properties = sendPrompt?.inputSchema.properties as
      | Record<string, { type?: string }>
      | undefined;
    expect(properties?.taskId?.type).toBe('string');
    expect(properties?.prompt?.type).toBe('string');
  });

  it('sub-task tools do NOT include any coordinator lifecycle tools', () => {
    const names = selectTools('task-abc', '').map((t: ToolDef) => t.name);
    for (const forbidden of ['create_task', 'merge_task', 'close_task', 'wait_for_signal_done']) {
      expect(names).not.toContain(forbidden);
    }
  });
});

it('ordinary canvas sessions advertise only map tools', () => {
  expect(selectTools('normal-task', '', true)).toEqual([
    ...MINDMAP_TOOLS,
    ...REASONING_TOOLS,
    ...CANVAS_VIEW_TOOLS,
    ...TOUR_TOOLS,
    ...CONFIDENCE_TOOLS,
    ...CARD_TOOLS,
    ...PR_DRAFT_TOOLS,
    ...FINISH_ITEMS_TOOLS,
    ...TASK_SUGGESTION_TOOLS,
    ...VISUALIZATION_TOOLS,
    ...FINISH_REQUEST_TOOLS,
    ...MEMORY_TOOLS,
    ...LIBRARY_TOOLS,
  ]);
});

it('offers memory to sessions of a project task, not to the GitHub page or document agents', () => {
  const names = (taskId: string, coordinatorId = '') =>
    selectTools(taskId, coordinatorId, true).map((tool) => tool.name);
  expect(names('normal-task')).toEqual(expect.arrayContaining(['memory_read', 'memory_propose']));
  // The Kanban agent plans the project's work, so it reads and proposes too.
  expect(names('kanban-agent-p1')).toContain('memory_propose');
  expect(names('gh-agent-p1')).not.toContain('memory_read');
  expect(names('doc-agent-p1')).not.toContain('memory_read');
  // The Library holds the same project's finished tasks, so the same sessions read it.
  expect(names('normal-task')).toEqual(expect.arrayContaining(['library_search', 'library_read']));
  expect(names('kanban-agent-p1')).toContain('library_search');
  for (const pageAgent of ['gh-agent-p1', 'doc-agent-p1'])
    for (const tool of ['library_search', 'library_read'])
      expect(names(pageAgent)).not.toContain(tool);
  expect(MEMORY_TOOLS.find((tool) => tool.name === 'memory_propose')?.inputSchema.required).toEqual(
    ['text', 'kind'],
  );
});

it('offers task suggestions only to sessions with a task panel to show them on', () => {
  const names = (taskId: string, coordinatorId = '') =>
    selectTools(taskId, coordinatorId, true).map((tool) => tool.name);
  expect(names('normal-task')).toContain('suggest_task');
  expect(names('gh-agent-p1')).not.toContain('suggest_task');
  expect(names('kanban-agent-p1')).not.toContain('suggest_task');
  expect(names('doc-agent-p1')).not.toContain('suggest_task');
  expect(selectTools('', 'coordinator-xyz').map((tool) => tool.name)).not.toContain('suggest_task');
  expect(
    serverInstructions({ taskId: 'normal-task', coordinatorId: '', canvasOnly: true }),
  ).toContain(TASK_SUGGESTION_INSTRUCTIONS);
  expect(
    serverInstructions({ taskId: 'gh-agent-p1', coordinatorId: '', canvasOnly: true }),
  ).not.toContain(TASK_SUGGESTION_INSTRUCTIONS);
});

describe('request_finish', () => {
  const names = (...args: Parameters<typeof selectTools>) =>
    selectTools(...args).map((tool) => tool.name);
  const caps = (profile: 'ordinary' | 'child-review' | 'child-automatic' | 'page') => ({
    profile,
    canCreate: true,
    peers: true,
  });

  it('is offered to top-level task sessions, with orchestration on or off', () => {
    expect(names('task', '', false, caps('ordinary'))).toContain('request_finish');
    // Orchestration off: a top-level task launches canvas-only, without capabilities.
    expect(names('normal-task', '', true)).toContain('request_finish');
  });

  it('is not offered to sub-tasks, coordinators, page or app agents', () => {
    expect(names('task', '', false, caps('child-review'))).not.toContain('request_finish');
    expect(names('task', '', false, caps('child-automatic'))).not.toContain('request_finish');
    expect(names('project-page', '', false, caps('page'))).not.toContain('request_finish');
    // A legacy sub-task launch: task id without capabilities or canvas-only.
    expect(names('task-abc', '')).not.toContain('request_finish');
    expect(names('', 'coordinator-xyz')).not.toContain('request_finish');
    for (const appAgent of ['gh-agent-p1', 'kanban-agent-p1', 'doc-agent-p1'])
      expect(names(appAgent, '', true)).not.toContain('request_finish');
  });

  it('takes no branch, project or task argument', () => {
    expect(FINISH_REQUEST_TOOLS.map((tool) => Object.keys(tool.inputSchema.properties))).toEqual([
      ['closes', 'followUps', 'userApproved'],
    ]);
  });

  it('tells the agent to ask the app only when it has the tool', () => {
    expect(
      serverInstructions({ taskId: 'normal-task', coordinatorId: '', canvasOnly: true }),
    ).toContain(FINISH_REQUEST_INSTRUCTIONS);
    expect(
      serverInstructions({
        taskId: 'task',
        coordinatorId: '',
        canvasOnly: false,
        sessionCapabilities: caps('child-review'),
      }),
    ).not.toContain(FINISH_REQUEST_INSTRUCTIONS);
    expect(
      serverInstructions({ taskId: 'doc-agent-p1', coordinatorId: '', canvasOnly: true }),
    ).not.toContain(FINISH_REQUEST_INSTRUCTIONS);
  });
});

describe('schedule_propose', () => {
  it('is offered to Project chat only', () => {
    const names = (taskId: string) => selectTools(taskId, '', true).map((tool) => tool.name);
    expect(names('kanban-agent-p1')).toContain('schedule_propose');
    expect(names('gh-agent-p1')).not.toContain('schedule_propose');
    expect(names('task')).not.toContain('schedule_propose');
  });
});

describe('flag_decision', () => {
  const names = (...args: Parameters<typeof selectTools>) =>
    selectTools(...args).map((tool) => tool.name);
  const page = { profile: 'page' as const, canCreate: true, peers: true };

  it('is offered to Project chat only, with orchestration on or off', () => {
    expect(names('kanban-agent-p1', '', false, page)).toContain('flag_decision');
    expect(names('kanban-agent-p1', '', true)).toContain('flag_decision');
    expect(names('gh-agent-p1', '', false, page)).not.toContain('flag_decision');
    expect(names('doc-agent-p1', '', true)).not.toContain('flag_decision');
    expect(names('task', '', true)).not.toContain('flag_decision');
    expect(
      names('task', '', false, { profile: 'ordinary', canCreate: true, peers: true }),
    ).not.toContain('flag_decision');
    expect(names('', 'coordinator-xyz')).not.toContain('flag_decision');
  });

  it('tells Project chat to flag every turn it ends on the user’s choice', () => {
    const chat = serverInstructions({
      taskId: 'kanban-agent-p1',
      coordinatorId: '',
      canvasOnly: false,
      sessionCapabilities: page,
    });
    expect(chat).toContain(DECISION_FLAG_INSTRUCTIONS);
    // Current Claude Code cuts server instructions at 4096 characters.
    expect(
      chat.indexOf(DECISION_FLAG_INSTRUCTIONS) + DECISION_FLAG_INSTRUCTIONS.length,
    ).toBeLessThanOrEqual(4096);
    expect(
      serverInstructions({ taskId: 'gh-agent-p1', coordinatorId: '', canvasOnly: true }),
    ).not.toContain(DECISION_FLAG_INSTRUCTIONS);
  });
});

it('steers noticed work to suggest_task instead of an independent task', () => {
  const createTask = selectTools('task', '', false, {
    profile: 'ordinary',
    canCreate: true,
    peers: false,
  }).find((tool) => tool.name === 'create_task');
  expect(createTask?.description).toContain('use suggest_task instead');
});

it('offers github_list_publish only to the GitHub page agent', () => {
  expect(selectTools('gh-agent-p1', '', true)).toEqual([
    ...MINDMAP_TOOLS,
    ...REASONING_TOOLS,
    ...CANVAS_VIEW_TOOLS,
    ...TOUR_TOOLS,
    ...CONFIDENCE_TOOLS,
    ...CARD_TOOLS,
    ...GITHUB_LIST_TOOLS,
  ]);
});

it('gives a page agent only independent task creation and worktree import besides its page tools', () => {
  const capabilities = { profile: 'page' as const, canCreate: true, peers: false };
  const tools = selectTools('gh-agent-p1', '', false, capabilities);
  const createTask = tools.find((tool) => tool.name === 'create_task');
  expect(createTask?.inputSchema.properties.relation).toEqual({
    type: 'string',
    enum: ['independent'],
  });
  expect(createTask?.inputSchema.properties).not.toHaveProperty('baseOnParent');
  expect(tools.map((tool) => tool.name)).toEqual([
    ...[
      ...MINDMAP_TOOLS,
      ...REASONING_TOOLS,
      ...CANVAS_VIEW_TOOLS,
      ...TOUR_TOOLS,
      ...CONFIDENCE_TOOLS,
      ...CARD_TOOLS,
      ...GITHUB_LIST_TOOLS,
    ].map((tool) => tool.name),
    'create_task',
    'import_worktree',
  ]);
  expect(sessionInstructions(capabilities)).toContain("relation 'independent'");
});

it('gives the project coordinator its created-task list and peer tools, nothing that merges', () => {
  const capabilities = { profile: 'page' as const, canCreate: true, peers: true };
  const names = selectTools('kanban-agent-p1', '', false, capabilities).map((tool) => tool.name);
  expect(names).toEqual(
    expect.arrayContaining([
      'create_task',
      'import_worktree',
      'list_created_tasks',
      'list_agent_sessions',
      'get_agent_output',
      'send_agent_prompt',
      'wait_for_agent_prompt',
      'memory_read',
      'memory_propose',
      'library_search',
      'library_read',
    ]),
  );
  for (const forbidden of ['merge_task', 'close_task', 'land_self', 'send_prompt', 'list_tasks'])
    expect(names).not.toContain(forbidden);
  expect(sessionInstructions(capabilities)).toContain('list_created_tasks');
  expect(sessionInstructions(capabilities)).toContain(
    'Reuse a matching task via send_agent_prompt',
  );
  expect(sessionInstructions(capabilities)).toContain('memory_propose');
  const create = selectTools('kanban-agent-p1', '', false, capabilities).find(
    (tool) => tool.name === 'create_task',
  );
  expect(create?.description).toContain('Check list_created_tasks first');
  expect(create?.description).not.toContain('neither supervise');
  expect(sessionInstructions({ ...capabilities, peers: false })).toContain(
    'You cannot supervise, message or merge',
  );
  expect(
    selectTools('kanban-agent-p1', '', false, { ...capabilities, peers: false }).map(
      (tool) => tool.name,
    ),
  ).not.toContain('list_created_tasks');
});

it('tells Project chat that readOnly tasks count as overlap but take no messages', () => {
  const capabilities = { profile: 'page' as const, canCreate: true, peers: true };
  expect(sessionInstructions(capabilities)).toContain(
    'if it is readOnly, ask the user to hand it to you',
  );
  const tools = selectTools('kanban-agent-p1', '', false, capabilities);
  for (const name of ['list_created_tasks', 'list_agent_sessions', 'send_agent_prompt'])
    expect(tools.find((tool) => tool.name === name)?.description).toContain('readOnly');
});

it('offers merge_impact to Project chat only', () => {
  const names = (taskId: string, peers: boolean) =>
    selectTools(taskId, '', false, { profile: 'page', canCreate: true, peers }).map(
      (tool) => tool.name,
    );
  expect(names('kanban-agent-p1', true)).toContain('merge_impact');
  expect(names('gh-agent-p1', false)).not.toContain('merge_impact');
  expect(
    selectTools('task', '', false, { profile: 'ordinary', canCreate: true, peers: true }).map(
      (tool) => tool.name,
    ),
  ).not.toContain('merge_impact');
});

it('tells only Project chat that its create_task may wait for the user, start from a card or take a model', () => {
  const tool = (taskId: string, peers: boolean) =>
    selectTools(taskId, '', false, { profile: 'page', canCreate: true, peers }).find(
      (t) => t.name === 'create_task',
    );
  for (const status of ['awaiting_approval', 'queued']) {
    expect(tool('kanban-agent-p1', true)?.description).toContain(status);
    expect(tool('gh-agent-p1', false)?.description).not.toContain(status);
  }
  expect(tool('gh-agent-p1', false)?.description).toContain('The result reports only its taskId.');
  for (const [property, type] of [
    ['card', 'string'],
    ['model', 'string'],
    ['effort', 'string'],
    ['propose', 'boolean'],
  ]) {
    expect(tool('kanban-agent-p1', true)?.inputSchema.properties[property]).toEqual({ type });
    expect(tool('gh-agent-p1', false)?.inputSchema.properties[property]).toBeUndefined();
  }
  // It starts a proposal the user agrees to by its name, whose prompt the card holds.
  expect(tool('kanban-agent-p1', true)?.inputSchema.required).not.toContain('prompt');
  expect(tool('gh-agent-p1', false)?.inputSchema.required).toContain('prompt');
});

it('explains the canvases to every session that advertises canvas tools', () => {
  expect(hasCanvasTools('normal-task', '', true)).toBe(true);
  expect(hasCanvasTools('task-abc', '')).toBe(true);
  expect(hasCanvasTools('', 'coordinator-xyz')).toBe(true);
  expect(hasCanvasTools('', '')).toBe(false);
  for (const name of ['canvas_open', 'mindmap_update', 'reasoning_update', 'reasoning graph'])
    expect(CANVAS_INSTRUCTIONS).toContain(name);
  expect(CANVAS_INSTRUCTIONS).toContain('Shape the graph to the question');
});

it('canvas_open takes exactly one of the two canvas views and an optional node', () => {
  const tool = CANVAS_VIEW_TOOLS.find((t) => t.name === 'canvas_open');
  expect(tool?.inputSchema.required).toEqual(['view']);
  expect(tool?.inputSchema.properties.view).toEqual({ enum: ['mindmap', 'reasoning'] });
  expect(tool?.inputSchema.properties.focusId).toEqual({
    type: 'string',
    minLength: 1,
    maxLength: 128,
  });
});

it('describes tour_publish with the caps the validator enforces', () => {
  const tool = TOUR_TOOLS.find((t) => t.name === 'tour_publish');
  expect(tool?.inputSchema.required).toEqual(['subject', 'gist', 'cards']);
  expect(tool?.inputSchema.properties.cards).toMatchObject({
    minItems: TOUR_CARD_LIMITS.minCards,
    maxItems: TOUR_CARD_LIMITS.maxCards,
  });
  expect(tool?.inputSchema.properties.subject).toMatchObject({
    maxLength: AGENT_TOUR_LIMITS.subject,
  });
  // The numbers come from the constants, so a cap change cannot leave the prompt behind.
  expect(tool?.description).toContain(`at most ${TOUR_CARD_LIMITS.body} characters`);
  expect(tool?.description).toContain(`2 to ${TOUR_CARD_LIMITS.points} bullet fragments`);
  expect(tool?.description).toContain(`at most ${TOUR_CARD_LIMITS.point} characters each`);
  expect(tool?.description).toContain(`at most ${TOUR_CARD_LIMITS.notes} characters`);
  expect(tool?.description).toContain('presentation slide');
  expect(tool?.description).toContain(
    `${TOUR_CARD_LIMITS.minCards} and ${TOUR_CARD_LIMITS.maxCards}`,
  );
  expect(tool?.description).toContain(`at most ${AGENT_TOUR_LIMITS.context} characters`);
  expect(tool?.description).toContain(TOUR_TONES.join(', '));
  expect(tool?.description).toContain('keep mechanical cards to one or two points');
  expect(tool?.description).toContain('as a tour');
  expect(tool?.description).toContain('follow-up');
  expect(tool?.description).toContain(`0-${TOUR_CARD_LIMITS.questions} short, specific`);
  expect(tool?.description).toContain(`at most ${TOUR_CARD_LIMITS.question} characters each`);
  expect(tool?.description).toContain('boundary, trade-off or assumption');
});

it('advertises a self-contained reasoning example that the transaction engine accepts', () => {
  const tool = REASONING_TOOLS.find((tool) => tool.name === 'reasoning_update');
  const example = tool?.inputSchema.examples?.[0];
  expect(example).toBeDefined();
  expect(tool?.description).toContain(JSON.stringify(example));
  expect(tool?.description).toContain('Node kinds: goal, question');
  expect(REASONING_TOOLS.find((t) => t.name === 'reasoning_read')?.description).toContain(
    'workflows',
  );
  expect(tool?.description).toContain('Statuses: untested, unresolved');
  const update = parseReasoningUpdate(example);
  const { newRunId, ...command } = update;
  const history = acceptUpdate(emptyHistory(), {
    ...command,
    runId: newRunId ?? '',
    sequence: 0,
    actor: 'agent',
  });
  expect(history.snapshots[0].records).toHaveLength(3);
  expect(history.snapshots[0].relations[0]).toMatchObject({ source: 'finding', target: 'cause' });
});

describe('session capability tool sets', () => {
  const canvas = [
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
  ];
  // Only sessions that reach the Finish dialog record loose ends for it.
  const finish = ['finish_items_publish'];
  // Both wait on the task panel for the user.
  const suggestions = ['suggest_task', 'withdraw_task_suggestion', 'visualization_save'];
  // A top-level task asks the app to finish it; children integrate through their parent.
  const merge = ['request_finish'];
  const memory = ['memory_read', 'memory_propose', 'library_search', 'library_read'];
  const supervision = [
    'list_tasks',
    'get_task_status',
    'send_prompt',
    'wait_for_idle',
    'get_task_diff',
    'get_task_output',
    'wait_for_signal_done',
    'suggest_close_task',
    'archive_task',
  ];
  const names = (
    profile: 'ordinary' | 'child-review' | 'child-automatic',
    canCreate = false,
    peers = false,
  ) => selectTools('task', '', false, { profile, canCreate, peers }).map((tool) => tool.name);

  it('exposes exact ordinary rights separately from agent creation consent', () => {
    expect(names('ordinary')).toEqual([
      ...canvas,
      ...finish,
      ...suggestions,
      ...merge,
      ...memory,
      ...supervision,
    ]);
    expect(names('ordinary', true)).toEqual([
      ...canvas,
      ...finish,
      ...suggestions,
      ...merge,
      ...memory,
      'create_task',
      ...supervision,
      'import_worktree',
    ]);
  });

  it('offers import_worktree to page agents only with creation consent', () => {
    const page = (canCreate: boolean) =>
      selectTools('project-page', '', false, { profile: 'page', canCreate, peers: false }).map(
        (tool) => tool.name,
      );
    expect(page(true)).toContain('import_worktree');
    expect(page(false)).not.toContain('import_worktree');
  });

  it('makes ordinary sessions choose between a child and an independent task', () => {
    const createTask = selectTools('task', '', false, {
      profile: 'ordinary',
      canCreate: true,
      peers: false,
    }).find((tool) => tool.name === 'create_task');
    expect(createTask?.inputSchema.required).toContain('relation');
    expect(createTask?.inputSchema.properties.relation).toEqual({
      type: 'string',
      enum: ['child', 'independent'],
    });
  });

  it('tells ordinary sessions, not legacy coordinators, that get_task_diff reads peers', () => {
    const description = (tools: ToolDef[]) =>
      tools.find((tool) => tool.name === 'get_task_diff')?.description ?? '';
    const ordinary = description(
      selectTools('task', '', false, { profile: 'ordinary', canCreate: true, peers: true }),
    );
    expect(ordinary).toContain('list_agent_sessions');
    expect(ordinary).not.toContain('Scoped to your own direct children');
    expect(description(selectTools('', 'coordinator-xyz'))).not.toContain('peer');
  });

  it('never grants children creation even if a malformed capability requests it', () => {
    expect(names('child-review', true)).toEqual([
      ...canvas,
      ...finish,
      ...suggestions,
      ...memory,
      'signal_done',
    ]);
    expect(names('child-automatic', true)).toEqual([
      ...canvas,
      ...suggestions,
      ...memory,
      'land_self',
      'signal_done',
    ]);
  });

  it('keeps finish items from sessions that never reach the Finish dialog', () => {
    // Self-landing children merge through land_self without the dialog.
    expect(names('child-automatic')).not.toContain('finish_items_publish');
    // A legacy child launch has no capabilities and may self-land too.
    expect(selectTools('task-abc', '').map((tool) => tool.name)).not.toContain(
      'finish_items_publish',
    );
    const page = { profile: 'page' as const, canCreate: true, peers: false };
    expect(selectTools('project-page', '', false, page).map((tool) => tool.name)).not.toContain(
      'finish_items_publish',
    );
    expect(selectTools('gh-agent-p1', '', true).map((tool) => tool.name)).not.toContain(
      'finish_items_publish',
    );
  });

  it('adds only exact-session held-message tools when enabled', () => {
    expect(names('child-review', false, true)).toEqual([
      ...canvas,
      ...finish,
      ...suggestions,
      ...memory,
      'signal_done',
      'list_agent_sessions',
      'get_agent_output',
      'send_agent_prompt',
      'wait_for_agent_prompt',
    ]);
  });

  it('uses bounded completion guidance without telling agents to self-land or auto-merge', () => {
    const tools = selectTools('parent', '', false, {
      profile: 'ordinary',
      canCreate: true,
      peers: false,
    });
    for (const name of ['wait_for_idle', 'wait_for_signal_done'])
      expect(
        tools.find((tool) => tool.name === name)?.inputSchema.properties.timeoutMs,
      ).toMatchObject({ default: 30000, maximum: 60000 });
    const child = selectTools('child', '', false, {
      profile: 'child-review',
      canCreate: false,
      peers: false,
    });
    expect(child.find((tool) => tool.name === 'signal_done')?.description).not.toContain(
      'Use land_self',
    );
  });
});

it('keeps every create_task description within the client limit for tool descriptions', () => {
  // Claude Code cuts MCP tool descriptions at 2048 characters, like server instructions.
  const sessions: Array<[string, SessionCapabilities]> = [
    ['task-abc', { profile: 'ordinary', canCreate: true, peers: true }],
    ['project-page', { profile: 'page', canCreate: true, peers: true }],
    ['kanban-agent-p1', { profile: 'page', canCreate: true, peers: true }],
  ];
  for (const [taskId, capabilities] of sessions) {
    const createTask = selectTools(taskId, '', false, capabilities).find(
      (tool) => tool.name === 'create_task',
    );
    expect(createTask?.description).toContain('pass project: its name');
    expect(createTask?.description.length).toBeLessThanOrEqual(2048);
  }
});

describe('serverInstructions', () => {
  // Claude Code truncates MCP server instructions at 2048 characters (observed in 2.1.x).
  const CLIENT_LIMIT = 2048;

  it('routes reviews through consult early, only for tasks launched with it', () => {
    const options = { taskId: 'task', coordinatorId: '', canvasOnly: true };
    const enabled = { ...options, consultTools: true };
    const instruction = 'use consult and consult_result';
    expect(serverInstructions(options)).not.toContain(instruction);
    expect(serverInstructions(enabled)).toContain(instruction);
    for (const taskId of ['', 'kanban-agent-p1', 'gh-agent-p1', 'doc-agent-p1']) {
      expect(serverInstructions({ ...enabled, taskId })).not.toContain(instruction);
    }
    for (const canCreate of [false, true]) {
      const text = serverInstructions({
        ...enabled,
        canvasOnly: false,
        sessionCapabilities: { profile: 'ordinary', canCreate, peers: true },
      }).slice(0, CLIENT_LIMIT);
      expect(text).toContain(instruction);
      expect(text).toContain('Do not launch the reviewer in a shell.');
    }
  });

  it('keeps role and app guidance within the client limit for every session profile', () => {
    for (const profile of ['ordinary', 'child-review', 'child-automatic'] as const) {
      for (const canCreate of [false, true]) {
        for (const peers of [false, true]) {
          const sessionCapabilities = { profile, canCreate, peers };
          const text = serverInstructions({
            taskId: 'task',
            coordinatorId: '',
            canvasOnly: false,
            sessionCapabilities,
          });
          const essential = `${sessionInstructions(sessionCapabilities)}\n\n${APP_TASK_INSTRUCTIONS}`;
          expect(text.startsWith(essential)).toBe(true);
          expect(essential.length).toBeLessThanOrEqual(CLIENT_LIMIT);
        }
      }
    }
  });

  it("keeps a page agent's page, role and app guidance within the client limit", () => {
    const sessionCapabilities = { profile: 'page' as const, canCreate: true, peers: false };
    const text = serverInstructions({
      taskId: 'gh-agent-p1',
      coordinatorId: '',
      canvasOnly: false,
      sessionCapabilities,
    });
    const essential = `${GITHUB_AGENT_INSTRUCTIONS}\n\n${sessionInstructions(sessionCapabilities)}\n\n${APP_TASK_INSTRUCTIONS}`;
    expect(text.startsWith(essential)).toBe(true);
    expect(essential.length).toBeLessThanOrEqual(CLIENT_LIMIT);
    expect(APP_TASK_INSTRUCTIONS).toContain('project page agent');
  });

  it("keeps the project coordinator's role and app guidance within the client limit", () => {
    const sessionCapabilities = { profile: 'page' as const, canCreate: true, peers: true };
    const text = serverInstructions({
      taskId: 'kanban-agent-p1',
      coordinatorId: '',
      canvasOnly: false,
      sessionCapabilities,
    });
    const essential = `${sessionInstructions(sessionCapabilities)}\n\n${APP_TASK_INSTRUCTIONS}`;
    expect(text.startsWith(essential)).toBe(true);
    expect(essential.length).toBeLessThanOrEqual(CLIENT_LIMIT);
    // The fast front desk's brief: route, delegate depth, escalate on named triggers.
    expect(essential).toContain('Hand real work to a task before starting it');
    expect(essential).toContain("relation 'independent'");
    expect(essential).toContain('Use consult, if listed,');
    expect(essential).toContain('when told to think hard');
  });

  it('tells only the project coordinator to hand code changes to tasks', () => {
    const rule = 'Never change code here';
    expect(sessionInstructions({ profile: 'page', canCreate: true, peers: true })).toContain(rule);
    expect(sessionInstructions({ profile: 'page', canCreate: true, peers: false })).not.toContain(
      rule,
    );
    expect(
      sessionInstructions({ profile: 'ordinary', canCreate: true, peers: true }),
    ).not.toContain(rule);
  });

  it('leads with app guidance for sessions without capabilities', () => {
    for (const [taskId, coordinatorId, canvasOnly] of [
      ['', 'coordinator', false],
      ['', '', true],
      ['', '', false],
    ] as const) {
      const text = serverInstructions({ taskId, coordinatorId, canvasOnly });
      expect(text.startsWith(APP_TASK_INSTRUCTIONS)).toBe(true);
    }
  });

  it('tells the GitHub page agent to publish lists there, first and within the client limit', () => {
    // Without orchestration a page agent launches canvas-only, without capabilities.
    const text = serverInstructions({ taskId: 'gh-agent-p1', coordinatorId: '', canvasOnly: true });
    expect(text.startsWith(GITHUB_AGENT_INSTRUCTIONS)).toBe(true);
    expect(GITHUB_AGENT_INSTRUCTIONS).toContain('github_list_publish');
    const essential = `${GITHUB_AGENT_INSTRUCTIONS}\n\n${APP_TASK_INSTRUCTIONS}`;
    expect(text.startsWith(essential)).toBe(true);
    expect(essential.length).toBeLessThanOrEqual(CLIENT_LIMIT);
    expect(
      serverInstructions({ taskId: 'task', coordinatorId: '', canvasOnly: true }),
    ).not.toContain(GITHUB_AGENT_INSTRUCTIONS);
  });

  it('tells task agents to publish ratings, right after the role and app guidance', () => {
    // Clients defer MCP tool descriptions, so only the instructions reach the agent.
    // Not held to CLIENT_LIMIT: role and app guidance already fill it for a top-level
    // task with peers, and current Claude Code delivers instructions well past it.
    expect(CONFIDENCE_INSTRUCTIONS).toContain('confidence_publish');
    // Agent cards such as Bottom line stay empty unless the agent learns to fill them.
    expect(CONFIDENCE_INSTRUCTIONS).toContain('card_list');
    for (const profile of ['ordinary', 'child-review', 'child-automatic'] as const) {
      const sessionCapabilities = { profile, canCreate: true, peers: true };
      const text = serverInstructions({
        taskId: 'task',
        coordinatorId: '',
        canvasOnly: false,
        sessionCapabilities,
      });
      const essential = `${sessionInstructions(sessionCapabilities)}\n\n${APP_TASK_INSTRUCTIONS}`;
      expect(text.startsWith(`${essential}\n\n${CONFIDENCE_INSTRUCTIONS}`)).toBe(true);
    }
  });

  it('keeps suggestion and finish guidance ahead of the canvas text, within the current cut', () => {
    // Current Claude Code cuts instructions at 4096 characters (observed in a top-level
    // task with peers). Past the cut, agents never learn request_finish and no Finish card
    // appears; the canvas text may trail, as chat prompts naming a canvas carry it again.
    const CURRENT_CLIENT_LIMIT = 4096;
    for (const canCreate of [false, true]) {
      for (const peers of [false, true]) {
        const text = serverInstructions({
          taskId: 'task',
          coordinatorId: '',
          canvasOnly: false,
          consultTools: true,
          sessionCapabilities: { profile: 'ordinary', canCreate, peers },
        });
        const canvasAt = text.indexOf(CANVAS_INSTRUCTIONS);
        for (const line of [TASK_SUGGESTION_INSTRUCTIONS, FINISH_REQUEST_INSTRUCTIONS]) {
          const at = text.indexOf(line);
          expect(at).toBeGreaterThan(-1);
          expect(at).toBeLessThan(canvasAt);
          expect(at + line.length).toBeLessThanOrEqual(CURRENT_CLIENT_LIMIT);
        }
      }
    }
  });

  it('still includes app and canvas guidance', () => {
    const text = serverInstructions({ taskId: 'task', coordinatorId: '', canvasOnly: false });
    expect(text).toContain('create_task');
    expect(text).toContain(CANVAS_INSTRUCTIONS);
  });
});

it('keeps output contracts attached across role filtering and rejects success-shaped omissions', () => {
  const validator = new AjvJsonSchemaValidator();
  const roles = [
    selectTools('', 'coordinator'),
    selectTools('child', ''),
    ...(['ordinary', 'child-review', 'child-automatic'] as const).map((profile) =>
      selectTools('task', '', false, { profile, canCreate: false, peers: false }),
    ),
  ];
  const contractedNames = [
    'get_task_status',
    'list_tasks',
    'signal_done',
    'land_self',
    'wait_for_signal_done',
  ];
  for (const tools of roles) {
    for (const tool of tools) {
      if (!contractedNames.includes(tool.name)) continue;
      expect(tool.outputSchema).toBeDefined();
      const validate = validator.getValidator(tool.outputSchema as JsonSchemaType);
      expect(validate({}).valid).toBe(false);
      if (tool.name === 'wait_for_signal_done') {
        expect(validate({ remaining: 2 }).valid).toBe(false);
        expect(validate({ remaining: -1, timedOut: true }).valid).toBe(false);
      }
      if (tool.name === 'signal_done') expect(validate({ ok: false }).valid).toBe(false);
    }
  }
});

it('advertises optional bounded completion reports while keeping empty calls valid', () => {
  const tool = SUBTASK_TOOLS.find((tool) => tool.name === 'signal_done');
  const validate = new AjvJsonSchemaValidator().getValidator(tool?.inputSchema as JsonSchemaType);
  expect(validate({}).valid).toBe(true);
  expect(
    validate({
      result: {
        summary: 'Completed the task.',
        verification: { checks: [] },
        artifacts: [{ path: 'src/main.ts' }],
        unresolvedIssues: [],
      },
    }).valid,
  ).toBe(true);
  for (const result of [
    {},
    { summary: 'x'.repeat(4097) },
    {
      summary: 'x',
      verification: {
        checks: Array(21).fill({ name: 'Test', command: 'npm test', result: 'passed' }),
      },
    },
  ])
    expect(validate({ result }).valid).toBe(false);
});
