import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  createHookPayloadMapper,
  type HookPayloadMapper,
  type HookSource,
} from '../agent-hooks/hook-pipeline.js';
import {
  observeAgentDialogInput,
  observeAgentHook,
  registerAgentLaunch,
  retireAgentLaunch,
} from '../agent-hooks/observations.js';
import {
  setupCoordinatorHarness,
  resetCoordinatorMocks,
  registerDefaultCoordinator,
  emitAgentOutput,
  getAgentTextWrites,
  getExitHandler,
  getHookEventHandler,
  getInterruptHandler,
  getPromptSubmittedHandler,
  getSpawnHandler,
  mockCreateBackendTask,
  mockGetAgentMeta,
  mockGetAgentPromptSnapshot,
  mockWriteToAgent,
} from './coordinator-test-harness.js';

// A lost Stop hook must not leave a hook-live Claude task running forever: a
// ❯ prompt followed by 15 s of silence ends the turn instead.
const SILENCE_MS = 15_000;

vi.doUnmock('../shared/prompt-detect.js');
const { Coordinator } = await setupCoordinatorHarness();
type TestCoordinator = InstanceType<typeof Coordinator>;
type HookEvent = Parameters<ReturnType<typeof getHookEventHandler>>[0];
type Task = Awaited<ReturnType<TestCoordinator['createTask']>>;

function hook(agentId: string, overrides: Partial<HookEvent> = {}): void {
  getHookEventHandler()({
    agentId,
    taskId: '',
    state: 'working',
    event: 'UserPromptSubmit',
    at: Date.now(),
    ...overrides,
  });
}

function agentCommand(command: string): void {
  mockGetAgentMeta.mockImplementation((agentId: string) => ({
    taskId: 'task-1',
    agentId,
    isShell: false,
    command,
  }));
}

function track<T>(promise: Promise<T>): { settled: () => boolean; promise: Promise<T> } {
  let done = false;
  void promise.then(() => (done = true));
  return { settled: () => done, promise };
}

/** A turn that started, drew output, and ended on ❯ without its Stop hook. */
async function stallTurn(task: Task): Promise<void> {
  hook(task.agentId);
  await vi.advanceTimersByTimeAsync(100);
  emitAgentOutput('Working...\n❯ ');
}

let coordinator: TestCoordinator;
let task: Task;

beforeEach(async () => {
  resetCoordinatorMocks();
  vi.useFakeTimers();
  mockCreateBackendTask.mockResolvedValue({
    id: 'task-1',
    branch_name: 'task/t1',
    worktree_path: '/tmp/t1',
  });
  agentCommand('claude');
  coordinator = registerDefaultCoordinator(new Coordinator());
  coordinator.registerCoordinator('coord-1', 'proj-1');
  task = await coordinator.createTask({ name: 'a', prompt: 'do a', coordinatorTaskId: 'coord-1' });
});

async function deliverAssignment(): Promise<void> {
  // Hand the assignment over, so the turn's end is a result to review.
  emitAgentOutput('❯ ');
  await vi.advanceTimersByTimeAsync(2_000);
  expect(task.assignedPromptDelivered).toBe(true);
}

afterEach(() => {
  vi.useRealTimers();
});

