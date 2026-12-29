import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConsultRun } from '../ipc/ask-code.js';
import type { ConsultView } from '../shared/consult.js';
import { ConsultError, ConsultService, type ConsultDeps } from './consult.js';
import { consultBridge } from './consult-register.js';

vi.mock('electron', () => ({ ipcMain: {} }));
vi.mock('../ipc/ask-code.js', () => ({}));
vi.mock('./consult-notice.js', () => ({}));

type Send = (msg: unknown) => void;

function take<T>(map: Map<string, T>, key: string): T {
  const value = map.get(key);
  if (!value) throw new Error(`No run for ${key}`);
  return value;
}

function setup(overrides: Partial<ConsultDeps> = {}) {
  const runs = new Map<string, { run: ConsultRun; send: Send }>();
  const changes: Array<{ taskId: string; consults: ConsultView[] }> = [];
  let n = 0;
  const deps: ConsultDeps = {
    run: vi.fn((run: ConsultRun, send: Send) => runs.set(run.requestId, { run, send })),
    cancel: vi.fn(),
    resolve: vi.fn(async () => ({ cwd: '/work/tree', projectId: 'p1' })),
    isTaskClosing: () => false,
    changed: (taskId, consults) => changes.push({ taskId, consults }),
    newId: () => `c${++n}`,
    now: () => 1000,
    ...overrides,
  };
  return { service: new ConsultService(deps), deps, runs, changes };
}

const caller = { taskId: 't1', agentId: 'a1' };
const ask = (requestId = 'r1', question = 'Is this right?') => ({
  agent: 'codex',
  question,
  requestId,
});

