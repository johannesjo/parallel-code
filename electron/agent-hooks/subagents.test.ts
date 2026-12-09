import { describe, expect, it } from 'vitest';
import { mapClaudeHookPayload } from './status.js';
import { createSubagentGate } from './subagents.js';
import { createToolCallMatcher } from './tool-calls.js';

/** Replays raw hook payloads for one launch as the hook server does; returns
 *  the updates that pass the gate. */
function replay(payloads: Record<string, unknown>[], launchId = 'launch-1') {
  const gate = createSubagentGate();
  const match = createToolCallMatcher();
  return payloads.map((payload) =>
    gate(launchId, payload, match(launchId, payload, mapClaudeHookPayload(payload))),
  );
}

const start = (id: string) => ({ hook_event_name: 'SubagentStart', agent_id: id });
const stop = (id: string) => ({ hook_event_name: 'SubagentStop', agent_id: id });
const turnEnd = { hook_event_name: 'Stop', last_assistant_message: 'started' };
const idle = { hook_event_name: 'Notification', notification_type: 'idle_prompt' };
const bash = (id: string) => ({ hook_event_name: 'PreToolUse', tool_name: 'Bash', agent_id: id });

describe('createSubagentGate', () => {
  it('holds the turn open while a background sub-agent runs', () => {
    // Recorded from Claude Code 2.1.312, including a stop with no matching start.
    const out = replay([
      { hook_event_name: 'PreToolUse', tool_name: 'Agent' },
      start('a1'),
      turnEnd,
      stop('internal'),
      bash('a1'),
      idle,
      stop('a1'),
      turnEnd,
    ]);
    expect(out.map((update) => update?.state ?? null)).toEqual([
      'working',
      null,
      'working',
      null,
      'working',
      'working',
      null,
      'done',
    ]);
    // Flagged while the sub-agent runs, so keys typed at the lead's prompt read as no interrupt.
    expect(out.map((update) => update?.background ?? false)).toEqual([
      false,
      false,
      true,
      false,
      true,
      true,
      false,
      false,
    ]);
    // The lead's reply survives on the held turn end.
    expect(out[2]).toMatchObject({ event: 'SubagentRunning', lastAssistantMessage: 'started' });
  });

  it("ends a background sub-agent's dialog when it stops, still flagged while the lead idles", () => {
    // A denied call sends no result, so the sub-agent's stop is all that ends its dialog.
    const call = { ...bash('a1'), tool_use_id: 't1', tool_input: { command: 'curl x' } };
    const ask = {
      hook_event_name: 'PermissionRequest',
      agent_id: 'a1',
      tool_name: 'Bash',
      tool_input: { command: 'curl x' },
    };
    const out = replay([start('a1'), turnEnd, call, ask, stop('a1')]);
    expect(out[3]).toMatchObject({ state: 'waiting', toolUseId: 't1', background: true });
    // Esc at the idle lead's prompt must not read as an interrupt here either.
    expect(out[4]).toMatchObject({ state: 'working', event: 'SubagentStop', background: true });
    // While the lead still works, Esc must still interrupt it.
    const live = replay([start('a1'), call, ask, stop('a1')]);
    expect(live[3]).toMatchObject({ state: 'working', event: 'SubagentStop' });
    expect(live[3]?.background).toBeUndefined();
  });

  it('keeps sub-agents of one launch from holding another open', () => {
    const gate = createSubagentGate();
    gate('launch-1', start('a1'), null);
    expect(gate('launch-2', turnEnd, mapClaudeHookPayload(turnEnd))).toMatchObject({
      state: 'done',
    });
    expect(gate('launch-2', turnEnd, mapClaudeHookPayload(turnEnd))?.background).toBeUndefined();
  });

  it('forgets open sub-agents when a new session starts', () => {
    const startup = { hook_event_name: 'SessionStart', source: 'clear' };
    const out = replay([start('a1'), startup, turnEnd]);
    expect(out.map((update) => update?.state ?? null)).toEqual([null, 'done', 'done']);
  });

  it("resyncs open sub-agents from Claude's background task list", () => {
    // Recorded: a helper's stop lists the sub-agents still running, and a
    // sub-agent's own stop still lists itself.
    const running = (id: string) => [
      { id, type: 'subagent', status: 'running' },
      // A server never holds the turn, so only the sub-agents count here.
      { id: 'shell-1', type: 'shell', status: 'running', command: 'npm run dev' },
    ];
    const lost = replay([start('a1'), { ...stop('helper'), background_tasks: [] }, turnEnd]);
    expect(lost[2]?.state).toBe('done');
    const unseen = replay([{ ...stop('helper'), background_tasks: running('a1') }, turnEnd]);
    expect(unseen[1]?.state).toBe('working');
    const own = replay([start('a1'), { ...stop('a1'), background_tasks: running('a1') }, turnEnd]);
    expect(own[2]?.state).toBe('done');
  });

  it('releases a handed-back sub-agent that Claude keeps listing as running', () => {
    // Recorded from Claude Code 2.1.326: after its hand-back and stop, the
    // sub-agent stays in every later `background_tasks` list as running.
    const listed = [{ id: 'a1', type: 'subagent', status: 'running' }];
    const handback = { ...bash('a1'), tool_name: 'SubagentHandback' };
    const reply = { hook_event_name: 'PreToolUse', tool_name: 'Read' };
    const out = replay([
      start('a1'),
      { ...turnEnd, background_tasks: listed },
      handback,
      { ...stop('a1'), background_tasks: listed },
      reply,
      { ...turnEnd, background_tasks: listed },
      { hook_event_name: 'UserPromptSubmit', prompt: 'commit' },
      { ...turnEnd, background_tasks: listed },
    ]);
    expect(out[5]?.state).toBe('done');
    expect(out[7]?.state).toBe('done');
  });

  it('holds a stopped sub-agent again once it restarts or works on', () => {
    // Captured from Claude Code 2.1.326: the hand-back can also come between two stops.
    const listed = [{ id: 'a1', type: 'subagent', status: 'running' }];
    const handback = { ...bash('a1'), tool_name: 'SubagentHandback' };
    const prompt = { hook_event_name: 'UserPromptSubmit', prompt: 'result' };
    const listedStop = { ...stop('a1'), background_tasks: listed };
    const listedEnd = { ...turnEnd, background_tasks: listed };
    const live = replay([
      start('a1'),
      listedEnd,
      listedStop,
      handback,
      prompt,
      listedStop,
      listedEnd,
    ]);
    expect(live[6]?.state).toBe('done');
    const restarted = replay([start('a1'), listedStop, start('a1'), listedEnd]);
    const resumed = replay([start('a1'), listedEnd, listedStop, bash('a1'), listedEnd]);
    expect(restarted[3]).toMatchObject({ state: 'working', event: 'SubagentRunning' });
    expect(resumed[4]).toMatchObject({ state: 'working', event: 'SubagentRunning' });
  });

  it('flags only a lead that ended its turn, so Esc can still interrupt a live one', () => {
    const leadTool = { hook_event_name: 'PreToolUse', tool_name: 'Read' };
    const out = replay([
      { hook_event_name: 'PreToolUse', tool_name: 'Agent' },
      start('a1'),
      bash('a1'),
      turnEnd,
      bash('a1'),
      leadTool,
      bash('a1'),
    ]);
    expect(out.map((update) => update?.background ?? false)).toEqual([
      false,
      false,
      false,
      true,
      true,
      false,
      false,
    ]);
  });

  it('holds the turn open while a workflow runs and reports its agents', () => {
    // Recorded from Claude Code 2.1.312: between phases Claude lists only the
    // workflow itself, never its agents.
    const workflow = [{ id: 'w1', type: 'workflow', status: 'running', name: 'tiny' }];
    const agentStart = (id: string) => ({ ...start(id), agent_type: 'workflow-subagent' });
    const agentStop = (id: string) => ({
      ...stop(id),
      agent_type: 'workflow-subagent',
      background_tasks: workflow,
    });
    const out = replay([
      { hook_event_name: 'PostToolUse', tool_name: 'Workflow' },
      agentStart('a1'),
      agentStop('a1'),
      { ...turnEnd, background_tasks: workflow },
      idle,
      agentStart('a2'),
      agentStop('a2'),
      { hook_event_name: 'UserPromptSubmit' },
      { ...turnEnd, background_tasks: [] },
    ]);
    expect(out.map((update) => update?.state ?? null)).toEqual([
      'working',
      null,
      null,
      'working',
      'working',
      'working',
      'working',
      'working',
      'done',
    ]);
    expect(out[3]).toMatchObject({
      toolName: 'Workflow',
      detail: 'tiny · 0 running · 1 done',
      lastAssistantMessage: 'started',
      background: true,
    });
    // The idle reminder must not erase the lead's reply from later progress.
    expect(out[4]).toMatchObject({ detail: 'tiny · 0 running · 1 done', background: true });
    expect(out[5]).toMatchObject({
      detail: 'tiny · 1 running · 1 done',
      lastAssistantMessage: 'started',
    });
    expect(out[6]).toMatchObject({ detail: 'tiny · 0 running · 2 done', background: true });
    expect(out[7]?.background).toBeUndefined();
  });

  it('replays an interactive workflow run through to its release', () => {
    // Recorded from an interactive Claude Code 2.1.312 session, helper stops included.
    const listed = {
      background_tasks: [{ id: 'w1', type: 'workflow', status: 'running', name: 'tiny' }],
    };
    const agent = { agent_type: 'workflow-subagent' };
    const out = replay([
      { hook_event_name: 'UserPromptSubmit' },
      { hook_event_name: 'PostToolUse', tool_name: 'Workflow' },
      { ...start('a1'), ...agent },
      { ...stop('a1'), ...agent, ...listed },
      { ...turnEnd, ...listed },
      { ...start('a2'), ...agent },
      { ...stop('helper'), agent_type: '', ...listed },
      { ...stop('a2'), ...agent, ...listed },
      { hook_event_name: 'UserPromptSubmit', prompt: '<task-notification>' },
      { ...turnEnd, background_tasks: [] },
      { ...stop('helper2'), agent_type: '', background_tasks: [] },
    ]);
    expect(out.map((update) => update?.detail ?? update?.state ?? null)).toEqual([
      'working',
      'working',
      null,
      null,
      'tiny · 0 running · 1 done',
      'tiny · 1 running · 1 done',
      'tiny · 1 running · 1 done',
      'tiny · 0 running · 2 done',
      'working',
      'done',
      null,
    ]);
  });

  it('releases a workflow stopped with TaskStop, whose agent never reports a stop', () => {
    // Recorded from Claude Code 2.1.312: no SubagentStop follows the kill.
    const out = replay([
      { hook_event_name: 'PostToolUse', tool_name: 'Workflow' },
      { ...start('a1'), agent_type: 'workflow-subagent' },
      { hook_event_name: 'PostToolUse', tool_name: 'TaskStop' },
      { ...turnEnd, background_tasks: [] },
    ]);
    expect(out[3]?.state).toBe('done');
  });

  it('starts counting afresh for a workflow launched after the last one ended', () => {
    const listing = (name?: string) => [
      { id: 's1', type: 'subagent', status: 'running' },
      ...(name ? [{ id: name, type: 'workflow', status: 'running', name }] : []),
    ];
    const agentStart = (id: string) => ({ ...start(id), agent_type: 'workflow-subagent' });
    const out = replay([
      start('s1'),
      agentStart('a1'),
      { ...stop('a1'), background_tasks: listing('first') },
      { ...turnEnd, background_tasks: listing() },
      agentStart('a2'),
      { ...stop('helper'), background_tasks: listing('second') },
    ]);
    // A plain sub-agent outlives the first workflow, so the hold never lapses.
    expect(out[3]).toMatchObject({ state: 'working', event: 'SubagentRunning' });
    expect(out[3]?.toolName).toBeUndefined();
    expect(out[5]?.detail).toBe('second · 1 running · 0 done');
  });

  it("keeps one workflow agent's prompt visible through its siblings' progress", () => {
    const workflow = [{ id: 'w1', type: 'workflow', status: 'running', name: 'tiny' }];
    const agent = { agent_type: 'workflow-subagent' };
    const result = (id: string, toolUseId: string) => ({
      hook_event_name: 'PostToolUse',
      agent_id: id,
      tool_use_id: toolUseId,
    });
    const out = replay([
      { ...start('a1'), ...agent },
      { ...start('a2'), ...agent },
      { ...turnEnd, background_tasks: workflow },
      { ...bash('a1'), tool_use_id: 't1', tool_input: { command: 'rm -rf dist' } },
      // As Claude Code sends it: no tool_use_id.
      {
        hook_event_name: 'PermissionRequest',
        agent_id: 'a1',
        tool_name: 'Bash',
        tool_input: { command: 'rm -rf dist' },
      },
      { ...stop('a2'), ...agent, background_tasks: workflow },
      result('a3', 't2'),
      { ...start('a3'), ...agent },
      result('a1', 't1'),
    ]);
    expect(out[4]).toMatchObject({ state: 'waiting', toolUseId: 't1', background: true });
    // Sibling progress says nothing; a sibling's result is left to the reducer to ignore.
    expect(out[5]).toBeNull();
    expect(out[6]).toMatchObject({ event: 'PostToolUse', toolUseId: 't2' });
    expect(out[7]).toBeNull();
    // The prompt's own result ends it, and progress resumes.
    expect(out[8]).toMatchObject({ toolName: 'Workflow', detail: 'tiny · 2 running · 1 done' });
  });

  it("keeps one workflow agent's prompt through a sibling's tool call", () => {
    const workflow = [{ id: 'w1', type: 'workflow', status: 'running', name: 'tiny' }];
    const agent = { agent_type: 'workflow-subagent' };
    const out = replay([
      { ...start('a1'), ...agent },
      { ...start('a2'), ...agent },
      { ...turnEnd, background_tasks: workflow },
      { ...bash('a1'), tool_use_id: 't1', tool_input: { command: 'rm -rf dist' } },
      {
        hook_event_name: 'PermissionRequest',
        agent_id: 'a1',
        tool_name: 'Bash',
        tool_input: { command: 'rm -rf dist' },
      },
      { hook_event_name: 'PreToolUse', agent_id: 'a2', tool_name: 'Read', tool_use_id: 't2' },
    ]);
    // Passed on for the reducer to ignore, not replaced by progress that would end the prompt.
    expect(out[5]).toMatchObject({ event: 'PreToolUse', subagentId: 'a2', background: true });
  });

  it('holds the turn open while a background shell command runs', () => {
    const shell = (status: string) => ({
      id: 'b1',
      type: 'shell',
      status,
      description: 'Run e2e tests',
      command: 'npx playwright test --project=chromium',
    });
    const out = replay([
      { ...turnEnd, background_tasks: [shell('running')] },
      idle,
      // Claude Code wakes the lead when the command exits.
      { hook_event_name: 'UserPromptSubmit', prompt: '<task-notification>' },
      { ...turnEnd, background_tasks: [shell('completed')] },
    ]);
    expect(out[0]).toMatchObject({
      state: 'working',
      toolName: 'Bash',
      detail: 'background: Run e2e tests',
      lastAssistantMessage: 'started',
      background: true,
    });
    expect(out[1]).toMatchObject({ state: 'working', detail: 'background: Run e2e tests' });
    expect(out[2]?.state).toBe('working');
    expect(out[3]?.state).toBe('done');
  });

  it('holds the turn open while a background MCP tool call runs', () => {
    // As Claude Code 2.1.321 lists an MCP tool call it moved to the background.
    const call = (status: string) => ({
      id: 'm1',
      type: 'MCP task',
      status,
      description: 'Build the report',
      server: 'reports',
      tool: 'build_report',
    });
    const out = replay([
      { ...turnEnd, background_tasks: [call('running')] },
      idle,
      { hook_event_name: 'UserPromptSubmit', prompt: '<task-notification>' },
      { ...turnEnd, background_tasks: [call('completed')] },
    ]);
    expect(out[0]).toMatchObject({
      state: 'working',
      toolName: 'build_report',
      detail: 'background: Build the report',
      background: true,
    });
    expect(out[1]?.state).toBe('working');
    expect(out[3]?.state).toBe('done');
  });

  it('does not hold the turn open for a monitor, which runs until stopped', () => {
    const monitor = { id: 'w1', type: 'monitor', status: 'running', server: 'ci', tool: 'watch' };
    const out = replay([{ ...turnEnd, background_tasks: [monitor] }]);
    expect(out[0]?.state).toBe('done');
  });

  it('keeps holding while a shell outlives a sub-agent, naming every shell', () => {
    const shell = (id: string, description?: string) => ({
      id,
      type: 'shell',
      status: 'running',
      description,
      command: 'npm test',
    });
    const out = replay([
      start('a1'),
      { ...turnEnd, background_tasks: [{ id: 'a1', type: 'subagent', status: 'running' }] },
      { ...stop('a1'), background_tasks: [shell('b1', 'Unit tests'), shell('b2')] },
      // A new prompt ends, and the shells still run.
      { hook_event_name: 'UserPromptSubmit', prompt: 'next' },
      { ...turnEnd, background_tasks: [shell('b2')] },
    ]);
    // The sub-agent's stop is silent: the shell keeps the turn held.
    expect(out[2]).toBeNull();
    expect(out[4]).toMatchObject({ state: 'working', detail: 'background: npm test' });
    const both = replay([{ ...turnEnd, background_tasks: [shell('b1', 'Unit'), shell('b2')] }]);
    expect(both[0]?.detail).toBe('background: Unit +1');
    const long = { ...shell('b3'), command: `npx playwright test\n${'x'.repeat(300)}` };
    const clipped = replay([{ ...turnEnd, background_tasks: [long] }])[0]?.detail ?? '';
    expect(clipped).toMatch(/^background: npx playwright test x+…$/);
    expect(clipped).toHaveLength(200);
  });

  it('reports a failed turn even while background work runs', () => {
    const shell = { id: 'b1', type: 'shell', status: 'running', command: 'npm test' };
    const failure = { hook_event_name: 'StopFailure', error: 'overloaded' };
    const out = replay([{ ...failure, background_tasks: [shell] }]);
    expect(out[0]).toMatchObject({ state: 'done', event: 'StopFailure', detail: 'overloaded' });
  });

  it('does not hold the turn open for a background server', () => {
    const shell = [
      {
        id: 'b1',
        type: 'shell',
        status: 'running',
        description: 'x',
        command: 'npx vite --port 5199',
      },
    ];
    expect(replay([{ ...turnEnd, background_tasks: shell }])[0]?.state).toBe('done');
  });

  it('does not hold the turn open for a Monitor watcher', () => {
    // Claude Code 2.1.322 lists a Monitor's command as a plain `shell` task.
    const command = 'while true; do gh pr list; sleep 30; done';
    const monitor = {
      hook_event_name: 'PostToolUse',
      tool_name: 'Monitor',
      tool_input: { command },
    };
    const watcher = { id: 'b1', type: 'shell', status: 'running', description: 'PRs', command };
    const tests = { id: 'b2', type: 'shell', status: 'running', command: 'npm test' };
    const out = replay([
      monitor,
      { ...turnEnd, background_tasks: [watcher] },
      idle,
      // A real command beside the watcher still holds the turn, under its own name.
      { ...turnEnd, background_tasks: [watcher, tests] },
      { ...turnEnd, background_tasks: [watcher] },
    ]);
    expect(out.map((update) => update?.state)).toEqual([
      'working',
      'done',
      'done',
      'working',
      'done',
    ]);
    expect(out[3]?.detail).toBe('background: npm test');
    // Claude clips a listed command at 1000 characters.
    const long = `until grep -q done log; do sleep 5; done # ${'x'.repeat(1200)}`;
    const clipped = {
      ...watcher,
      command: `${long.slice(0, 1000)}… [+${long.length - 1000} chars]`,
    };
    const longOut = replay([
      { ...monitor, tool_input: { command: long } },
      { ...turnEnd, background_tasks: [clipped] },
    ]);
    expect(longOut[1]?.state).toBe('done');
  });

  it('holds for the same command once its Monitor is gone', () => {
    const command = 'npm test';
    const monitor = {
      hook_event_name: 'PostToolUse',
      tool_name: 'Monitor',
      tool_input: { command },
    };
    const shell = { id: 'b1', type: 'shell', status: 'running', command };
    const out = replay([
      monitor,
      { ...turnEnd, background_tasks: [] },
      { ...turnEnd, background_tasks: [shell] },
    ]);
    expect(out[2]?.state).toBe('working');
    // A Monitor call that was denied never ran, so it excuses nothing.
    const denied = replay([
      { ...monitor, hook_event_name: 'PreToolUse' },
      { ...turnEnd, background_tasks: [shell] },
    ]);
    expect(denied[1]?.state).toBe('working');
  });

  it('passes questions through while a sub-agent runs', () => {
    const ask = { hook_event_name: 'Notification', notification_type: 'permission_prompt' };
    expect(replay([start('a1'), ask])[1]?.state).toBe('waiting');
  });
});