describe('Coordinator silent-prompt fallback for a stalled hook turn', () => {
  beforeEach(deliverAssignment);

  it('treats a silent ❯ as the end of a turn whose Stop hook was lost', async () => {
    const waiter = track(coordinator.waitForIdle(task.id, 60_000));
    await stallTurn(task);

    await vi.advanceTimersByTimeAsync(SILENCE_MS - 100);
    expect(coordinator.getTaskStatus(task.id)?.status).toBe('running');
    expect(waiter.settled()).toBe(false);

    await vi.advanceTimersByTimeAsync(200);
    expect(coordinator.getTaskStatus(task.id)?.status).toBe('idle');
    await expect(waiter.promise).resolves.toEqual({ reason: 'idle' });
    expect(task.reviewNotificationQueued).toBe(true);
  });

  it('keeps a turn running while output continues under a visible ❯', async () => {
    await stallTurn(task);
    for (let i = 0; i < 20; i += 1) {
      await vi.advanceTimersByTimeAsync(1_000);
      emitAgentOutput('tick\n');
    }
    expect(task.status).toBe('running');
  });

  it('keeps a turn running while Claude waits for permission', async () => {
    await stallTurn(task);
    await vi.advanceTimersByTimeAsync(1_000);
    hook(task.agentId, { event: 'PermissionRequest', state: 'waiting', toolName: 'Bash' });

    await vi.advanceTimersByTimeAsync(2 * SILENCE_MS);
    expect(task.status).toBe('running');
  });

  it('keeps a turn running while background work holds the lead at its prompt', async () => {
    await stallTurn(task);
    await vi.advanceTimersByTimeAsync(1_000);
    hook(task.agentId, { event: 'SubagentRunning', background: true });

    await vi.advanceTimersByTimeAsync(2 * SILENCE_MS);
    expect(task.status).toBe('running');
  });

  it('keeps a turn running when no output followed its start', async () => {
    await stallTurn(task);
    // The next turn starts before the first one's silence elapsed, and draws nothing.
    await vi.advanceTimersByTimeAsync(1_000);
    hook(task.agentId);

    await vi.advanceTimersByTimeAsync(2 * SILENCE_MS);
    expect(task.status).toBe('running');
  });

  it('leaves agents other than Claude to their Stop hook', async () => {
    agentCommand('codex');
    await stallTurn(task);

    await vi.advanceTimersByTimeAsync(2 * SILENCE_MS);
    expect(task.status).toBe('running');
  });

  it('still goes idle at once on a real Stop, and output does not undo it', async () => {
    const waiter = track(coordinator.waitForIdle(task.id, 60_000));
    await stallTurn(task);

    hook(task.agentId, { event: 'Stop', state: 'done' });
    expect(task.status).toBe('idle');
    await expect(waiter.promise).resolves.toEqual({ reason: 'idle' });

    emitAgentOutput('Thinking (esc to interrupt)\n');
    expect(task.status).toBe('idle');
  });

  it('returns to running when busy output follows a silence-based idle', async () => {
    await stallTurn(task);
    await vi.advanceTimersByTimeAsync(SILENCE_MS);
    expect(task.status).toBe('idle');
    expect(task.reviewNotificationQueued).toBe(true);

    emitAgentOutput('Thinking (esc to interrupt)\n');
    expect(task.status).toBe('running');
    expect(task.reviewNotificationQueued).toBe(false);

    // The late Stop still ends the turn.
    hook(task.agentId, { event: 'Stop', state: 'done' });
    expect(task.status).toBe('idle');
  });

  it('still ends the turn on silence after the renderer reattaches', async () => {
    await stallTurn(task);
    getSpawnHandler()(task.agentId, { reattached: true });

    await vi.advanceTimersByTimeAsync(SILENCE_MS);
    expect(task.status).toBe('idle');
  });

  it.each([
    ['exit', () => getExitHandler()(task.agentId, { exitCode: 0 })],
    ['respawn', () => getSpawnHandler()(task.agentId)],
    ['interrupt', () => getInterruptHandler()(task.agentId)],
    ['removal', () => coordinator.removeCoordinatedTask(task.id)],
  ])('cancels the pending silence check on %s', async (_name, end) => {
    const checks = (
      coordinator.prompts as unknown as { deferredPromptChecks: Map<string, unknown> }
    ).deferredPromptChecks;
    await stallTurn(task);
    expect(checks.has(task.id)).toBe(true);

    end();
    expect(checks.has(task.id)).toBe(false);
    await vi.advanceTimersByTimeAsync(2 * SILENCE_MS);
    expect(task.status).not.toBe('idle');
  });
});

