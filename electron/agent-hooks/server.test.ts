import type { AgentBackgroundWork } from '../shared/background-work.js';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { startAgentHookServer, type AgentHookServer } from './server.js';
import { registerAgentLaunch, retireAgentLaunch } from './observations.js';
import {
  transitionAgentHookStatus,
  type AgentHookEventPayload,
  type ReducedAgentHookStatus,
} from './status.js';

function tokenFrom(dir: string): string {
  const match = fs.readFileSync(path.join(dir, 'endpoint.env'), 'utf8').match(/TOKEN=(.+)/);
  if (!match) throw new Error('endpoint.env has no token');
  return match[1];
}

describe('startAgentHookServer', () => {
  let dir: string;
  let server: AgentHookServer;
  let events: AgentHookEventPayload[];
  let usage: unknown[];
  let codexEvents: AgentHookEventPayload[];
  let work: AgentBackgroundWork[];
  let prompts: unknown[];
  let userStopped: Mock<(agentId: string, turnStart?: number) => boolean>;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hooks-'));
    events = [];
    usage = [];
    codexEvents = [];
    work = [];
    prompts = [];
    userStopped = vi.fn(() => true);
    registerAgentLaunch({ agentId: 'agent-1', taskId: 'task-1', launchId: 'launch-1' });
    registerAgentLaunch({ agentId: 'agent-sh', taskId: 'task-sh', launchId: 'launch-sh' });
    server = await startAgentHookServer({
      dir,
      onEvent: (e) => events.push(e),
      onUsage: (p) => usage.push(p),
      onCodexEvent: (e) => codexEvents.push(e),
      onBackgroundWork: (w) => work.push(w),
      onPrompt: (p) => prompts.push(p),
      userStopped,
      now: () => 1234,
    });
  });

  afterEach(async () => {
    await server.close();
    retireAgentLaunch('agent-1', 'launch-1');
    retireAgentLaunch('agent-sh', 'launch-sh');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function post(
    body: string,
    headers: Record<string, string> = {},
    url = '/hook/claude',
  ): Promise<number> {
    const res = await fetch(`http://127.0.0.1:${server.port}${url}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body,
    });
    return res.status;
  }

  it('writes the endpoint file, script, and settings pointing at the script', () => {
    const endpoint = fs.readFileSync(path.join(dir, 'endpoint.env'), 'utf8');
    expect(endpoint).toContain(`PARALLEL_CODE_HOOK_PORT=${server.port}\n`);
    // Windows has no Unix permission bits; stat reports only 0o666 or 0o444.
    if (process.platform !== 'win32')
      expect(fs.statSync(server.hookScriptPath).mode & 0o111).not.toBe(0);
    const settingsPath = server.claudeSettingsPath(dir, { CLAUDE_CONFIG_DIR: dir });
    const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    expect(settings.hooks.Stop[0].hooks[0].command).toContain(server.hookScriptPath);
    expect(settings.statusLine.command).toBe(`/bin/sh '${server.statusLineScriptPath}'`);
  });

  it("wraps the user's own status line, and leaves an unreadable one alone", () => {
    const configDir = path.join(dir, 'config');
    const cwd = path.join(dir, 'work');
    fs.mkdirSync(configDir);
    fs.mkdirSync(path.join(cwd, '.claude'), { recursive: true });
    const env = { CLAUDE_CONFIG_DIR: configDir };
    fs.writeFileSync(
      path.join(configDir, 'settings.json'),
      JSON.stringify({ statusLine: { type: 'command', command: 'echo user', padding: 2 } }),
    );
    const read = (): { statusLine?: { command: string; padding?: number } } =>
      JSON.parse(fs.readFileSync(server.claudeSettingsPath(cwd, env), 'utf8'));
    expect(read().statusLine).toEqual({
      type: 'command',
      command: `/bin/sh '${server.statusLineScriptPath}' 'echo user'`,
      padding: 2,
    });
    fs.writeFileSync(
      path.join(cwd, '.claude', 'settings.local.json'),
      JSON.stringify({ statusLine: { type: 'command', command: 'echo local' } }),
    );
    expect(read().statusLine?.command).toContain("'echo local'");
    fs.writeFileSync(path.join(cwd, '.claude', 'settings.json'), '{ broken');
    expect(read().statusLine).toBeUndefined();
    expect(read()).toHaveProperty('hooks.Stop');
  });

  it('hands authenticated status line payloads to onUsage without an agent identity', async () => {
    const body = JSON.stringify({ rate_limits: { five_hour: { used_percentage: 5 } } });
    expect(await post(body, {}, '/usage/claude')).toBe(403);
    expect(
      await post(body, { 'x-parallel-code-hook-token': tokenFrom(dir) }, '/usage/claude'),
    ).toBe(204);
    await vi.waitFor(() => expect(usage).toHaveLength(1));
    expect(usage[0]).toEqual(JSON.parse(body));
    expect(events).toHaveLength(0);
  });

  it('forwards an authenticated event stamped with agent, task, and time', async () => {
    const status = await post(
      JSON.stringify({ hook_event_name: 'Stop', last_assistant_message: 'All done' }),
      {
        'x-parallel-code-hook-token': tokenFrom(dir),
        'x-parallel-code-agent-id': 'agent-1',
        'x-parallel-code-task-id': 'task-1',
        'x-parallel-code-launch-id': 'launch-1',
      },
    );
    expect(status).toBe(204);
    await vi.waitFor(() => expect(events).toHaveLength(1));
    expect(events[0]).toEqual({
      state: 'done',
      event: 'Stop',
      lastAssistantMessage: 'All done',
      agentId: 'agent-1',
      taskId: 'task-1',
      launchId: 'launch-1',
      at: 1234,
    });
  });

  it('drops missing, foreign-task, retired, and replaced launch identities', async () => {
    const auth = {
      'x-parallel-code-hook-token': tokenFrom(dir),
      'x-parallel-code-agent-id': 'agent-1',
      'x-parallel-code-task-id': 'task-1',
    };
    const body = JSON.stringify({ hook_event_name: 'Stop' });
    expect(await post(body, auth)).toBe(204);
    expect(await post(body, { ...auth, 'x-parallel-code-launch-id': 'wrong' })).toBe(204);
    expect(
      await post(body, {
        ...auth,
        'x-parallel-code-launch-id': 'launch-1',
        'x-parallel-code-task-id': 'wrong',
      }),
    ).toBe(204);
    retireAgentLaunch('agent-1', 'launch-1');
    expect(await post(body, { ...auth, 'x-parallel-code-launch-id': 'launch-1' })).toBe(204);
    registerAgentLaunch({ agentId: 'agent-1', taskId: 'task-1', launchId: 'launch-2' });
    try {
      expect(await post(body, { ...auth, 'x-parallel-code-launch-id': 'launch-1' })).toBe(204);
      expect(events).toHaveLength(0);
      await post(body, { ...auth, 'x-parallel-code-launch-id': 'launch-2' });
      await vi.waitFor(() => expect(events).toHaveLength(1));
    } finally {
      retireAgentLaunch('agent-1', 'launch-2');
    }
  });

  it.each(['claudeHook', 'codexHook'])(
    'passes on the text of a prompt that a %s reports, but not in its status event',
    async (hook) => {
      const script = hook === 'codexHook' ? server.codexHookScriptPath : server.hookScriptPath;
      const prompt = '[Sub-task update — 1 task(s) completed]\n\n- "é" ready\n';
      await runHookScript(script, { hook_event_name: 'UserPromptSubmit', prompt });
      await runHookScript(script, { hook_event_name: 'Stop', prompt: 'not a submitted prompt' });

      await vi.waitFor(() => expect(events).toHaveLength(2));
      expect(prompts).toEqual([{ agentId: 'agent-sh', taskId: 'task-sh', prompt }]);
      expect(JSON.stringify(events)).not.toContain('Sub-task update');
    },
  );

  it('passes on no prompt from an earlier launch of the agent', async () => {
    const report = (launchId: string, prompt: unknown) =>
      post(JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt }), {
        'x-parallel-code-hook-token': tokenFrom(dir),
        'x-parallel-code-agent-id': 'agent-1',
        'x-parallel-code-task-id': 'task-1',
        'x-parallel-code-launch-id': launchId,
      });
    registerAgentLaunch({ agentId: 'agent-1', taskId: 'task-1', launchId: 'launch-2' });
    try {
      await report('launch-1', 'sent before the restart');
      await report('launch-2', { not: 'text' });
      await report('launch-2', 'sent after the restart');
      await vi.waitFor(() => expect(events).toHaveLength(2));
      expect(prompts).toEqual([
        { agentId: 'agent-1', taskId: 'task-1', prompt: 'sent after the restart' },
      ]);
    } finally {
      retireAgentLaunch('agent-1', 'launch-2');
    }
  });

  it('keeps the turn open until a background sub-agent stops', async () => {
    const auth = {
      'x-parallel-code-hook-token': tokenFrom(dir),
      'x-parallel-code-agent-id': 'agent-1',
      'x-parallel-code-task-id': 'task-1',
      'x-parallel-code-launch-id': 'launch-1',
    };
    const send = (body: Record<string, unknown>) => post(JSON.stringify(body), auth);
    await send({ hook_event_name: 'SubagentStart', agent_id: 'sub-1' });
    await send({ hook_event_name: 'Stop' });
    await send({ hook_event_name: 'SubagentStop', agent_id: 'sub-1' });
    await send({ hook_event_name: 'Stop', last_assistant_message: 'All done' });
    await vi.waitFor(() => expect(events).toHaveLength(2));
    expect(events.map((e) => [e.state, e.background ?? false])).toEqual([
      ['working', true],
      ['done', false],
    ]);
    expect(events[1]?.lastAssistantMessage).toBe('All done');
  });

  it('reports a running sub-agent when it starts and when it stops, though neither changes status', async () => {
    const auth = {
      'x-parallel-code-hook-token': tokenFrom(dir),
      'x-parallel-code-agent-id': 'agent-1',
      'x-parallel-code-task-id': 'task-1',
      'x-parallel-code-launch-id': 'launch-1',
    };
    await post(JSON.stringify({ hook_event_name: 'SubagentStart', agent_id: 'sub-1' }), auth);
    await post(JSON.stringify({ hook_event_name: 'SubagentStop', agent_id: 'sub-1' }), auth);
    await vi.waitFor(() => expect(work).toHaveLength(2));
    expect(work).toEqual([
      { agentId: 'agent-1', work: [{ id: 'sub-1', kind: 'subagent', since: 1234 }] },
      { agentId: 'agent-1', work: [] },
    ]);
    expect(events).toEqual([]);
  });

  /** Posts each payload for agent-1 and returns the reduced status after it,
   *  as `state` or, while waiting, `waiting prompt toolUseId`. */
  async function statesAfter(payloads: Record<string, unknown>[]): Promise<string[]> {
    const auth = {
      'x-parallel-code-hook-token': tokenFrom(dir),
      'x-parallel-code-agent-id': 'agent-1',
      'x-parallel-code-task-id': 'task-1',
      'x-parallel-code-launch-id': 'launch-1',
    };
    let status: ReducedAgentHookStatus | undefined;
    const states: string[] = [];
    for (const payload of payloads) {
      const seen = events.length;
      await post(JSON.stringify(payload), auth);
      for (const event of events.slice(seen)) status = transitionAgentHookStatus(status, event);
      states.push(
        status?.state === 'waiting'
          ? `waiting ${status.prompt} ${status.toolUseId}`
          : (status?.state ?? 'none'),
      );
    }
    return states;
  }
  const prompt = { hook_event_name: 'UserPromptSubmit', prompt: 'go' };
  const sub = (agentId?: string) => (agentId ? { agent_id: agentId } : {});
  const call = (id: string, tool: string, input: unknown, agentId?: string) => ({
    hook_event_name: 'PreToolUse',
    tool_name: tool,
    tool_input: input,
    tool_use_id: id,
    ...sub(agentId),
  });
  const done = (id: string, tool: string, agentId?: string) => ({
    hook_event_name: 'PostToolUse',
    tool_name: tool,
    tool_use_id: id,
    ...sub(agentId),
  });
  // As Claude Code sends it: no tool_use_id.
  const ask = (tool: string, input: unknown, agentId?: string) => ({
    hook_event_name: 'PermissionRequest',
    tool_name: tool,
    tool_input: input,
    ...sub(agentId),
  });

  it("keeps a permission dialog open through a parallel call's result", async () => {
    expect(
      await statesAfter([
        prompt,
        call('b1', 'Bash', { command: 'rm -rf dist' }),
        call('b2', 'Bash', { command: 'npm test' }),
        ask('Bash', { command: 'rm -rf dist' }),
        done('b2', 'Bash'),
        done('b1', 'Bash'),
      ]),
    ).toEqual([
      'working',
      'working',
      'working',
      'waiting permission b1',
      'waiting permission b1',
      'working',
    ]);
  });

  it("keeps a sub-agent's permission dialog open through another sub-agent's tool calls", async () => {
    const explore = (id: string) => ({
      hook_event_name: 'SubagentStart',
      agent_id: id,
      agent_type: 'Explore',
    });
    expect(
      await statesAfter([
        prompt,
        explore('a1'),
        explore('a2'),
        call('t1', 'Bash', { command: 'git status' }, 'a1'),
        ask('Bash', { command: 'git status' }, 'a1'),
        call('t2', 'Read', { file_path: '/w/a.ts' }, 'a2'),
        { hook_event_name: 'Notification', notification_type: 'permission_prompt' },
        done('t2', 'Read', 'a2'),
        done('t1', 'Bash', 'a1'),
      ]),
    ).toEqual([
      'working',
      'working',
      'working',
      'working',
      'waiting permission t1',
      'waiting permission t1',
      'waiting permission t1',
      'waiting permission t1',
      'working',
    ]);
  });

  it("ends a sub-agent's permission dialog when that sub-agent stops, as a denied call has no result", async () => {
    const lifecycle = (event: string) => ({
      hook_event_name: event,
      agent_id: 'a1',
      agent_type: 'Explore',
    });
    expect(
      await statesAfter([
        prompt,
        lifecycle('SubagentStart'),
        call('t1', 'Bash', { command: 'rm -rf dist' }, 'a1'),
        ask('Bash', { command: 'rm -rf dist' }, 'a1'),
        lifecycle('SubagentStop'),
        call('l1', 'Read', { file_path: '/w/a.ts' }),
      ]),
    ).toEqual(['working', 'working', 'working', 'waiting permission t1', 'working', 'working']);
  });

  it('rejects a missing or wrong token without leaking anything', async () => {
    expect(await post('{}', { 'x-parallel-code-agent-id': 'a' })).toBe(403);
    expect(
      await post('{}', { 'x-parallel-code-hook-token': 'nope', 'x-parallel-code-agent-id': 'a' }),
    ).toBe(403);
    expect(events).toHaveLength(0);
  });

  it('still answers 204 for garbage or unmapped payloads and drops them', async () => {
    const auth = { 'x-parallel-code-hook-token': tokenFrom(dir), 'x-parallel-code-agent-id': 'a' };
    expect(await post('not json', auth)).toBe(204);
    expect(await post(JSON.stringify({ hook_event_name: 'PreCompact' }), auth)).toBe(204);
    expect(events).toHaveLength(0);
  });

  it('ignores events with no agent id, which cannot be attributed', async () => {
    expect(
      await post(JSON.stringify({ hook_event_name: 'Stop' }), {
        'x-parallel-code-hook-token': tokenFrom(dir),
      }),
    ).toBe(204);
    expect(events).toHaveLength(0);
  });

  it('404s anything that is not the hook route', async () => {
    expect(await post('{}', { 'x-parallel-code-hook-token': tokenFrom(dir) }, '/other')).toBe(404);
  });

  // Windows has no Unix permission bits to tighten.
  it.skipIf(process.platform === 'win32')(
    'tightens permissions left loose by a previous launch',
    async () => {
      const loose = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hooks-loose-'));
      fs.chmodSync(loose, 0o755);
      fs.writeFileSync(path.join(loose, 'endpoint.env'), 'stale', { mode: 0o644 });
      const second = await startAgentHookServer({
        dir: loose,
        onEvent: () => undefined,
        onPrompt: () => undefined,
        userStopped,
      });
      try {
        expect(fs.statSync(loose).mode & 0o777).toBe(0o700);
        expect(fs.statSync(path.join(loose, 'endpoint.env')).mode & 0o777).toBe(0o600);
      } finally {
        await second.close();
        fs.rmSync(loose, { recursive: true, force: true });
      }
    },
  );

  it('rejects instead of crashing when the hook directory cannot be written', async () => {
    const blocked = path.join(dir, 'not-a-dir');
    fs.writeFileSync(blocked, '');
    await expect(
      startAgentHookServer({
        dir: path.join(blocked, 'child'),
        onEvent: () => undefined,
        onPrompt: () => undefined,
        userStopped,
      }),
    ).rejects.toThrow();
  });

  it('hands the PTY layer the env the script needs', () => {
    expect(server.buildPtyEnv('agent-9', 'task-9', 'launch-9')).toEqual({
      PARALLEL_CODE_HOOK_ENDPOINT: path.join(dir, 'endpoint.env'),
      PARALLEL_CODE_AGENT_ID: 'agent-9',
      PARALLEL_CODE_TASK_ID: 'task-9',
      PARALLEL_CODE_LAUNCH_ID: 'launch-9',
    });
  });

  async function runHookScript(script: string, payload: unknown): Promise<string> {
    const { execFile } = await import('child_process');
    const env = {
      ...process.env,
      ...server.buildPtyEnv('agent-sh', 'task-sh', 'launch-sh'),
    };
    return new Promise<string>((resolve, reject) => {
      const child = execFile('/bin/sh', [script], { env }, (err, out) =>
        err ? reject(err) : resolve(out),
      );
      child.stdin?.end(JSON.stringify(payload));
    });
  }

  it('round-trips through the generated shell script itself', async () => {
    const stdout = await runHookScript(server.hookScriptPath, {
      hook_event_name: 'UserPromptSubmit',
    });
    expect(stdout).toBe('{}\n');
    await vi.waitFor(() => expect(events).toHaveLength(1));
    expect(events[0]).toMatchObject({ state: 'working', agentId: 'agent-sh', taskId: 'task-sh' });
  });

  it('takes Codex events through its own script and route', async () => {
    // Only Codex reports an interrupt; the Claude route has no such event.
    const interrupt = { hook_event_name: 'Interrupt' };
    expect(await runHookScript(server.hookScriptPath, interrupt)).toBe('{}\n');
    expect(await runHookScript(server.codexHookScriptPath, interrupt)).toBe('{}\n');
    await vi.waitFor(() => expect(events).toHaveLength(1));
    expect(events[0]).toMatchObject({
      state: 'done',
      event: 'Interrupt',
      agentId: 'agent-sh',
      taskId: 'task-sh',
      launchId: 'launch-sh',
    });
    // Codex events are also handed on by themselves, for what only Codex needs.
    expect(codexEvents).toEqual(events);
    await runHookScript(server.hookScriptPath, { hook_event_name: 'UserPromptSubmit' });
    await vi.waitFor(() => expect(events).toHaveLength(2));
    expect(codexEvents).toHaveLength(1);
  });

  // Codex sends no notification that could stand in for a lost request.
  it.each([100_000, 2_000_000])(
    'reports a permission request for a file of %i characters as waiting',
    async (length) => {
      await runHookScript(server.codexHookScriptPath, {
        hook_event_name: 'PermissionRequest',
        tool_name: 'apply_patch',
        tool_input: { command: 'x'.repeat(length) },
      });
      await vi.waitFor(() => expect(events).toHaveLength(1));
      expect(events[0]).toMatchObject({
        state: 'waiting',
        prompt: 'permission',
        toolName: 'apply_patch',
      });
    },
  );

  it('reports a turn that Codex ended itself as failed, and one the user stopped as before', async () => {
    const report = (hook_event_name: string) =>
      runHookScript(server.codexHookScriptPath, { hook_event_name });
    // Its automatic review does that after refusing several requests.
    userStopped.mockReturnValue(false);
    await report('UserPromptSubmit');
    await report('Interrupt');
    await vi.waitFor(() => expect(events).toHaveLength(2));
    expect(events[1]).toMatchObject({
      state: 'done',
      event: 'StopFailure',
      detail: 'Codex ended the turn itself',
    });
    // The prompt that began the turn is no key press during it.
    expect(userStopped).toHaveBeenCalledWith('agent-sh', 1234);
    userStopped.mockReturnValue(true);
    await report('Interrupt');
    await vi.waitFor(() => expect(events).toHaveLength(3));
    expect(events[2]).toMatchObject({ state: 'done', event: 'Interrupt' });
  });

  async function runStatusLine(input: unknown, userCommand?: string): Promise<string> {
    const { execFile } = await import('child_process');
    const env = { ...process.env, ...server.buildPtyEnv('agent-sh', 'task-sh', 'launch-sh') };
    const args = [server.statusLineScriptPath, ...(userCommand ? [userCommand] : [])];
    return new Promise<string>((resolve, reject) => {
      const child = execFile('/bin/sh', args, { env }, (err, out) =>
        err ? reject(err) : resolve(out),
      );
      child.stdin?.end(JSON.stringify(input));
    });
  }

  it("reports rate limits through the status line script, then prints the user's line", async () => {
    const input = { model: { id: 'm' }, rate_limits: { five_hour: { used_percentage: 7 } } };
    const out = await runStatusLine(
      input,
      // The user's command sees the same payload, but not the app's token.
      `wc -c | tr -d ' '; printf '%s' "\${PARALLEL_CODE_HOOK_TOKEN-none}"`,
    );
    expect(out).toBe(`${JSON.stringify(input).length}\nnone`);
    await vi.waitFor(() => expect(usage).toHaveLength(1));
    expect(usage[0]).toEqual(input);
  });

  it('prints nothing and posts nothing without rate limits or a user status line', async () => {
    expect(await runStatusLine({ model: { id: 'm' } })).toBe('');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(usage).toHaveLength(0);
  });
});