describe('createSubagentGate running', () => {
  it('lists running sub-agents and background commands, but not servers, until they end', () => {
    const gate = createSubagentGate();
    const feed = (payload: Record<string, unknown>) => {
      gate('launch-1', payload, mapClaudeHookPayload(payload));
      return gate.running('launch-1');
    };
    expect(feed(start('a1'))).toEqual([{ id: 'a1', kind: 'subagent' }]);
    const tests = { id: 'b1', type: 'shell', status: 'running', command: 'npm test' };
    const server = { id: 'b2', type: 'shell', status: 'running', command: 'npm run dev' };
    const listed = { id: 'a1', type: 'subagent', status: 'running' };
    expect(feed({ ...turnEnd, background_tasks: [listed, tests, server] })).toEqual([
      { id: 'a1', kind: 'subagent' },
      { id: 'b1', kind: 'process' },
    ]);
    expect(feed(stop('a1'))).toEqual([{ id: 'b1', kind: 'process' }]);
    expect(feed({ ...turnEnd, background_tasks: [server] })).toEqual([]);
    expect(gate.running('other-launch')).toEqual([]);
  });
});

describe('createSubagentGate running, before Claude lists the work', () => {
  const background = (id: string, command: string) => ({
    hook_event_name: 'PostToolUse',
    tool_name: 'Bash',
    tool_input: { command, run_in_background: true },
    tool_response: { stdout: '', backgroundTaskId: id },
  });

  it('shows a background command from its start, without holding the turn open', () => {
    const gate = createSubagentGate();
    const feed = (payload: Record<string, unknown>) =>
      gate('launch-1', payload, mapClaudeHookPayload(payload));
    feed(background('b1', 'npm test'));
    // A dev server never ends, so it is no running work.
    feed(background('b2', 'npm run dev'));
    expect(gate.running('launch-1')).toEqual([{ id: 'b1', kind: 'process' }]);
    // The turn ends as it would without it: only Claude's list holds it open.
    expect(feed(turnEnd)?.state).toBe('done');
    // Claude's own list replaces what was seen starting.
    const tests = { id: 'b1', type: 'shell', status: 'running', command: 'npm test' };
    feed({ ...turnEnd, background_tasks: [tests] });
    expect(gate.running('launch-1')).toEqual([{ id: 'b1', kind: 'process' }]);
    feed({ ...turnEnd, background_tasks: [] });
    expect(gate.running('launch-1')).toEqual([]);
  });

  it('forgets started commands when a new session starts', () => {
    const gate = createSubagentGate();
    const payloads = [background('b1', 'npm test'), { hook_event_name: 'SessionStart' }];
    for (const payload of payloads) gate('launch-1', payload, mapClaudeHookPayload(payload));
    expect(gate.running('launch-1')).toEqual([]);
  });

  it('counts a workflow once: as its running agents, or itself between them', () => {
    const gate = createSubagentGate();
    const feed = (payload: Record<string, unknown>) =>
      gate('launch-1', payload, mapClaudeHookPayload(payload));
    const flow = [{ id: 'w1', type: 'workflow', status: 'running', name: 'tiny' }];
    const agentStart = { ...start('a1'), agent_type: 'workflow-subagent' };
    feed(agentStart);
    feed({ ...turnEnd, background_tasks: flow });
    expect(gate.running('launch-1')).toEqual([{ id: 'a1', kind: 'subagent' }]);
    feed({ ...stop('a1'), agent_type: 'workflow-subagent', background_tasks: flow });
    expect(gate.running('launch-1')).toEqual([{ id: 'w1', kind: 'subagent' }]);
  });
});