describe('Claude waits that survive a sibling tool result', () => {
  const launchId = 'claude-wait';
  let map: HookPayloadMapper;

  beforeEach(() => {
    registerAgentLaunch({ agentId: task.agentId, taskId: task.id, launchId });
    map = createHookPayloadMapper();
  });

  afterEach(() => retireAgentLaunch(task.agentId, launchId));

  function deliver(payload: unknown, source: HookSource = 'claude'): void {
    const update = map(source, launchId, payload);
    if (!update) throw new Error('Expected a mapped hook');
    const event = { ...update, agentId: task.agentId, taskId: task.id, launchId, at: Date.now() };
    // The runtime reduces activity before notifying the coordinator of the raw hook.
    observeAgentHook(event);
    getHookEventHandler()(event);
  }

  function startToolWait(toolName: string): void {
    const tool = { tool_name: toolName, tool_input: { command: 'pwd' } };
    deliver({ hook_event_name: 'UserPromptSubmit' });
    deliver({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_use_id: 'sibling' });
    deliver({ hook_event_name: 'PreToolUse', ...tool, tool_use_id: 'blocked' });
    deliver({ hook_event_name: 'PermissionRequest', ...tool });
    deliver({ hook_event_name: 'PostToolUse', tool_name: 'Read', tool_use_id: 'sibling' });
  }

  it.each([
    ['Bash', 'permission'],
    ['AskUserQuestion', 'question'],
  ])('keeps waiting for %s and recovers on silence after the answer', async (toolName, prompt) => {
    await deliverAssignment();
    startToolWait(toolName);
    await vi.advanceTimersByTimeAsync(100);
    emitAgentOutput('❯ ');
    const waiter = track(coordinator.waitForIdle(task.id, 60_000));

    await vi.advanceTimersByTimeAsync(SILENCE_MS + 1);
    expect(coordinator.getTaskStatus(task.id)).toMatchObject({
      status: 'running',
      activityEvidence: { activity: 'waiting', prompt, freshness: 'current' },
    });
    expect(waiter.settled()).toBe(false);

    deliver({ hook_event_name: 'PostToolUse', tool_name: toolName, tool_use_id: 'blocked' });
    await vi.advanceTimersByTimeAsync(100);
    emitAgentOutput('\n❯ ');
    await vi.advanceTimersByTimeAsync(SILENCE_MS);
    await expect(waiter.promise).resolves.toEqual({ reason: 'idle' });
  });

  it.each([
    { source: 'claude', background: false, idle: true },
    { source: 'claude', background: true, idle: false },
    { source: 'codex', background: false, idle: false },
  ] as const)(
    'settles after a terminal permission answer for $source (background $background) only when eligible',
    async ({ source, background, idle }) => {
      await deliverAssignment();
      agentCommand(source);
      const owner = background ? { agent_id: 'subagent-1' } : {};
      deliver({ hook_event_name: 'UserPromptSubmit' }, source);
      if (background) {
        map('claude', launchId, { hook_event_name: 'SubagentStart', ...owner });
        deliver({ hook_event_name: 'Stop' });
      }
      const tool = { tool_name: 'Bash', tool_use_id: 'blocked', ...owner };
      deliver({ hook_event_name: 'PreToolUse', ...tool }, source);
      deliver({ hook_event_name: 'PermissionRequest', ...tool }, source);
      await vi.advanceTimersByTimeAsync(100);
      emitAgentOutput('❯ ');
      const waiter = track(coordinator.waitForIdle(task.id, 60_000));

      expect(
        observeAgentDialogInput(task.agentId, launchId, '\r', source === 'codex', vi.fn()),
      ).toBe(true);
      expect(coordinator.getTaskStatus(task.id)?.activityEvidence).toMatchObject({
        source: 'terminal',
        event: 'PermissionAnswered',
        activity: 'working',
      });
      await vi.advanceTimersByTimeAsync(SILENCE_MS + 1);
      expect(waiter.settled()).toBe(false);

      emitAgentOutput('\n❯ ');
      await vi.advanceTimersByTimeAsync(SILENCE_MS);
      expect(coordinator.getTaskStatus(task.id)?.status).toBe(idle ? 'idle' : 'running');
      expect(waiter.settled()).toBe(idle);
      if (idle) await expect(waiter.promise).resolves.toEqual({ reason: 'idle' });
    },
  );

  it('counts the next prompt after a PTY interrupt ends the wait', async () => {
    await deliverAssignment();
    startToolWait('Bash');
    await vi.advanceTimersByTimeAsync(2_000);
    const waiter = coordinator.waitForIdle(task.id, 60_000);

    getInterruptHandler()(task.agentId);
    emitAgentOutput('❯ ');
    await expect(waiter).resolves.toEqual({ reason: 'idle' });
  });

  it('holds a queued follow-up until the permission wait ends and the prompt returns', async () => {
    await deliverAssignment();
    startToolWait('Bash');
    coordinator.setTaskControl(task.id, 'human');
    await expect(coordinator.sendPrompt(task.id, 'follow up')).resolves.toEqual({ queued: true });
    const waiter = track(coordinator.waitForIdle(task.id, 60_000));
    emitAgentOutput('❯ ');
    coordinator.setTaskControl(task.id, 'coordinator');

    await vi.advanceTimersByTimeAsync(100);
    emitAgentOutput('\n❯ ');
    await vi.advanceTimersByTimeAsync(100);
    expect(getAgentTextWrites()).not.toContain('follow up');
    expect(coordinator.getTaskStatus(task.id)?.pendingPromptCount).toBe(1);
    expect(waiter.settled()).toBe(false);

    deliver({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'blocked' });
    deliver({ hook_event_name: 'Stop' });
    emitAgentOutput('\n❯ ');
    await vi.advanceTimersByTimeAsync(100);
    expect(getAgentTextWrites()).toContain('follow up');
    expect(waiter.settled()).toBe(false);

    deliver({ hook_event_name: 'UserPromptSubmit' });
    deliver({ hook_event_name: 'Stop' });
    await expect(waiter.promise).resolves.toEqual({ reason: 'idle' });
  });

  it('submits a queued paste once a fresh prompt follows a wait that opened during the write', async () => {
    await deliverAssignment();
    deliver({ hook_event_name: 'Stop' });
    mockWriteToAgent.mockClear();
    coordinator.setTaskControl(task.id, 'human');
    await expect(coordinator.sendPrompt(task.id, 'follow up')).resolves.toEqual({ queued: true });
    const waiter = track(coordinator.waitForIdle(task.id, 60_000));
    emitAgentOutput('❯ ');
    coordinator.setTaskControl(task.id, 'coordinator');
    await vi.advanceTimersByTimeAsync(50);
    expect(getAgentTextWrites()).toEqual(['follow up']);

    startToolWait('Bash');
    await vi.advanceTimersByTimeAsync(50);
    emitAgentOutput('\n❯ ');
    expect(mockWriteToAgent).not.toHaveBeenCalledWith(task.agentId, '\r');
    expect(waiter.settled()).toBe(false);

    deliver({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'blocked' });
    deliver({ hook_event_name: 'Stop' });
    await vi.advanceTimersByTimeAsync(100);
    expect(mockWriteToAgent).not.toHaveBeenCalledWith(task.agentId, '\r');

    emitAgentOutput('\nStatus changed\n');
    await vi.advanceTimersByTimeAsync(100);
    expect(mockWriteToAgent).not.toHaveBeenCalledWith(task.agentId, '\r');

    emitAgentOutput('\n❯ ');
    await vi.advanceTimersByTimeAsync(100);
    expect(mockWriteToAgent.mock.calls.map(([, data]) => data)).toEqual([
      '\x1b[I',
      'follow up',
      '\r',
    ]);
    expect(waiter.settled()).toBe(false);

    deliver({ hook_event_name: 'UserPromptSubmit' });
    deliver({ hook_event_name: 'Stop' });
    await expect(waiter.promise).resolves.toEqual({ reason: 'idle' });
  });

  it('holds the initial assignment if a wait opens after the startup composer was seen', async () => {
    emitAgentOutput('❯ ');
    startToolWait('Bash');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(mockWriteToAgent).not.toHaveBeenCalled();

    deliver({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'blocked' });
    deliver({ hook_event_name: 'Stop' });
    await deliverAssignment();
    expect(getAgentTextWrites()).toHaveLength(1);
  });

  it('holds the Enter of an initial assignment pasted before a wait opened', async () => {
    emitAgentOutput('❯ ');
    await vi.advanceTimersByTimeAsync(1_500);
    const [assignment] = getAgentTextWrites();
    expect(assignment).toContain('do a');
    const waiter = track(coordinator.waitForIdle(task.id, 60_000));

    startToolWait('Bash');
    await vi.advanceTimersByTimeAsync(500);
    expect(mockWriteToAgent).not.toHaveBeenCalledWith(task.agentId, '\r');
    expect(waiter.settled()).toBe(false);

    getInterruptHandler()(task.agentId);
    emitAgentOutput('\n❯ ');
    await vi.advanceTimersByTimeAsync(100);
    expect(mockWriteToAgent.mock.calls.map(([, data]) => data)).toEqual([
      '\x1b[I',
      assignment,
      '\r',
    ]);
    expect(waiter.settled()).toBe(false);

    deliver({ hook_event_name: 'UserPromptSubmit' });
    deliver({ hook_event_name: 'Stop' });
    await expect(waiter.promise).resolves.toEqual({ reason: 'idle' });
  });

  it('queues an explicit prompt while a dialog is open and delivers it once after the wait', async () => {
    await deliverAssignment();
    startToolWait('Bash');
    await vi.advanceTimersByTimeAsync(5_000);
    emitAgentOutput('❯ 1. Yes\n  2. No\n');
    mockWriteToAgent.mockClear();

    await expect(coordinator.sendPrompt(task.id, 'please continue')).resolves.toEqual({
      queued: true,
    });
    emitAgentOutput('\n❯ ');
    await vi.advanceTimersByTimeAsync(2 * SILENCE_MS);
    expect(mockWriteToAgent).not.toHaveBeenCalled();
    expect(coordinator.getTaskStatus(task.id)?.pendingPromptCount).toBe(1);

    deliver({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'blocked' });
    deliver({ hook_event_name: 'Stop' });
    for (let i = 0; i < 3; i += 1) {
      emitAgentOutput('\n❯ ');
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(mockWriteToAgent.mock.calls.map(([, data]) => data)).toEqual([
      '\x1b[I',
      'please continue',
      '\r',
    ]);
  });

  it('holds the Enter of an explicit prompt when a wait opens during its paste delay', async () => {
    await deliverAssignment();
    mockWriteToAgent.mockClear();
    const sent = coordinator.sendPrompt(task.id, 'explicit input');

    startToolWait('Bash');
    await vi.advanceTimersByTimeAsync(50);
    await expect(sent).resolves.toEqual({ queued: true });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(coordinator.getTaskStatus(task.id)?.delivery).toMatchObject({
      state: 'queued',
      sinceMs: 5_000,
    });

    deliver({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'blocked' });
    deliver({ hook_event_name: 'Stop' });
    // Typed now, it would join the text still in the composer.
    await expect(coordinator.sendPrompt(task.id, 'second')).resolves.toEqual({ queued: true });
    await vi.advanceTimersByTimeAsync(100);
    const writes = () => mockWriteToAgent.mock.calls.map(([, data]) => data);
    expect(writes()).toEqual(['\x1b[I', 'explicit input']);

    // The composer comes back with the held text in it.
    emitAgentOutput('\n❯ explicit input\n  ? for shortcuts');
    await vi.advanceTimersByTimeAsync(100);
    expect(writes()).toEqual(['\x1b[I', 'explicit input', '\r']);

    emitAgentOutput('\n❯ ');
    await vi.advanceTimersByTimeAsync(100);
    expect(writes().slice(3)).toEqual(['\x1b[I', 'second', '\r']);
  });

  /** Types a prompt whose Enter is held by a wait that opened during the paste delay. */
  async function holdPrompt(prompt: string, source: HookSource = 'claude'): Promise<void> {
    await deliverAssignment();
    mockWriteToAgent.mockClear();
    const sent = coordinator.sendPrompt(task.id, prompt);
    deliver({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'blocked' }, source);
    deliver(
      { hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_use_id: 'blocked' },
      source,
    );
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(sent).resolves.toEqual({ queued: true });
  }

  it('submits a held prompt that was back on screen before its wait ended', async () => {
    await holdPrompt('explicit input');
    // The answer reached Claude without a hook, so only its idle notification ends the wait.
    emitAgentOutput('❯ 1. Yes\n  2. No\n');
    emitAgentOutput('\n❯ explicit input\n  ? for shortcuts');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(mockWriteToAgent).not.toHaveBeenCalledWith(task.agentId, '\r');

    deliver({ hook_event_name: 'Notification', notification_type: 'idle_prompt' });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(mockWriteToAgent.mock.calls.filter(([, data]) => data === '\r')).toHaveLength(1);
  });

  it('submits a held prompt from the rendered screen of Codex', async () => {
    agentCommand('codex');
    const showScreen = (text: string) =>
      mockGetAgentPromptSnapshot.mockReturnValue({
        text,
        bracketedPaste: true,
        alternateScreen: true,
      });
    const footer = '\n\n  GPT-6.1-Sol default · ~/repo';
    await holdPrompt('1. Fix the bug', 'codex');
    showScreen('  Would you like to run the following command?\n› 1. Yes, proceed (y)\n  2. No');
    emitAgentOutput('\x1b[30;1H› 1. Yes, proceed (y)');
    await vi.advanceTimersByTimeAsync(5_000);

    const blocked = { tool_name: 'Bash', tool_use_id: 'blocked' };
    deliver({ hook_event_name: 'PostToolUse', ...blocked }, 'codex');
    deliver({ hook_event_name: 'Stop' }, 'codex');
    showScreen(`• Done.\n\n› 1. Fix the bug${footer}`);
    emitAgentOutput('\x1b[37;3H1. Fix the bug');
    await vi.advanceTimersByTimeAsync(500);
    expect(mockWriteToAgent).not.toHaveBeenCalledWith(task.agentId, '\r');

    await vi.advanceTimersByTimeAsync(2_000);
    expect(mockWriteToAgent.mock.calls.filter(([, data]) => data === '\r')).toHaveLength(1);
  });

  it('reports a held prompt as stalled when it is still unsubmitted long after the turn', async () => {
    await holdPrompt('explicit input');
    const blocked = { tool_name: 'Bash', tool_use_id: 'blocked' };
    deliver({ hook_event_name: 'PostToolUse', ...blocked });
    await vi.advanceTimersByTimeAsync(60_000);
    deliver({ hook_event_name: 'Stop' });
    // The input box shows something the coordinator does not recognise as its prompt.
    emitAgentOutput('\n❯ …scrolled text');
    const stalled = async () => {
      const wait = coordinator.waitForSignalDone('coord-1', 5_000);
      await vi.advanceTimersByTimeAsync(5_000);
      return (await wait).stalled;
    };
    // Its delivery is still due shortly after the turn.
    expect(await stalled()).toBeUndefined();

    await vi.advanceTimersByTimeAsync(60_000);
    expect(await stalled()).toMatchObject([{ taskId: task.id, delivery: { state: 'queued' } }]);
  });

  it('times a new prompt afresh after the user submitted the held one', async () => {
    await holdPrompt('explicit input');
    getPromptSubmittedHandler()(task.agentId);
    await vi.advanceTimersByTimeAsync(90_000);

    await expect(coordinator.sendPrompt(task.id, 'next')).resolves.toEqual({ queued: true });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(coordinator.getTaskStatus(task.id)?.delivery).toMatchObject({ sinceMs: 1_000 });
  });

  it('tells the coordinator that an open question holds its prompt', async () => {
    await deliverAssignment();
    startToolWait('Bash');
    await coordinator.sendPrompt(task.id, 'please continue');
    const wait = coordinator.waitForSignalDone('coord-1', 61_000);
    await vi.advanceTimersByTimeAsync(61_000);

    await expect(wait).resolves.toMatchObject({
      timedOut: true,
      stalled: [{ taskId: task.id, delivery: { state: 'queued', blockedBy: 'open_question' } }],
    });
  });
});