describe('ConsultService', () => {
  describe('waiting for a result', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('can wait again after timing out without starting another review', async () => {
      vi.useFakeTimers();
      const { service, runs, deps } = setup();
      const { consultId } = await service.start(caller, ask());
      const call = consultBridge(service);
      const read = () => call(caller, { action: 'result', consultId, waitMs: 30_000 });
      const first = read();
      expect(vi.getTimerCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(30_000);
      await expect(first).resolves.toEqual({ id: consultId, state: 'running' });
      const second = read();
      const { send } = take(runs, consultId);
      send({ type: 'chunk', text: 'Done' });
      send({ type: 'done', exitCode: 0 });
      const result = await second;
      expect(result).toMatchObject({
        state: 'answered',
        answer: 'Done',
        notice: 'none',
      });
      expect(result).not.toHaveProperty('question');
      expect(service.list(caller.taskId)[0].question).toBe(ask().question);
      expect(service.pendingNotice(consultId)).toBeNull();
      expect(deps.run).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    });

    it.each(['failed', 'cancelled'] as const)(
      'wakes on %s and consumes the caller’s notice',
      async (state) => {
        const { service, runs } = setup();
        const { consultId } = await service.start(caller, ask());
        const result = service.result(caller, consultId, 30_000);
        if (state === 'failed') take(runs, consultId).send({ type: 'done', exitCode: 1 });
        else service.cancel('t1', consultId, 'user');
        await expect(result).resolves.toMatchObject({
          state,
          notice: 'none',
          error: expect.any(String),
        });
      },
    );

    it('leaves the consult and its notice intact if the caller stops waiting', async () => {
      vi.useFakeTimers();
      const { service, runs } = setup();
      const { consultId } = await service.start(caller, ask());
      const controller = new AbortController();
      const result = service.result({ ...caller, signal: controller.signal }, consultId, 30_000);
      controller.abort();
      await expect(result).rejects.toMatchObject({ name: 'AbortError' });
      expect(vi.getTimerCount()).toBe(0);
      take(runs, consultId).send({ type: 'done', exitCode: 1 });
      expect(service.pendingNotice(consultId)?.agentId).toBe(caller.agentId);
    });

    it('releases waiting readers when the task closes', async () => {
      const { service } = setup();
      const { consultId } = await service.start(caller, ask());
      const result = service.result(caller, consultId, 30_000);
      service.closeTask('t1');
      await expect(result).rejects.toMatchObject({ status: 404 });
    });

    it('rejects invalid waits', async () => {
      const { service } = setup();
      const { consultId } = await service.start(caller, ask());
      for (const ms of [null, '1', -1, 0.1, NaN, 30_001])
        await expect(service.result(caller, consultId, ms)).rejects.toThrow('waitMs');
    });
  });

  it('withdraws a pending notice only when the asking agent reads the finished result', async () => {
    const { service, runs, changes } = setup();
    const call = consultBridge(service);
    const { consultId } = await service.start(caller, ask());
    const read = (agentId: string) =>
      call({ ...caller, agentId }, { action: 'result', consultId, agentId: caller.agentId });
    await expect(read(caller.agentId)).resolves.toMatchObject({ state: 'running' });
    const { send } = take(runs, consultId);
    send({ type: 'chunk', text: 'Looks good.' });
    send({ type: 'done', exitCode: 0 });

    await expect(read('peer')).resolves.toMatchObject({ answer: 'Looks good.', notice: 'pending' });
    expect(service.pendingNotice(consultId)?.agentId).toBe(caller.agentId);
    const result = await read(caller.agentId);
    expect(result).toMatchObject({
      answer: 'Looks good.',
      notice: 'none',
    });
    expect(result).not.toHaveProperty('question');
    expect(service.pendingNotice(consultId)).toBeNull();
    expect(changes[changes.length - 1].consults[0].notice).toBe('none');
    const count = changes.length;
    await expect(read(caller.agentId)).resolves.toMatchObject({ answer: 'Looks good.' });
    expect(changes).toHaveLength(count);
  });

  it('runs the question in the resolved worktree and stores the answer', async () => {
    const { service, runs } = setup();
    const { consultId } = await service.start(caller, ask());
    const { run, send } = take(runs, consultId);
    expect(run).toEqual({
      requestId: 'c1',
      taskId: 't1',
      prompt: 'Is this right?',
      provider: 'codex',
      cwd: '/work/tree',
      projectId: 'p1',
    });
    send({ type: 'chunk', text: 'Yes, ' });
    send({ type: 'chunk', text: 'it is.' });
    send({ type: 'done', exitCode: 0 });
    expect(service.list('t1')[0]).toMatchObject({
      state: 'answered',
      answer: 'Yes, it is.',
      notice: 'pending',
    });
    expect(service.pendingNotice(consultId)).toEqual({
      agentId: 'a1',
      text: '[Parallel Code] Codex answered your consult c1. Read the answer with consult_result.',
      outlivesSession: false,
    });
  });

  it('fails with the last stderr line when the CLI exits non-zero', async () => {
    const { service, runs } = setup();
    const { consultId } = await service.start(caller, ask());
    const { send } = take(runs, consultId);
    send({ type: 'error', text: 'warning: slow\nError: not logged in\n' });
    send({ type: 'done', exitCode: 1 });
    expect(await service.result(caller, consultId)).toMatchObject({
      state: 'failed',
      error: 'Error: not logged in',
    });
  });

  describe('when the CLI could not start', () => {
    async function reasonFor(stderr: string): Promise<string | undefined> {
      const { service, runs } = setup();
      const { consultId } = await service.start(caller, ask());
      const { send } = take(runs, consultId);
      send({ type: 'error', text: stderr });
      send({ type: 'done', exitCode: 1 });
      return (await service.result(caller, consultId)).error;
    }

    const warning =
      'WARNING: proceeding, even though we could not create PATH aliases: no such path';

    // As Codex 0.167.0 and 0.180.0 print them.
    it.each([
      {
        problem: 'a config value of the wrong type',
        stderr: [
          'Error loading config.toml: invalid type: integer `5`, expected a string',
          'in `model`',
          '',
        ],
        reason:
          'Error loading config.toml: invalid type: integer `5`, expected a string in `model`',
      },
      {
        problem: 'a config syntax error',
        stderr: [
          'Error loading config.toml:',
          '/home/me/.codex/config.toml:1:9: extra `=`, expected nothing',
          '  |',
          '1 | model = = "x"',
          '  |         ^',
        ],
        reason:
          'Error loading config.toml: /home/me/.codex/config.toml:1:9: extra `=`, expected nothing',
      },
      {
        problem: 'a config line with a token',
        stderr: [
          'Error loading config.toml:',
          '/home/me/.codex/config.toml:12:45: unclosed inline table, expected `}`',
          '   |',
          '12 | env = { TRACKER_TOKEN = "made-up-token }',
          '   |                                         ^',
        ],
        reason:
          'Error loading config.toml: /home/me/.codex/config.toml:12:45: unclosed inline table, expected `}`',
      },
      {
        problem: 'a token where a table belongs',
        stderr: [
          'Error loading config.toml: invalid type: string "Bearer made-up-token", expected a map',
          'in `mcp_servers.tracker.http_headers`',
          '',
        ],
        reason:
          'Error loading config.toml: invalid type: string "…", expected a map in `mcp_servers.tracker.http_headers`',
      },
      {
        problem: 'an unknown flag',
        stderr: [
          "error: unexpected argument '--no-such-flag' found",
          '',
          "  tip: to pass '--no-such-flag' as a value, use '-- --no-such-flag'",
          '',
          'Usage: codex exec [OPTIONS] [PROMPT]',
          '       codex exec [OPTIONS] <COMMAND> [ARGS]',
          '',
          "For more information, try '--help'.",
        ],
        reason:
          "error: unexpected argument '--no-such-flag' found tip: to pass '--no-such-flag' as a value, use '-- --no-such-flag' Usage: codex exec [OPTIONS] [PROMPT] codex exec [OPTIONS] <COMMAND> [ARGS] For more information, try '--help'.",
      },
    ])('names the problem: $problem', async ({ stderr, reason }) => {
      expect(await reasonFor([warning, ...stderr, ''].join('\n'))).toBe(reason);
    });

    it('shows only the last line when no line starts with "error"', async () => {
      const reason = 'Not inside a trusted directory and --skip-git-repo-check was not specified.';
      expect(await reasonFor(`${warning}\n${reason}\n`)).toBe(reason);
    });

    it('starts at the last error, as Codex can get over an earlier one', async () => {
      expect(await reasonFor('Error checking for updates\nError: not logged in\n')).toBe(
        'Error: not logged in',
      );
    });

    it('cuts a stack trace off, not the error above it', async () => {
      const error =
        'Error: Missing optional dependency @openai/codex-linux-x64. Reinstall Codex: npm install -g @openai/codex@latest';
      const frame = '    at file:///usr/lib/node_modules/@openai/codex/bin/codex.js:113:20\n';
      const reason = await reasonFor(`${error}\n${frame.repeat(6)}\nNode.js v22.24.0\n`);
      expect(reason?.startsWith(`${error} at file:///`)).toBe(true);
      expect(reason).toHaveLength(300);
    });

    it('finds the error when the environment forces colours', async () => {
      expect(
        await reasonFor(
          '\x1b[0m\x1b[31m\x1b[31mError: Invalid MCP configuration:\x1b[39m\n\x1b[31mMCP config is not a valid JSON\x1b[39m\x1b[0m\n',
        ),
      ).toBe('Error: Invalid MCP configuration: MCP config is not a valid JSON');
    });
  });

  it('fails with the reason Claude printed as output when stderr is empty', async () => {
    const { service, runs } = setup();
    const { consultId } = await service.start(caller, { ...ask(), agent: 'claude' });
    const { send } = take(runs, consultId);
    send({ type: 'chunk', text: 'Invalid API key · Please run /login\n' });
    send({ type: 'done', exitCode: 1 });
    expect(service.pendingNotice(consultId)?.text).toBe(
      '[Parallel Code] Your consult c1 with Claude Code failed: Invalid API key · Please run /login',
    );
    expect(await service.result(caller, consultId)).toMatchObject({
      state: 'failed',
      error: 'Invalid API key · Please run /login',
      answer: undefined,
    });
  });

  it('keeps a multi-line Claude answer when the CLI is killed with nothing on stderr', async () => {
    const { service, runs } = setup();
    const { consultId } = await service.start(caller, { ...ask(), agent: 'claude' });
    const { send } = take(runs, consultId);
    send({ type: 'chunk', text: 'First point.\nSecond point.\n' });
    send({ type: 'done', exitCode: null });
    expect(await service.result(caller, consultId)).toMatchObject({
      state: 'failed',
      error: 'The agent exited with code null.',
      answer: 'First point.\nSecond point.\n',
    });
  });

  it("keeps Codex's answer when it exits non-zero with nothing on stderr", async () => {
    const { service, runs } = setup();
    const { consultId } = await service.start(caller, ask());
    const { send } = take(runs, consultId);
    send({ type: 'chunk', text: 'The plan is sound.' });
    send({ type: 'done', exitCode: 1 });
    expect(await service.result(caller, consultId)).toMatchObject({
      state: 'failed',
      error: 'The agent exited with code 1.',
      answer: 'The plan is sound.',
    });
  });

  it('fails when the CLI exits cleanly without an answer', async () => {
    const { service, runs } = setup();
    const { consultId } = await service.start(caller, ask());
    take(runs, consultId).send({ type: 'done', exitCode: 0 });
    expect(await service.result(caller, consultId)).toMatchObject({
      state: 'failed',
      error: 'The agent returned no answer.',
    });
  });

  it('treats a timeout (error then done 1) as a failure with its message', async () => {
    const { service, runs } = setup();
    const { consultId } = await service.start(caller, ask());
    const { send } = take(runs, consultId);
    send({ type: 'chunk', text: 'partial' });
    send({ type: 'error', text: 'Request timed out after 15 minutes.' });
    send({ type: 'done', exitCode: 1 });
    expect(await service.result(caller, consultId)).toMatchObject({
      state: 'failed',
      error: 'Request timed out after 15 minutes.',
      answer: 'partial',
    });
  });

  it('lets the resolved context pick who answers and with which model', async () => {
    const { service, runs } = setup({
      resolve: vi.fn(async () => ({
        cwd: '/repo',
        provider: 'claude' as const,
        model: 'opus',
        effort: 'high',
      })),
    });
    const { consultId } = await service.start(caller, ask());
    expect(take(runs, consultId).run).toEqual({
      requestId: 'c1',
      taskId: 't1',
      prompt: 'Is this right?',
      provider: 'claude',
      cwd: '/repo',
      model: 'opus',
      effort: 'high',
    });
    expect(await service.result(caller, consultId)).toMatchObject({ agent: 'claude' });
    // A retry names the agent first asked for, not the one that answers.
    expect(await service.start(caller, ask())).toEqual({ consultId, state: 'running' });
  });

  it('returns the first consult for a retried requestId and rejects a changed one', async () => {
    const { service, deps } = setup();
    const first = await service.start(caller, ask());
    expect(await service.start(caller, ask())).toEqual(first);
    expect(deps.run).toHaveBeenCalledTimes(1);
    await expect(service.start(caller, ask('r1', 'Other question'))).rejects.toMatchObject({
      status: 409,
    });
  });

  it('caps running consults at 2 per task and 4 overall', async () => {
    const { service } = setup();
    await service.start(caller, ask('r1'));
    await service.start(caller, ask('r2'));
    await expect(service.start(caller, ask('r3'))).rejects.toMatchObject({ status: 429 });
    await service.start({ taskId: 't2', agentId: 'a2' }, ask('r1'));
    await service.start({ taskId: 't2', agentId: 'a2' }, ask('r2'));
    await expect(service.start({ taskId: 't3', agentId: 'a3' }, ask('r1'))).rejects.toMatchObject({
      status: 429,
    });
  });

  it('frees the slot and forgets the consult when the renderer refuses', async () => {
    const { service, deps } = setup({
      resolve: vi.fn(async () => {
        throw new Error('Consults are turned off in Settings › Orchestration.');
      }),
    });
    await expect(service.start(caller, ask())).rejects.toMatchObject({
      status: 403,
      message: 'Consults are turned off in Settings › Orchestration.',
    });
    expect(service.list('t1')).toEqual([]);
    expect(deps.run).not.toHaveBeenCalled();
  });

  it('validates input before anything runs', async () => {
    const { service, deps } = setup();
    for (const bad of [
      { ...ask(), agent: 'gemini' },
      { ...ask(), question: '  ' },
      { ...ask(), question: 'x'.repeat(64_001) },
      { ...ask(), requestId: 'has space' },
    ])
      await expect(service.start(caller, bad)).rejects.toBeInstanceOf(ConsultError);
    expect(deps.resolve).not.toHaveBeenCalled();
  });

  it('a user cancel stops the run and tells the agent; an agent cancel does not', async () => {
    const { service, deps, runs } = setup();
    const user = await service.start(caller, ask('r1'));
    const agent = await service.start(caller, ask('r2'));
    expect(service.cancel('t1', user.consultId, 'user')).toBe('cancelled');
    expect(service.cancel('t1', agent.consultId, 'agent')).toBe('cancelled');
    expect(deps.cancel).toHaveBeenCalledWith('c1');
    expect(deps.cancel).toHaveBeenCalledWith('c2');
    expect(service.pendingNotice(user.consultId)?.text).toBe(
      '[Parallel Code] The user cancelled your consult c1 with Codex.',
    );
    expect(service.pendingNotice(agent.consultId)).toBeNull();
    // A late message from the killed run changes nothing.
    take(runs, user.consultId).send({ type: 'done', exitCode: 0 });
    expect((await service.result(caller, user.consultId)).state).toBe('cancelled');
  });

  it('hides consults from other tasks', async () => {
    const { service } = setup();
    const { consultId } = await service.start(caller, ask());
    await expect(service.result({ taskId: 't2', agentId: 'a2' }, consultId, 30000)).rejects.toThrow(
      'No such consult in this task.',
    );
    expect(() => service.cancel('t2', consultId, 'agent')).toThrow(ConsultError);
  });

  it('never starts a run for a task that closed while its context was resolving', async () => {
    let release: (value: { cwd: string }) => void = () => {};
    const { service, deps } = setup({
      resolve: vi.fn(() => new Promise<{ cwd: string }>((resolve) => (release = resolve))),
    });
    const started = service.start(caller, ask());
    service.closeTask('t1');
    release({ cwd: '/work/tree' });
    await expect(started).rejects.toMatchObject({ status: 410 });
    expect(deps.run).not.toHaveBeenCalled();
  });

  it('closing a task cancels its running consults and forgets them', async () => {
    const { service, deps, changes } = setup();
    const { consultId } = await service.start(caller, ask());
    service.closeTask('t1');
    expect(deps.cancel).toHaveBeenCalledWith(consultId);
    expect(service.list('t1')).toEqual([]);
    expect(changes[changes.length - 1]).toEqual({ taskId: 't1', consults: [] });
  });

  it('stops what runs before a close, and tells the agent if the task stays', async () => {
    const { service, deps, runs } = setup();
    const answered = await service.start(caller, ask('r1'));
    take(runs, answered.consultId).send({ type: 'chunk', text: 'Yes.' });
    take(runs, answered.consultId).send({ type: 'done', exitCode: 0 });
    const running = await service.start(caller, ask('r2'));
    const other = await service.start({ taskId: 't2', agentId: 'a2' }, ask());

    const waiting = service.result(caller, running.consultId, 30_000);
    service.cancelForClose('t1');

    expect(deps.cancel).toHaveBeenCalledExactlyOnceWith(running.consultId);
    await expect(waiting).resolves.toMatchObject({
      state: 'cancelled',
      error: 'Cancelled because the task was being closed.',
      notice: 'pending',
    });
    expect(service.pendingNotice(running.consultId)).toEqual({
      agentId: 'a1',
      text: '[Parallel Code] Your consult c2 with Codex was cancelled because the task was being closed.',
      outlivesSession: true,
    });
    expect(await service.result(caller, answered.consultId)).toMatchObject({
      state: 'answered',
      answer: 'Yes.',
    });
    expect((await service.result({ taskId: 't2', agentId: 'a2' }, other.consultId)).state).toBe(
      'running',
    );
  });

  it('holds a notice back until the close ends, when the agent that it stops is gone', async () => {
    let closing = false;
    const { service } = setup({ isTaskClosing: () => closing });
    const { consultId } = await service.start(caller, ask());
    closing = true;
    service.cancelForClose('t1');
    expect((await service.result(caller, consultId)).notice).toBe('pending');
    expect(service.pendingNotice(consultId)).toBeNull();

    // The task was kept, or its removal failed.
    closing = false;
    expect(service.pendingNotice(consultId)?.agentId).toBe('a1');
    expect((await service.result(caller, consultId)).notice).toBe('none');
  });

  it('never starts a run that a close cancelled while its context was resolving', async () => {
    let release: (value: { cwd: string }) => void = () => {};
    const { service, deps } = setup({
      resolve: vi.fn(() => new Promise<{ cwd: string }>((resolve) => (release = resolve))),
    });
    const started = service.start(caller, ask());
    service.cancelForClose('t1');
    release({ cwd: '/work/tree' });
    await expect(started).resolves.toEqual({ consultId: 'c1', state: 'cancelled' });
    expect(deps.run).not.toHaveBeenCalled();
  });

  it('starts none while the task closes, but still answers a retried call', async () => {
    const closing = new Set<string>();
    const { service, deps } = setup({ isTaskClosing: (taskId) => closing.has(taskId) });
    const { consultId } = await service.start(caller, ask('r1'));
    closing.add('t1');

    await expect(service.start(caller, ask('r2'))).rejects.toMatchObject({
      status: 409,
      message: 'Not started: the task is being closed.',
    });
    expect(await service.start(caller, ask('r1'))).toMatchObject({ consultId });
    expect(deps.run).toHaveBeenCalledOnce();

    // The task was kept, or its removal failed.
    closing.delete('t1');
    expect((await service.start(caller, ask('r2'))).state).toBe('running');
  });

  it('records a notice once: delivered, dropped or failed end it', async () => {
    const { service, runs } = setup();
    const { consultId } = await service.start(caller, ask());
    take(runs, consultId).send({ type: 'chunk', text: 'ok' });
    take(runs, consultId).send({ type: 'done', exitCode: 0 });
    service.setNotice(consultId, 'delivered');
    service.setNotice(consultId, 'failed');
    expect((await service.result(caller, consultId)).notice).toBe('delivered');
    expect(service.pendingNotice(consultId)).toBeNull();
  });

  it('keeps the newest 20 finished consults per task', async () => {
    const { service, runs } = setup();
    for (let i = 0; i < 22; i++) {
      const { consultId } = await service.start(caller, ask(`r${i}`));
      take(runs, consultId).send({ type: 'done', exitCode: 1 });
    }
    // Pruning runs on start, so the 22nd start saw 21 finished and kept 20 plus itself.
    const ids = service.list('t1').map((c) => c.id);
    expect(ids).toHaveLength(21);
    expect(ids[0]).toBe('c2');
  });
});
