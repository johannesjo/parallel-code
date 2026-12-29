import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import {
  spawn,
  spawnSync,
  type ChildProcess,
  type ChildProcessWithoutNullStreams,
} from 'node:child_process';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CodexChat } from './codex-chat.js';
import type { AgentChatState } from '../shared/agent-chat-types.js';
import {
  applyChatStatePatch,
  isChatStatePatch,
  type ChatStateMessage,
} from '../shared/chat-patch.js';

vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  spawn: vi.fn(),
  spawnSync: vi.fn(),
}));

const models = [
  {
    model: 'model-a',
    displayName: 'Model A',
    defaultReasoningEffort: 'low',
    supportedReasoningEfforts: [
      { reasoningEffort: 'low', description: 'Faster' },
      { reasoningEffort: 'high', description: 'Deeper' },
    ],
  },
  {
    model: 'model-b',
    displayName: 'Model B',
    defaultReasoningEffort: 'medium',
    supportedReasoningEfforts: [
      { reasoningEffort: 'medium', description: 'Balanced' },
      { reasoningEffort: 'high', description: 'Deeper' },
    ],
  },
];

const flush = () => new Promise((resolve) => setImmediate(resolve));

function harness() {
  const proc = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(),
    exitCode: null,
    killed: false,
  });
  const messages: Record<string, unknown>[] = [];
  proc.stdin.on('data', (data: Buffer) =>
    messages.push(JSON.parse(data.toString()) as Record<string, unknown>),
  );
  const publish = vi.fn();
  const chat = new CodexChat(proc as unknown as ChildProcessWithoutNullStreams, publish);
  const receive = (message: unknown) => proc.stdout.write(`${JSON.stringify(message)}\n`);
  const reply = (result: unknown) => receive({ id: messages[messages.length - 1]?.id, result });
  async function start(
    threadId?: string,
    turns: unknown[] = [],
    skills: unknown[] = [],
    launch: Parameters<CodexChat['start']>[3] = {},
    requirements: unknown = null,
  ) {
    const ready = chat.start('/worktree', threadId, false, launch);
    expect(messages[0]).toMatchObject({
      method: 'initialize',
      params: { clientInfo: { name: 'parallel_code' } },
    });
    reply({});
    await Promise.resolve();
    expect(messages[1]).toEqual({ method: 'initialized' });
    if (launch.autoReview !== undefined) {
      expect(messages[2]).toMatchObject({ method: 'configRequirements/read' });
      reply({ requirements });
      await flush();
    }
    expect(messages[messages.length - 1]).toMatchObject({
      method: threadId ? 'thread/resume' : 'thread/start',
      params: {
        cwd: '/worktree',
        ...(threadId
          ? { threadId }
          : { historyMode: 'legacy', sandbox: 'workspace-write', approvalPolicy: 'on-request' }),
      },
    });
    reply({
      thread: { id: threadId ?? 'thread-1', turns },
      model: 'model-a',
      reasoningEffort: 'high',
    });
    await Promise.resolve();
    expect(messages[messages.length - 1]).toMatchObject({
      method: 'model/list',
      params: { includeHidden: false },
    });
    reply({ data: models, nextCursor: null });
    await Promise.resolve();
    await Promise.resolve();
    expect(messages[messages.length - 1]).toMatchObject({
      method: 'skills/list',
      params: { cwds: ['/worktree'] },
    });
    reply({ data: [{ cwd: '/worktree', skills, errors: [] }] });
    await ready;
  }
  /** Who a message asks to answer Codex's requests; the one that starts the conversation, or a turn. */
  const reviewer = (method: 'thread/' | 'turn/start') => {
    const asked = messages.filter((message) => String(message.method).startsWith(method));
    return (asked[asked.length - 1]?.params as { approvalsReviewer?: unknown }).approvalsReviewer;
  };
  async function turnReviewer() {
    const sent = chat.send('Go on');
    reply({ turn: { id: 'turn' } });
    await sent;
    receive({ method: 'turn/completed', params: { turn: { status: 'completed' } } });
    return reviewer('turn/start');
  }
  return { proc, chat, messages, receive, reply, start, publish, reviewer, turnReviewer };
}

const platform = Object.getOwnPropertyDescriptor(process, 'platform');
const runOn = (system: NodeJS.Platform) =>
  Object.defineProperty(process, 'platform', { value: system });
// How a chat stops depends on the system, and CI runs these tests on Windows too.
beforeEach(() => void runOn('linux'));
afterEach(() => {
  if (platform) Object.defineProperty(process, 'platform', platform);
  vi.useRealTimers();
});

describe('Codex chat app-server protocol', () => {
  it('keeps task receipts for links without exposing other tool results', async () => {
    const h = harness();
    await h.start();
    for (const tool of ['create_task', 'send_agent_prompt', 'get_agent_output']) {
      const item = {
        id: tool,
        type: 'mcpToolCall',
        server: 'parallel-code',
        tool,
        status: 'completed',
        result: { content: [{ type: 'text', text: '{"taskId":"abc"}' }] },
      };
      h.receive({ method: 'item/completed', params: { item } });
    }
    expect(h.chat.state.items.map((item) => item.text)).toEqual([
      'parallel-code / create_task: completed\n\n{"taskId":"abc"}',
      'parallel-code / send_agent_prompt: completed\n\n{"taskId":"abc"}',
      'parallel-code / get_agent_output: completed',
    ]);
  });

  const prUrl = 'https://github.com/acme/app/pull/42';

  it('restores a printed PR and waits for a complete reply before reporting a new one', async () => {
    const h = harness();
    const oldUrl = 'https://github.com/acme/app/pull/10';
    await h.start('saved', [
      {
        items: [{ type: 'commandExecution', id: 'old', aggregatedOutput: oldUrl }],
      },
    ]);
    expect(h.chat.state.printedPrUrl).toBe(oldUrl);

    h.receive({
      method: 'item/completed',
      params: { item: { type: 'userMessage', id: 'u', content: [{ type: 'text', text: prUrl }] } },
    });
    h.receive({
      method: 'item/completed',
      params: { item: { type: 'mcpToolCall', id: 'm', arguments: { url: prUrl }, result: {} } },
    });
    h.receive({
      method: 'item/agentMessage/delta',
      params: { itemId: 'a', delta: prUrl.slice(0, -1) },
    });
    expect(h.chat.state.printedPrUrl).toBe(oldUrl);
    h.receive({
      method: 'item/completed',
      params: { item: { type: 'agentMessage', id: 'a', text: `Opened [PR 42](${prUrl}).` } },
    });
    expect(h.chat.state.printedPrUrl).toBe(prUrl);
    h.chat.stop();
  });

  it.each([
    ['shell output', { type: 'commandExecution', source: 'userShell', aggregatedOutput: prUrl }],
    ['function text', { type: 'functionCallOutput', output: prUrl }],
    [
      'function content',
      { type: 'functionCallOutput', output: [{ type: 'input_text', text: prUrl }] },
    ],
    [
      'dynamic tool content',
      { type: 'dynamicToolCall', contentItems: [{ type: 'inputText', text: prUrl }] },
    ],
    ['MCP text', { type: 'mcpToolCall', result: { content: [{ type: 'text', text: prUrl }] } }],
    [
      'MCP resource link',
      { type: 'mcpToolCall', result: { content: [{ type: 'resource_link', uri: prUrl }] } },
    ],
    [
      'MCP structured result',
      { type: 'mcpToolCall', result: { structuredContent: { html_url: prUrl } } },
    ],
  ] as const)('reports the PR from %s', async (_source, item) => {
    const h = harness();
    await h.start();
    h.receive({ method: 'item/completed', params: { item: { id: 'result', ...item } } });
    expect(h.chat.state.printedPrUrl).toBe(prUrl);
    h.chat.stop();
  });

  it('uses streamed command output when Codex omits the final output', async () => {
    const h = harness();
    await h.start();
    const command = { type: 'commandExecution', id: 'cmd', command: 'gh pr create' };
    h.receive({ method: 'item/started', params: { item: command } });
    h.receive({
      method: 'item/commandExecution/outputDelta',
      params: { itemId: 'cmd', delta: prUrl },
    });
    expect(h.chat.state.printedPrUrl).toBeUndefined();
    h.receive({
      method: 'item/completed',
      params: { item: { ...command, aggregatedOutput: null } },
    });
    expect(h.chat.state.printedPrUrl).toBe(prUrl);
    h.chat.stop();
  });

  it('runs a user shell command in the thread and shows its output and exit status', async () => {
    const h = harness();
    await h.start();
    const command = 'echo done; exit 3';
    const sent = h.chat.runShell(command);
    expect(h.messages[h.messages.length - 1]).toMatchObject({
      method: 'thread/shellCommand',
      params: { threadId: 'thread-1', command },
    });
    h.reply({});
    await sent;
    await expect(h.chat.send('follow-up')).rejects.toThrow('Wait for Codex');
    const turn = { id: 'shell-turn' };
    h.receive({ method: 'turn/started', params: { turn } });
    const item = { id: 'cmd', type: 'commandExecution', source: 'userShell', command };
    h.receive({ method: 'item/started', params: { item } });
    h.receive({
      method: 'item/commandExecution/outputDelta',
      params: { itemId: 'cmd', delta: 'done' },
    });
    expect(h.chat.state.items[0]).toMatchObject({
      kind: 'shell',
      text: 'done',
      activity: { command, status: 'running' },
    });
    h.receive({
      method: 'item/completed',
      params: { item: { ...item, aggregatedOutput: 'done', exitCode: 3 } },
    });
    h.receive({ method: 'turn/completed', params: { turn } });
    expect(h.chat.state.status).toBe('ready');
    expect(h.chat.state.items).toHaveLength(1);
    expect(h.chat.state.items[0].activity).toMatchObject({ status: 'failed', exitCode: 3 });
    h.chat.stop();
  });

  it('honors Stop between the shell acknowledgement and its turn/started event', async () => {
    const h = harness();
    await h.start();
    const sent = h.chat.runShell('sleep 30');
    h.reply({});
    await sent;
    await h.chat.interrupt();
    h.receive({ method: 'turn/started', params: { turn: { id: 'shell-turn' } } });
    expect(h.messages[h.messages.length - 1]).toMatchObject({
      method: 'turn/interrupt',
      params: { threadId: 'thread-1', turnId: 'shell-turn' },
    });
    h.receive({
      method: 'item/commandExecution/outputDelta',
      params: { itemId: 'cmd', delta: prUrl },
    });
    h.receive({
      method: 'item/completed',
      params: {
        item: {
          id: 'cmd',
          type: 'commandExecution',
          source: 'userShell',
          status: 'failed',
          exitCode: -1,
          aggregatedOutput: 'command aborted by user',
        },
      },
    });
    expect(h.chat.state.items[0].text).toBe(prUrl);
    expect(h.chat.state.printedPrUrl).toBe(prUrl);
    expect(h.chat.state.items[0].activity?.status).toBe('interrupted');
    expect(h.chat.state.items[0].activity?.exitCode).toBeUndefined();
    h.reply({});
    h.chat.stop();
  });

  it('discovers enabled skills, sends explicit skill inputs and refreshes changes', async () => {
    const h = harness();
    await h.start(
      undefined,
      [],
      [
        {
          name: 'review',
          path: '/skills/review/SKILL.md',
          description: 'Review code',
          enabled: true,
        },
        { name: 'disabled', path: '/skills/disabled/SKILL.md', enabled: false },
        { name: 'broken' },
      ],
    );
    expect(h.chat.state.commands).toEqual([
      { name: 'review', description: 'Review code', argumentHint: '', prefix: '$' },
    ]);
    const sent = h.chat.send('$review this change');
    expect(h.messages[h.messages.length - 1]).toMatchObject({
      method: 'turn/start',
      params: {
        input: [
          { type: 'text', text: '$review this change' },
          { type: 'skill', name: 'review', path: '/skills/review/SKILL.md' },
        ],
      },
    });
    h.reply({ turn: { id: 'turn-1' } });
    await sent;
    h.receive({ method: 'skills/changed' });
    expect(h.messages[h.messages.length - 1]).toMatchObject({ method: 'skills/list' });
    h.reply({ data: [{ cwd: '/worktree', skills: [] }] });
    await Promise.resolve();
    expect(h.chat.state.commands).toEqual([]);
    h.receive({ method: 'skills/changed' });
    h.receive({
      id: h.messages[h.messages.length - 1]?.id,
      error: { message: 'Unsupported method' },
    });
    await Promise.resolve();
    expect(h.chat.state.commands).toBeUndefined();
    expect(h.chat.state.status).toBe('working');
    h.chat.stop();
  });

  it('is ready only with its skills: a message that waited for it may start with one', async () => {
    const h = harness();
    const shown = () => h.publish.mock.calls.map(([state]) => state as AgentChatState);
    h.publish.mockImplementation(() => h.publish.mock.lastCall?.splice(0, 1, { ...h.chat.state }));
    await h.start(
      'saved',
      [{ items: [{ type: 'agentMessage', id: 'a', text: 'Earlier' }] }],
      [{ name: 'review', path: '/skills/review/SKILL.md' }],
    );
    // The conversation shows meanwhile.
    expect(shown()[0]).toMatchObject({ status: 'starting', items: [{ text: 'Earlier' }] });
    const ready = shown().filter((state) => state.status === 'ready');
    expect(ready[0]).toMatchObject({ commands: [{ name: 'review' }], models });
    h.chat.stop();
  });

  it('stays closed when Codex exits before its models and skills are there', async () => {
    const h = harness();
    const started = h.chat.start('/worktree');
    h.reply({});
    await Promise.resolve();
    h.reply({ thread: { id: 'thread-1', turns: [] } });
    await Promise.resolve();
    expect(h.messages[h.messages.length - 1]).toMatchObject({ method: 'model/list' });
    h.proc.emit('exit');
    await started;
    expect(h.chat.state.status).toBe('closed');
  });

  it('tracks the latest context window separately from session totals and clears unknown limits', async () => {
    const h = harness();
    await h.start();
    const update = (usedTokens: number, limit: number | null) =>
      h.receive({
        method: 'thread/tokenUsage/updated',
        params: {
          threadId: 'thread-1',
          tokenUsage: {
            total: { totalTokens: 900000, inputTokens: 800000, outputTokens: 100000 },
            last: { totalTokens: usedTokens },
            modelContextWindow: limit,
          },
        },
      });
    update(150000, 200000);
    expect(h.chat.state.contextUsage).toEqual({ usedTokens: 150000, maxTokens: 200000 });
    update(50000, 200000); // Context shrinks after compaction; session totals do not.
    expect(h.chat.state.contextUsage?.usedTokens).toBe(50000);
    expect(h.chat.state.tokenUsage?.totalTokens).toBe(900000);
    update(210000, 200000);
    expect(h.chat.state.contextUsage?.usedTokens).toBe(210000);
    for (const limit of [null, 0, -1]) {
      update(100, limit);
      expect(h.chat.state.contextUsage).toBeUndefined();
    }
    update(-1, 200000);
    expect(h.chat.state.contextUsage).toBeUndefined();
    update(100, 200000);
    h.chat.selectModel('model-b');
    expect(h.chat.state.contextUsage).toBeUndefined();
    h.chat.stop();
  });

  it('uses cumulative conversation tokens without adding repeated updates', async () => {
    const h = harness();
    await h.start();
    const usage = (totalTokens: number, threadId = 'thread-1') =>
      h.receive({
        method: 'thread/tokenUsage/updated',
        params: {
          threadId,
          tokenUsage: { total: { totalTokens, inputTokens: totalTokens - 100, outputTokens: 100 } },
        },
      });
    usage(1000);
    usage(1000);
    expect(h.chat.state.tokenUsage).toEqual({
      totalTokens: 1000,
      inputTokens: 900,
      outputTokens: 100,
      scope: 'conversation',
    });
    usage(2500);
    usage(9000, 'different-thread');
    usage(-1);
    expect(h.chat.state.tokenUsage?.totalTokens).toBe(2500);
    expect(h.publish).toHaveBeenLastCalledWith(
      expect.objectContaining({ tokenUsage: expect.objectContaining({ totalTokens: 2500 }) }),
    );
    h.chat.stop();
  });

  it('shows the reasoning Codex summarizes, once it has some', async () => {
    const h = harness();
    await h.start();
    const reasoning = (method: string, item: Record<string, unknown>) =>
      h.receive({
        method,
        params: { item: { type: 'reasoning', summary: [], content: [], ...item } },
      });
    reasoning('item/started', { id: 'r' });
    expect(h.chat.state.items).toEqual([]);
    reasoning('item/completed', {
      id: 'r',
      summary: ['**Checking the offset**', 'It is applied twice.'],
    });
    expect(h.chat.state.items).toMatchObject([
      { id: 'r', kind: 'thinking', text: '**Checking the offset**\n\nIt is applied twice.' },
    ]);
    // Raw reasoning stands in when Codex sends no summary.
    reasoning('item/completed', { id: 'raw', content: ['Raw step.'] });
    expect(h.chat.state.items[1]).toMatchObject({ kind: 'thinking', text: 'Raw step.' });
    h.chat.stop();
  });

  it('initializes before starting a thread and streams messages without duplicating completed items', async () => {
    const h = harness();
    await h.start();
    expect(h.chat.state.status).toBe('ready');
    const sent = h.chat.send('Fix the tests');
    expect(h.messages[h.messages.length - 1]).toMatchObject({
      method: 'turn/start',
      params: { threadId: 'thread-1', input: [{ type: 'text', text: 'Fix the tests' }] },
    });
    h.reply({ turn: { id: 'turn-1' } });
    await sent;
    h.receive({
      method: 'item/started',
      params: {
        item: { id: 'u', type: 'userMessage', content: [{ type: 'text', text: 'Fix the tests' }] },
      },
    });
    h.receive({ method: 'item/agentMessage/delta', params: { itemId: 'a', delta: 'Working' } });
    h.receive({ method: 'item/agentMessage/delta', params: { itemId: 'a', delta: ' on it' } });
    h.receive({
      method: 'item/completed',
      params: { item: { id: 'a', type: 'agentMessage', text: 'Working on it' } },
    });
    h.receive({
      method: 'turn/completed',
      params: { turn: { id: 'turn-1', status: 'completed' } },
    });
    expect(h.chat.state).toMatchObject({
      status: 'ready',
      items: [
        { id: 'u', kind: 'user', text: 'Fix the tests' },
        { id: 'a', kind: 'assistant', text: 'Working on it' },
      ],
    });
    h.chat.stop();
  });

  it('streams text as patches of the changed items and sends the full state at turn end', async () => {
    const h = harness();
    await h.start();
    h.receive({ method: 'turn/started', params: { turn: { id: 'turn-1' } } });
    h.receive({
      method: 'item/completed',
      params: {
        item: { id: 'u', type: 'userMessage', content: [{ type: 'text', text: 'Run the tests' }] },
      },
    });
    h.receive({
      method: 'item/started',
      params: { item: { id: 'cmd', type: 'commandExecution', command: 'npm test' } },
    });
    // Copies: a full state is the chat's own object, which later events change.
    const sent: ChatStateMessage[] = [];
    h.publish.mockImplementation((message: ChatStateMessage) => {
      sent.push(structuredClone(message));
    });
    const observed: (string | undefined)[] = [];
    h.chat.observe((state) => observed.push(state.items.find((item) => item.id === 'a')?.text));
    const before = structuredClone(h.chat.state);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const delta = (method: string, itemId: string, text: string) =>
      h.receive({ method, params: { itemId, delta: text } });

    delta('item/commandExecution/outputDelta', 'cmd', 'PASS ');
    delta('item/agentMessage/delta', 'a', 'All');
    delta('item/agentMessage/delta', 'a', ' green');
    await vi.advanceTimersByTimeAsync(50);
    delta('item/agentMessage/delta', 'a', '.');
    await vi.advanceTimersByTimeAsync(50);

    expect(sent.map(isChatStatePatch)).toEqual([true, true]);
    expect(sent[0]).toMatchObject({
      items: [
        { id: 'cmd', text: 'PASS ' },
        { id: 'a', kind: 'assistant', text: 'All green' },
      ],
    });
    expect(sent[1]).toMatchObject({
      items: [{ id: 'a', kind: 'assistant', text: 'All green.' }],
      itemIds: ['u', 'cmd', 'a'],
    });
    // Applied in order, the patches rebuild exactly the state the chat holds.
    let rebuilt: AgentChatState | undefined = before;
    for (const message of sent)
      rebuilt = isChatStatePatch(message) ? applyChatStatePatch(rebuilt, message) : message;
    expect(rebuilt).toEqual(structuredClone(h.chat.state));
    // Observers such as the phone UI still see the whole state on every tick.
    expect(observed).toEqual(['All green', 'All green.']);

    h.receive({
      method: 'turn/completed',
      params: { turn: { id: 'turn-1', status: 'completed' } },
    });
    expect(sent).toHaveLength(3);
    expect(isChatStatePatch(sent[2])).toBe(false);
    expect(sent[2]).toMatchObject({ status: 'ready' });
    h.chat.stop();
  });

  it('keeps only the end of long command output, marked as cut, and all of a reply', async () => {
    const h = harness();
    await h.start();
    const command = { id: 'cmd', type: 'commandExecution', command: 'npm test' };
    h.receive({ method: 'item/started', params: { item: command } });
    const sent: ChatStateMessage[] = [];
    h.publish.mockImplementation((message: ChatStateMessage) => {
      sent.push(structuredClone(message));
    });
    let rebuilt: AgentChatState | undefined = structuredClone(h.chat.state);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const text = (id: string) => h.chat.state.items.find((item) => item.id === id)?.text ?? '';
    // 100 chunks of 1,000 characters: more than twice what a chat keeps of a command.
    const chunks = Array.from({ length: 100 }, (_, i) => `chunk ${i} `.padEnd(999, '.') + '\n');
    for (const delta of chunks) {
      h.receive({
        method: 'item/commandExecution/outputDelta',
        params: { itemId: 'cmd', delta },
      });
      h.receive({ method: 'item/agentMessage/delta', params: { itemId: 'a', delta } });
      expect(text('cmd').length).toBeLessThanOrEqual(40_000);
      await vi.advanceTimersByTimeAsync(50);
    }

    const cut = text('cmd');
    expect(cut.length).toBe(40_000);
    expect(cut.startsWith('[Earlier output cut]\n')).toBe(true);
    expect(cut.split('[Earlier output cut]')).toHaveLength(2);
    expect(cut.endsWith(chunks.slice(-39).join(''))).toBe(true);
    expect(text('a')).toBe(chunks.join(''));
    // The view applies the patches to what it has, and must end up with the same text.
    for (const message of sent)
      rebuilt = isChatStatePatch(message) ? applyChatStatePatch(rebuilt, message) : message;
    expect(rebuilt?.items).toEqual(structuredClone(h.chat.state.items));

    // Codex repeats the whole output when the command ends. A PR link in the part
    // that is cut still counts.
    h.receive({
      method: 'item/completed',
      params: {
        item: { ...command, exitCode: 0, aggregatedOutput: `${prUrl}\n${chunks.join('')}` },
      },
    });
    expect(text('cmd')).toBe(cut);
    expect(h.chat.state.printedPrUrl).toBe(prUrl);
    h.chat.stop();
  });

  it.each(['other-thread', 'previous-turn'])(
    'keeps working when %s finishes before the active turn',
    async (source) => {
      const h = harness();
      await h.start();
      const sent = h.chat.send('Keep working');
      h.reply({ turn: { id: 'active-turn' } });
      await sent;
      h.receive({
        method: 'item/started',
        params: {
          threadId: 'thread-1',
          item: { id: 'tool', type: 'commandExecution', command: 'npm test' },
        },
      });
      const threadId = source === 'other-thread' ? 'thread-2' : 'thread-1';
      h.receive({
        method: 'turn/completed',
        params: { threadId, turn: { id: 'older-turn', status: 'completed' } },
      });
      expect(h.chat.state.status).toBe('working');
      expect(h.chat.state.items[0].activity?.status).toBe('running');

      // Stop must still address the active turn, even after unrelated events.
      const stopped = h.chat.interrupt();
      expect(h.messages[h.messages.length - 1]).toMatchObject({
        method: 'turn/interrupt',
        params: { threadId: 'thread-1', turnId: 'active-turn' },
      });
      h.reply({});
      await stopped;
      h.receive({
        method: 'turn/completed',
        params: {
          threadId: 'thread-1',
          turn: { id: 'active-turn', status: 'interrupted' },
        },
      });
      expect(h.chat.state.status).toBe('ready');
      h.chat.stop();
    },
  );

  it('ignores another thread starting or streaming while this conversation is idle', async () => {
    const h = harness();
    await h.start();
    h.publish.mockClear();
    h.receive({
      method: 'turn/started',
      params: { threadId: 'thread-2', turn: { id: 'other-turn' } },
    });
    h.receive({
      method: 'item/agentMessage/delta',
      params: { threadId: 'thread-2', itemId: 'other-message', delta: 'Still working' },
    });
    expect(h.chat.state.status).toBe('ready');
    expect(h.chat.state.items).toEqual([]);
    expect(h.publish).not.toHaveBeenCalled();
    h.chat.stop();
  });

  it('clears resolved child-thread requests while the parent keeps working', async () => {
    const h = harness();
    await h.start();
    const sent = h.chat.send('Delegate this task');
    h.reply({ turn: { id: 'parent-turn' } });
    await sent;
    h.receive({
      id: 'child-request',
      method: 'item/commandExecution/requestApproval',
      params: { threadId: 'child-thread', command: 'npm test' },
    });
    expect(h.chat.state.requests).toHaveLength(1);
    h.receive({
      method: 'serverRequest/resolved',
      params: { threadId: 'child-thread', requestId: 'child-request' },
    });
    expect(h.chat.state.requests).toEqual([]);
    expect(h.chat.state.status).toBe('working');
    h.chat.stop();
  });

  it('shows the change a file-change approval asks for on its card', async () => {
    const h = harness();
    await h.start();
    const sent = h.chat.send('Fix the date');
    h.reply({ turn: { id: 'turn' } });
    await sent;
    const changes = [
      { path: 'src/dates.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-old\n+new' },
    ];
    h.receive({
      method: 'item/started',
      params: { item: { id: 'edit', type: 'fileChange', status: 'inProgress', changes } },
    });
    h.receive({
      id: 'approve-edit',
      method: 'item/fileChange/requestApproval',
      params: { itemId: 'edit' },
    });
    expect(h.chat.state.requests[0]?.diffs).toEqual([
      { path: 'src/dates.ts', diff: '@@ -1 +1 @@\n-old\n+new', added: 1, removed: 1 },
    ]);
    // Only the run with this edit in it waits for the user.
    expect(h.chat.state.requests[0]?.callId).toBe('edit');
    h.chat.stop();
  });

  it('resumes the exact saved conversation and restores its history', async () => {
    const h = harness();
    await h.start('saved-thread', [
      { items: [{ id: 'a', type: 'agentMessage', text: 'Earlier reply' }] },
    ]);
    expect(h.messages[2]).toMatchObject({ params: { threadId: 'saved-thread' } });
    expect(h.chat.state.items[0]?.text).toBe('Earlier reply');
    h.receive({ method: 'item/agentMessage/delta', params: { itemId: 'b', delta: 'Next' } });
    h.receive({ method: 'item/agentMessage/delta', params: { itemId: 'a', delta: '!' } });
    expect(h.chat.state.items).toMatchObject([
      { id: 'a', text: 'Earlier reply!' },
      { id: 'b', text: 'Next' },
    ]);
    h.chat.stop();
  });

  it('tracks command status without changing or duplicating its output', async () => {
    const h = harness();
    await h.start();
    const item = { id: 'cmd', type: 'commandExecution', command: 'npm test', aggregatedOutput: '' };
    h.receive({ method: 'item/started', params: { item: { ...item, status: 'inProgress' } } });
    expect(h.chat.state.items[0]?.activity).toEqual({
      type: 'command',
      command: 'npm test',
      label: 'npm test',
      status: 'running',
    });
    h.receive({
      method: 'item/commandExecution/outputDelta',
      params: { itemId: 'cmd', delta: 'Failed test' },
    });
    expect(h.chat.state.items[0]?.text).toBe('Failed test');
    h.receive({
      method: 'item/completed',
      params: {
        item: {
          ...item,
          status: 'completed',
          exitCode: 1,
          aggregatedOutput: 'Failed test',
        },
      },
    });
    expect(h.chat.state.items).toHaveLength(1);
    expect(h.chat.state.items[0]).toMatchObject({
      text: 'Failed test',
      activity: { command: 'npm test', status: 'failed', exitCode: 1 },
    });
    h.chat.stop();
  });

  it("dates the user's messages and times each turn, from history and live", async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const h = harness();
    await h.start('saved', [
      {
        id: 'turn-1',
        startedAt: Date.UTC(2026, 11, 11, 9) / 1000,
        completedAt: Date.UTC(2026, 11, 11, 9, 1, 30) / 1000,
        items: [
          { id: 'ask', type: 'userMessage', content: [{ type: 'text', text: 'Earlier' }] },
          { id: 'answer', type: 'agentMessage', text: 'Done' },
        ],
      },
    ]);
    expect(h.chat.state.items.map(({ at, tookMs }) => ({ at, tookMs }))).toEqual([
      { at: Date.UTC(2026, 11, 11, 9), tookMs: undefined },
      { at: undefined, tookMs: 90_000 },
    ]);

    vi.setSystemTime(Date.UTC(2026, 11, 11, 10));
    h.receive({ method: 'turn/started', params: { turn: { id: 'turn-2' } } });
    const user = { id: 'now', type: 'userMessage', content: [{ type: 'text', text: 'Now this' }] };
    h.receive({ method: 'item/started', params: { item: user } });
    await vi.waitFor(() => expect(h.chat.state.items).toHaveLength(3));
    vi.setSystemTime(Date.UTC(2026, 11, 11, 10, 1, 5));
    // Codex completes the message item again; it keeps the time it was sent.
    h.receive({ method: 'item/completed', params: { item: user } });
    h.receive({
      method: 'item/completed',
      params: { item: { id: 'reply', type: 'agentMessage', text: 'All set' } },
    });
    h.receive({
      method: 'turn/completed',
      params: { turn: { id: 'turn-2', status: 'completed' } },
    });
    await vi.waitFor(() => expect(h.chat.state.status).toBe('ready'));
    expect(h.chat.state.items.slice(2).map(({ at, tookMs }) => ({ at, tookMs }))).toEqual([
      { at: Date.UTC(2026, 11, 11, 10), tookMs: undefined },
      { at: undefined, tookMs: 65_000 },
    ]);
    h.chat.stop();
  });

  it('restores file changes, declined commands and failed tools from history', async () => {
    const h = harness();
    await h.start('saved', [
      {
        items: [
          {
            id: 'files',
            type: 'fileChange',
            status: 'completed',
            changes: [
              {
                path: 'src/app.ts',
                kind: { type: 'update' },
                diff: '--- a\n+++ b\n@@ -1 +1 @@\n-a\n+b',
              },
              { path: 'src/new.ts', kind: { type: 'add' }, diff: 'one\ntwo\n' },
            ],
          },
          { id: 'declined', type: 'commandExecution', command: 'npm install', status: 'declined' },
          {
            id: 'tool',
            type: 'mcpToolCall',
            server: 'docs',
            tool: 'search',
            status: 'failed',
            error: { message: 'Unavailable' },
          },
          { id: 'unfinished', type: 'commandExecution', command: 'npm test', status: 'inProgress' },
        ],
      },
    ]);
    expect(h.chat.state.items.map((item) => item.activity)).toEqual([
      {
        type: 'files',
        files: ['src/app.ts', 'src/new.ts'],
        label: '2 files',
        status: 'completed',
        // File headers go; a created file arrives whole and is shown as added.
        diffs: [
          { path: 'src/app.ts', diff: '@@ -1 +1 @@\n-a\n+b', added: 1, removed: 1 },
          { path: 'src/new.ts', diff: '@@ -0,0 +1,2 @@\n+one\n+two', added: 2, removed: 0 },
        ],
      },
      { type: 'command', command: 'npm install', label: 'npm install', status: 'declined' },
      { type: 'tool', label: 'docs / search', status: 'failed' },
      { type: 'command', command: 'npm test', label: 'npm test', status: 'interrupted' },
    ]);
    h.chat.stop();
  });

  it('shows sub-agent calls, and what the sub-agents answered once a wait ends', async () => {
    const h = harness();
    await h.start();
    const collab = (id: string, tool: string, extra = {}) => ({
      id,
      type: 'collabAgentToolCall',
      tool,
      status: 'inProgress',
      senderThreadId: 'thread-1',
      receiverThreadIds: [],
      prompt: null,
      agentsStates: {},
      ...extra,
    });
    h.receive({
      method: 'item/completed',
      params: {
        item: collab('spawn', 'spawnAgent', {
          status: 'completed',
          prompt: 'Find every caller of saveTask\nand list them',
        }),
      },
    });
    h.receive({ method: 'item/started', params: { item: collab('wait', 'wait') } });
    expect(h.chat.state.items.map((item) => item.activity)).toEqual([
      {
        type: 'tool',
        // Spawning returns at once; the tick says the agent started, not that it finished.
        label: 'Start agent: Find every caller of saveTask … (+1 more line)',
        status: 'completed',
      },
      { type: 'tool', label: 'Waiting for agents', status: 'running' },
    ]);
    h.receive({
      method: 'item/completed',
      params: {
        item: collab('wait', 'wait', {
          status: 'completed',
          agentsStates: {
            a: { status: 'completed', message: 'Three callers.' },
            b: { status: 'errored', message: null },
          },
        }),
      },
    });
    expect(h.chat.state.items[1]).toMatchObject({
      // An agent that failed without a word still says so.
      text: 'Three callers.\n\nAn agent failed.',
      activity: { status: 'completed' },
    });
    // Closing reports the agent's last state again; its answer already showed on the wait.
    h.receive({
      method: 'item/completed',
      params: {
        item: collab('close', 'closeAgent', {
          status: 'completed',
          agentsStates: { a: { status: 'shutdown', message: 'Three callers.' } },
        }),
      },
    });
    expect(h.chat.state.items[2]?.text).toBe('');
    h.receive({
      method: 'item/completed',
      params: { item: collab('stop', 'interruptAgent', { status: 'interrupted' }) },
    });
    expect(h.chat.state.items[3]?.activity).toEqual({
      type: 'tool',
      label: 'Stop agent',
      status: 'interrupted',
    });
    h.chat.stop();
  });

  it.each(['turn/completed', 'disconnect'])(
    'settles unfinished activity on %s without claiming success',
    async (ending) => {
      const h = harness();
      await h.start();
      for (const id of ['finished', 'unfinished']) {
        h.receive({
          method: 'item/started',
          params: { item: { id, type: 'commandExecution', command: id } },
        });
      }
      h.receive({
        method: 'item/completed',
        params: {
          item: {
            id: 'finished',
            type: 'commandExecution',
            command: 'finished',
            status: 'completed',
          },
        },
      });
      if (ending === 'disconnect') h.proc.emit('exit', 1);
      else h.receive({ method: ending, params: { turn: { status: 'interrupted' } } });
      expect(h.chat.state.items.map((item) => item.activity?.status)).toEqual([
        'completed',
        'interrupted',
      ]);
      h.chat.stop();
    },
  );

  it("applies the launch's model and level over the thread's, as Project chat's front desk", async () => {
    const h = harness();
    await h.start('saved', [], [], { effort: 'low' });
    expect(h.chat.state).toMatchObject({ model: 'model-a', reasoningEffort: 'low' });
    const other = harness();
    await other.start(undefined, [], [], { model: 'model-b', effort: 'medium' });
    expect(other.chat.state).toMatchObject({ model: 'model-b', reasoningEffort: 'medium' });
  });

  it('lets a new or resumed thread edit the task’s extra folders beside its worktree', async () => {
    const roots = (h: ReturnType<typeof harness>) =>
      (h.messages[2]?.params as { runtimeWorkspaceRoots?: unknown }).runtimeWorkspaceRoots;
    for (const threadId of [undefined, 'saved']) {
      const h = harness();
      await h.start(threadId, [], [], { extraFolders: ['/code/api', '/code/docs'] });
      expect(roots(h)).toEqual(['/worktree', '/code/api', '/code/docs']);
      h.chat.stop();
      // Left out, a resumed thread keeps the roots it saved, as before extra folders existed.
      const plain = harness();
      await plain.start(threadId, [], [], { extraFolders: [] });
      expect(roots(plain)).toBeUndefined();
      plain.chat.stop();
    }
  });

  it('adds the MCP servers it is given to a new or resumed thread’s config', async () => {
    const config = (h: ReturnType<typeof harness>) =>
      (h.messages[2]?.params as { config?: unknown }).config;
    const mcpServers = { 'parallel-code': { command: 'node', args: ['server.cjs'], env: {} } };
    for (const threadId of [undefined, 'saved']) {
      const h = harness();
      await h.start(threadId, [], [], { mcpServers });
      expect(config(h)).toEqual({ mcp_servers: mcpServers });
      h.chat.stop();
      const plain = harness();
      await plain.start(threadId);
      expect(config(plain)).toBeUndefined();
      plain.chat.stop();
    }
  });

  it('lets Codex’s automatic review answer requests only where the task chose it', async () => {
    for (const threadId of [undefined, 'saved']) {
      const h = harness();
      await h.start(threadId, [], [], { autoReview: true });
      expect(h.reviewer('thread/')).toBe('auto_review');
      h.chat.stop();
      // A resumed conversation keeps the review it had, so ending it has to be said.
      const ended = harness();
      await ended.start(threadId, [], [], { autoReview: false });
      expect(ended.reviewer('thread/')).toBe('user');
      ended.chat.stop();
      // Left out, the user's own Codex settings decide.
      const plain = harness();
      await plain.start(threadId);
      expect(plain.reviewer('thread/')).toBeUndefined();
      plain.chat.stop();
    }
  });

  it('switches who answers its requests with the next message', async () => {
    const h = harness();
    await h.start();
    expect(await h.turnReviewer()).toBeUndefined();
    const on = h.chat.setAutoReview(true);
    h.reply({ requirements: null });
    await on;
    expect(await h.turnReviewer()).toBe('auto_review');
    const off = h.chat.setAutoReview(false);
    // A version that cannot say what a policy allows.
    h.receive({ id: h.messages[h.messages.length - 1]?.id, error: { message: 'Unknown' } });
    await off;
    expect(await h.turnReviewer()).toBe('user');
    h.chat.stop();
  });

  it('leaves out a reviewer that the organization’s policy rules out', async () => {
    // Codex would refuse every turn that asks for it or, in older versions, let it pass.
    const h = harness();
    const policy = (...allowed: string[]) => ({ allowedApprovalsReviewers: allowed });
    await h.start(undefined, [], [], { autoReview: true }, policy('user'));
    expect(h.reviewer('thread/')).toBeUndefined();
    expect(await h.turnReviewer()).toBeUndefined();
    const refused = h.chat.setAutoReview(true);
    h.reply({ requirements: policy('user') });
    await expect(refused).rejects.toThrow('policy');
    expect(await h.turnReviewer()).toBeUndefined();
    // An older version's name for the automatic review.
    const allowed = h.chat.setAutoReview(true);
    h.reply({ requirements: policy('user', 'guardian_subagent') });
    await allowed;
    expect(await h.turnReviewer()).toBe('auto_review');
    h.chat.stop();
  });

  it('restores the resolved model and effort and applies a selection to subsequent turns', async () => {
    const h = harness();
    await h.start('saved');
    expect(h.chat.state).toMatchObject({ model: 'model-a', reasoningEffort: 'high', models });
    h.chat.selectModel('model-b');
    expect(h.chat.state).toMatchObject({ model: 'model-b', reasoningEffort: 'medium' });
    h.chat.selectModel('model-b', 'high');
    for (const text of ['First turn', 'Second turn']) {
      const sent = h.chat.send(text);
      expect(h.messages[h.messages.length - 1]).toMatchObject({
        method: 'turn/start',
        params: { model: 'model-b', effort: 'high' },
      });
      expect(() => h.chat.selectModel('model-a')).toThrow('Wait for Codex');
      h.reply({ turn: { id: text } });
      await sent;
      h.receive({ method: 'turn/completed', params: { turn: { status: 'completed' } } });
    }
    h.chat.stop();
  });

  it('rejects unavailable models and incompatible effort without changing the selection', async () => {
    const h = harness();
    await h.start();
    expect(() => h.chat.selectModel('invented-model')).toThrow('not available');
    expect(() => h.chat.selectModel('model-b', 'low')).toThrow('not supported');
    expect(h.chat.state).toMatchObject({ model: 'model-a', reasoningEffort: 'high' });
    h.chat.stop();
    expect(() => h.chat.selectModel('model-b')).toThrow('Wait for Codex');
  });

  it('loads every catalog page and recovers from a failed refresh without losing the current model', async () => {
    const h = harness();
    await h.start();
    const failed = h.chat.loadModels();
    h.receive({
      id: h.messages[h.messages.length - 1]?.id,
      error: { message: 'Catalog unavailable' },
    });
    await failed;
    expect(h.chat.state).toMatchObject({
      status: 'ready',
      model: 'model-a',
      modelsError: 'Catalog unavailable',
    });
    const retry = h.chat.loadModels();
    h.reply({ data: [models[0], { ...models[1], hidden: true }], nextCursor: 'page-2' });
    await Promise.resolve();
    expect(h.messages[h.messages.length - 1]).toMatchObject({
      method: 'model/list',
      params: { cursor: 'page-2' },
    });
    h.reply({ data: [models[1]], nextCursor: null });
    await retry;
    expect(h.chat.state.models).toEqual(models);
    expect(h.chat.state.modelsError).toBeUndefined();
    h.chat.stop();
  });

  it('requires explicit approval, replies with the original request id, and rejects stale responses', async () => {
    const h = harness();
    await h.start();
    h.receive({
      id: 'approval-1',
      method: 'item/commandExecution/requestApproval',
      params: { command: 'npm test', reason: 'Run outside sandbox?' },
    });
    expect(h.chat.state.requests[0]).toMatchObject({ id: 'approval-1', kind: 'approval' });
    expect(h.messages[h.messages.length - 1]?.id).not.toBe('approval-1');
    h.chat.respond('approval-1', { decision: 'decline' });
    expect(h.messages[h.messages.length - 1]).toEqual({
      id: 'approval-1',
      result: { decision: 'decline' },
    });
    expect(h.chat.state.requests).toEqual([]);
    expect(() => h.chat.respond('approval-1', { decision: 'accept' })).toThrow('no longer pending');
    h.chat.stop();
  });

  it("steers the running turn with a decline's note, or starts the next turn with it", async () => {
    const h = harness();
    await h.start();
    const sent = h.chat.send('Install deps');
    h.reply({ turn: { id: 'turn-1' } });
    await sent;
    const ask = (id: string) =>
      h.receive({
        id,
        method: 'item/commandExecution/requestApproval',
        params: { command: 'npm i' },
      });
    ask('approval-1');
    h.chat.respond('approval-1', { decision: 'decline', note: 'Use pnpm' });
    const steer = h.messages[h.messages.length - 1];
    expect(h.messages[h.messages.length - 2]).toEqual({
      id: 'approval-1',
      result: { decision: 'decline' },
    });
    expect(steer).toMatchObject({
      method: 'turn/steer',
      params: {
        threadId: 'thread-1',
        expectedTurnId: 'turn-1',
        input: [{ type: 'text', text: 'Use pnpm' }],
      },
    });
    h.reply({ turnId: 'turn-1' });
    await vi.waitFor(() => expect(h.chat.state.error).toBeUndefined());
    // The decline can end the turn before the note arrives: the note opens the next one.
    ask('approval-2');
    h.chat.respond('approval-2', { decision: 'decline', note: 'Then stop here' });
    h.receive({
      method: 'turn/completed',
      params: { turn: { id: 'turn-1', status: 'completed' } },
    });
    h.receive({ id: h.messages[h.messages.length - 1]?.id, error: { message: 'no active turn' } });
    await vi.waitFor(() =>
      expect(h.messages[h.messages.length - 1]).toMatchObject({
        method: 'turn/start',
        params: { input: [{ type: 'text', text: 'Then stop here' }] },
      }),
    );
    expect(h.chat.state.status).toBe('working');
    h.chat.stop();
  });

  it('answers an always-allow as a plain accept, a word its app-server knows', async () => {
    const h = harness();
    await h.start();
    h.receive({
      id: 'approval-2',
      method: 'item/commandExecution/requestApproval',
      params: { command: 'npm test' },
    });
    // Codex never offers to remember, so this can only come from a stale card.
    expect(h.chat.state.requests[0].canAlwaysAllow).toBeUndefined();
    h.chat.respond('approval-2', { decision: 'accept-always' });
    expect(h.messages[h.messages.length - 1]).toEqual({
      id: 'approval-2',
      result: { decision: 'accept' },
    });
    h.chat.stop();
  });

  it('answers structured questions and clears requests resolved by the server', async () => {
    const h = harness();
    await h.start();
    const request = {
      id: 99,
      method: 'item/tool/requestUserInput',
      params: {
        questions: [
          {
            id: 'choice',
            question: 'Which approach?',
            options: [{ label: 'Simple', description: 'Smallest change' }],
          },
        ],
      },
    };
    h.receive(request);
    h.chat.respond(99, { decision: 'accept', answers: { choice: 'Simple' } });
    expect(h.messages[h.messages.length - 1]).toEqual({
      id: 99,
      result: { answers: { choice: { answers: ['Simple'] } } },
    });
    h.receive(request);
    h.receive({ method: 'serverRequest/resolved', params: { requestId: 99 } });
    expect(h.chat.state.requests).toEqual([]);
    h.chat.stop();
  });

  it('interrupts the active turn and refuses overlapping sends', async () => {
    const h = harness();
    await h.start();
    const send = h.chat.send('Work');
    h.reply({ turn: { id: 'turn-1' } });
    await send;
    await expect(h.chat.send('Another')).rejects.toThrow('Wait for Codex');
    const interrupt = h.chat.interrupt();
    expect(h.messages[h.messages.length - 1]).toMatchObject({
      method: 'turn/interrupt',
      params: { threadId: 'thread-1', turnId: 'turn-1' },
    });
    h.reply({});
    await interrupt;
    expect(h.chat.state.status).toBe('working');
    h.receive({ method: 'turn/completed', params: { turn: { status: 'interrupted' } } });
    expect(h.chat.state.status).toBe('ready');
    h.chat.stop();
  });

  describe('Codex’s automatic review', () => {
    const review = (targetItemId: string, status: string, rationale: string | null) => ({
      method: 'item/autoApprovalReview/completed',
      params: { threadId: 'thread-1', targetItemId, review: { status, rationale } },
    });
    const command = (id: string, status: string) => ({
      method: status === 'inProgress' ? 'item/started' : 'item/completed',
      params: {
        threadId: 'thread-1',
        item: {
          id,
          type: 'commandExecution',
          command: 'git push',
          status,
          aggregatedOutput: null,
        },
      },
    });
    const stopped = {
      method: 'turn/completed',
      params: { turn: { id: 'turn-1', status: 'interrupted', error: null } },
    };
    async function working() {
      const h = harness();
      await h.start();
      const send = async () => {
        const sent = h.chat.send('Publish it');
        h.reply({ turn: { id: 'turn-1' } });
        await sent;
      };
      await send();
      return { ...h, send };
    }

    it('says on a refused step why it did not run', async () => {
      const h = await working();
      h.receive(command('refused', 'inProgress'));
      h.receive(review('refused', 'denied', 'It would send private code away.'));
      h.receive(command('refused', 'declined'));
      h.receive(command('allowed', 'inProgress'));
      h.receive(review('allowed', 'approved', 'Harmless.'));
      h.receive(command('allowed', 'completed'));
      expect(h.chat.state.items.map((item) => [item.activity?.status, item.text])).toEqual([
        ['declined', 'Codex’s automatic review refused this: It would send private code away.'],
        ['completed', ''],
      ]);
      h.chat.stop();
    });

    it('fails a turn it ended, and the next message clears that', async () => {
      const h = await working();
      h.receive(review('a', 'denied', 'It would send private code away.'));
      h.receive(review('b', 'timedOut', null));
      h.receive(stopped);
      expect(h.chat.state).toMatchObject({ status: 'ready', interrupted: true });
      expect(h.chat.state.error).toBe(
        'Codex’s automatic review ended this turn after refusing several steps. The last reason it gave: It would send private code away.',
      );
      await h.send();
      expect(h.chat.state.error).toBeUndefined();
      h.receive(stopped);
      // Nothing was refused in this one.
      expect(h.chat.state.error).toBeUndefined();
      h.chat.stop();
    });

    it('leaves a turn the user stopped alone, also when it refused something before', async () => {
      const h = await working();
      h.receive(review('a', 'denied', 'It would send private code away.'));
      const stop = h.chat.interrupt();
      h.reply({});
      await stop;
      h.receive(stopped);
      expect(h.chat.state).toMatchObject({ status: 'ready', interrupted: true });
      expect(h.chat.state.error).toBeUndefined();
      // The user's Stop counts for that turn alone.
      await h.send();
      h.receive(review('b', 'denied', 'It would delete the database.'));
      h.receive(stopped);
      expect(h.chat.state.error).toContain('It would delete the database.');
      h.chat.stop();
    });
  });

  it('asks before an MCP tool call and answers in the elicitation shape', async () => {
    const h = harness();
    await h.start();
    h.receive({
      id: 80,
      method: 'mcpServer/elicitation/request',
      params: {
        threadId: 'thread-1',
        serverName: 'parallel-code',
        mode: 'form',
        message: 'Allow the parallel-code MCP server to run tool "create_task"?',
        requestedSchema: { type: 'object', properties: {} },
        _meta: { codex_approval_kind: 'mcp_tool_call', tool_params: { name: 'x' } },
      },
    });
    expect(h.chat.state.error).toBeUndefined();
    expect(h.chat.state.requests[0]).toMatchObject({
      id: 80,
      kind: 'approval',
      action: 'MCP parallel-code',
      text: expect.stringContaining('create_task'),
      details: expect.stringContaining('"name": "x"'),
      // The message names the tool, not what it is called with.
      partial: true,
    });
    h.chat.respond(80, { decision: 'accept' });
    expect(h.messages[h.messages.length - 1]).toEqual({
      id: 80,
      result: { action: 'accept', content: {} },
    });
    h.chat.stop();
  });

  it('approves MCP tool calls sent in the OpenAI form mode and drops answered state with the turn', async () => {
    const h = harness();
    await h.start();
    const elicit = (id: number) =>
      h.receive({
        id,
        method: 'mcpServer/elicitation/request',
        params: {
          serverName: 'parallel-code',
          mode: 'openai/form',
          message: 'Allow tool?',
          requestedSchema: { type: 'object', properties: {} },
        },
      });
    elicit(84);
    expect(h.chat.state.requests[0]).toMatchObject({ id: 84, kind: 'approval' });
    h.receive({ method: 'serverRequest/resolved', params: { requestId: 84 } });
    expect(h.chat.state.requests).toEqual([]);
    elicit(85);
    h.receive({ method: 'turn/completed', params: { turn: { status: 'completed' } } });
    expect(h.chat.state.requests).toEqual([]);
    // A stale card cannot answer an elicitation Codex already settled.
    expect(() => h.chat.respond(85, { decision: 'accept' })).toThrow('no longer pending');
    // A later ordinary request reusing the id is answered in its own shape.
    h.receive({
      id: 85,
      method: 'item/commandExecution/requestApproval',
      params: { command: 'ls' },
    });
    h.chat.respond(85, { decision: 'accept' });
    expect(h.messages[h.messages.length - 1]).toEqual({ id: 85, result: { decision: 'accept' } });
    h.chat.stop();
  });

  it('cancels MCP forms with fields and URL elicitations instead of erroring them', async () => {
    const h = harness();
    await h.start();
    h.receive({
      id: 83,
      method: 'mcpServer/elicitation/request',
      params: {
        serverName: 'tags',
        mode: 'form',
        message: 'Pick tags',
        requestedSchema: {
          type: 'object',
          properties: { tags: { type: 'array', items: { type: 'string', enum: ['a', 'b'] } } },
        },
      },
    });
    expect(h.messages[h.messages.length - 1]).toEqual({ id: 83, result: { action: 'cancel' } });
    expect(h.chat.state.requests).toEqual([]);
    expect(h.chat.state.error).toContain('tags');
    // Accepting a URL elicitation means the link was opened, which the chat cannot do.
    h.receive({
      id: 86,
      method: 'mcpServer/elicitation/request',
      params: { serverName: 's', mode: 'url', message: 'Sign in', url: 'https://example.com' },
    });
    expect(h.messages[h.messages.length - 1]).toEqual({ id: 86, result: { action: 'cancel' } });
    h.chat.stop();
  });

  it('rejects unsupported server requests instead of hanging or approving them', async () => {
    const h = harness();
    await h.start();
    h.receive({ id: 70, method: 'future/approval', params: {} });
    expect(h.messages[h.messages.length - 1]).toMatchObject({ id: 70, error: { code: -32601 } });
    expect(h.chat.state.error).toContain('unsupported');
    h.chat.stop();
  });

  it('honors Stop even before the turn-start acknowledgement arrives', async () => {
    const h = harness();
    await h.start();
    const sending = h.chat.send('Work');
    await h.chat.interrupt();
    expect(h.messages[h.messages.length - 1]?.method).toBe('turn/start');
    h.reply({ turn: { id: 'turn-1' } });
    await sending;
    expect(h.messages[h.messages.length - 1]).toMatchObject({
      method: 'turn/interrupt',
      params: { turnId: 'turn-1' },
    });
    h.reply({});
    await Promise.resolve();
    h.chat.stop();
  });

  it('does not revive a stopped process when a pending send fails or late events arrive', async () => {
    const h = harness();
    await h.start();
    const sending = h.chat.send('Work');
    h.chat.stop();
    await expect(sending).rejects.toThrow('stopped');
    h.receive({ method: 'turn/completed', params: { turn: { status: 'completed' } } });
    expect(h.chat.state.status).toBe('closed');
  });

  it('reports RPC errors and lets the user retry a rejected turn', async () => {
    const h = harness();
    await h.start();
    const sending = h.chat.send('Work');
    h.receive({
      id: h.messages[h.messages.length - 1]?.id,
      error: { message: 'Sign in to Codex first' },
    });
    await expect(sending).rejects.toThrow('Sign in');
    expect(h.chat.state).toMatchObject({ status: 'ready', error: 'Sign in to Codex first' });
    h.chat.stop();
  });

  it('keeps working through a retryable error and finishes without an error', async () => {
    const h = harness();
    await h.start();
    const sending = h.chat.send('Work');
    h.reply({ turn: { id: 'turn-1' } });
    await sending;
    h.receive({
      method: 'error',
      params: {
        threadId: 'thread-1',
        turnId: 'turn-1',
        willRetry: true,
        error: { message: 'Reconnecting…' },
      },
    });
    expect(h.chat.state.status).toBe('working');
    expect(h.chat.state.error).toBeUndefined();
    h.receive({
      method: 'turn/completed',
      params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed' } },
    });
    expect(h.chat.state.status).toBe('ready');
    expect(h.chat.state.error).toBeUndefined();
    h.chat.stop();
  });

  it('reports a terminal error notification', async () => {
    const h = harness();
    await h.start();
    h.receive({
      method: 'error',
      params: {
        threadId: 'thread-1',
        willRetry: false,
        error: { message: 'Connection lost' },
      },
    });
    expect(h.chat.state.error).toBe('Connection lost');
    h.chat.stop();
  });

  it('rejects pending requests and clears approvals on process exit', async () => {
    const h = harness();
    const start = h.chat.start('/worktree');
    h.proc.emit('exit', 1);
    await expect(start).rejects.toThrow('disconnected');
    expect(h.chat.state.status).toBe('closed');
    expect(h.chat.state.requests).toEqual([]);
  });

  it('terminates a stalled initialization rather than retaining a pending promise', async () => {
    vi.useFakeTimers();
    const h = harness();
    const starting = h.chat.start('/worktree');
    const rejected = expect(starting).rejects.toThrow('timed out');
    await vi.advanceTimersByTimeAsync(60_000);
    await rejected;
    expect(h.proc.kill).toHaveBeenCalled();
    expect(h.chat.state.status).toBe('closed');
  });
});

it('waits for the app-server to close before handing its exact session and settings to Terminal', async () => {
  const h = harness();
  await h.start();
  const released = vi.fn();
  const handoff = h.chat.release().then(released);
  await Promise.resolve();
  expect(h.proc.kill).toHaveBeenCalledWith('SIGTERM');
  expect(released).not.toHaveBeenCalled();
  await expect(h.chat.send('Too late')).rejects.toThrow();
  h.proc.emit('close');
  await handoff;
  expect(released).toHaveBeenCalledWith({
    threadId: 'thread-1',
    model: 'model-a',
    reasoningEffort: 'high',
  });
});

it('refuses handoff while a turn or permission request is pending', async () => {
  const h = harness();
  await h.start();
  h.receive({ method: 'turn/started', params: { turn: { id: 'turn' } } });
  await expect(h.chat.release()).rejects.toThrow('Finish or stop');
  h.receive({ method: 'turn/completed', params: { turn: { id: 'turn' } } });
  h.receive({ id: 99, method: 'item/commandExecution/requestApproval', params: {} });
  await expect(h.chat.release()).rejects.toThrow('pending requests');
  expect(h.proc.kill).not.toHaveBeenCalled();
  h.chat.stop();
  h.proc.emit('close');
});

it('sends images as multimodal input and exposes agent plans and interruption state', async () => {
  const h = harness();
  await h.start();
  const sent = h.chat.send('Inspect this', [
    { name: 'screen.png', mediaType: 'image/png', data: 'aGVsbG8=' },
  ]);
  expect(h.messages[h.messages.length - 1]).toMatchObject({
    method: 'turn/start',
    params: {
      input: [
        { type: 'text', text: 'Inspect this' },
        { type: 'image', url: 'data:image/png;base64,aGVsbG8=' },
      ],
    },
  });
  h.reply({ turn: { id: 'turn' } });
  await sent;
  h.receive({
    method: 'turn/plan/updated',
    params: {
      plan: [
        { step: 'Inspect', status: 'completed' },
        { step: 'Fix', status: 'inProgress' },
      ],
    },
  });
  expect(h.chat.state.plan).toEqual([
    { step: 'Inspect', status: 'completed' },
    { step: 'Fix', status: 'in_progress' },
  ]);
  h.receive({ method: 'turn/completed', params: { turn: { status: 'interrupted' } } });
  expect(h.chat.state.interrupted).toBe(true);
  expect(h.chat.state.status).toBe('ready');
});

describe('stopping the app-server', () => {
  it('gives the process group a grace period on an ordinary stop', async () => {
    const h = harness();
    await h.start();
    h.chat.stop();
    expect(h.proc.kill.mock.calls.map(([signal]) => signal)).toEqual(['SIGTERM']);
  });

  it('kills the group outright when the app is quitting', async () => {
    const h = harness();
    await h.start();
    // On quit the grace timer is unref'd and Electron exits long before 2 s, so a group that
    // ignores SIGTERM would outlive the app with nobody left to kill it.
    h.chat.stop(true);
    expect(h.proc.kill.mock.calls.map(([signal]) => signal)).toEqual(['SIGTERM', 'SIGKILL']);
  });

  describe('with everything it started', () => {
    /** No system gives out a pid this high, so nothing real could be stopped. */
    const PID = 2 ** 31;
    const TASKKILL = ['taskkill', ['/pid', '2147483648', '/T', '/F'], expect.any(Object)] as const;
    const kill = vi.spyOn(process, 'kill');
    beforeEach(() => {
      kill.mockReturnValue(true);
      vi.mocked(spawn).mockImplementation(() => new EventEmitter() as ChildProcess);
    });
    afterEach(() => vi.clearAllMocks());
    afterAll(() => kill.mockRestore());

    async function chatOn(system: NodeJS.Platform) {
      runOn(system);
      const h = harness();
      const proc = Object.assign(h.proc, { pid: PID, signalCode: null });
      await h.start();
      return { chat: h.chat, proc };
    }

    it('has Windows end the process tree', async () => {
      const { chat } = await chatOn('win32');
      chat.stop();
      expect(spawn).toHaveBeenCalledExactlyOnceWith(...TASKKILL);
      // Windows has no process groups: a signal to one fails there and stops nothing.
      expect(kill).not.toHaveBeenCalled();
    });

    it('waits for Windows to end it when the app quits, which would end taskkill too', async () => {
      const { chat } = await chatOn('win32');
      chat.stop(true);
      expect(spawnSync).toHaveBeenCalledExactlyOnceWith(...TASKKILL);
      expect(spawn).not.toHaveBeenCalled();
    });

    it('hands over to Terminal once Windows has ended it', async () => {
      const { chat, proc } = await chatOn('win32');
      vi.mocked(spawn).mockImplementation(() => {
        setImmediate(() => proc.emit('close'));
        return new EventEmitter() as ChildProcess;
      });
      await expect(chat.release()).resolves.toMatchObject({ threadId: 'thread-1' });
      expect(spawn).toHaveBeenCalledExactlyOnceWith(...TASKKILL);
    });

    it.each([
      ['has exited', { exitCode: 1, signalCode: null }],
      ['was killed', { exitCode: null, signalCode: 'SIGKILL' }],
    ])('leaves the pid alone on Windows once Codex %s', async (_, ended) => {
      const { chat, proc } = await chatOn('win32');
      Object.assign(proc, ended);
      // Its end stops the chat, and by then the pid can be another program's.
      proc.emit('exit');
      chat.stop(true);
      expect(chat.state.status).toBe('closed');
      expect(spawn).not.toHaveBeenCalled();
      expect(spawnSync).not.toHaveBeenCalled();
    });

    it.each(['darwin', 'linux'] as const)('signals the process group on %s', async (system) => {
      const { chat } = await chatOn(system);
      vi.useFakeTimers();
      chat.stop();
      expect(kill.mock.calls).toEqual([[-PID, 'SIGTERM']]);
      vi.advanceTimersByTime(2_000);
      expect(kill.mock.calls).toEqual([
        [-PID, 'SIGTERM'],
        [-PID, 'SIGKILL'],
      ]);
      expect(spawn).not.toHaveBeenCalled();
    });

    it.each(['darwin', 'linux'] as const)('kills it at once on %s on quit', async (system) => {
      const { chat } = await chatOn(system);
      chat.stop(true);
      expect(kill.mock.calls).toEqual([
        [-PID, 'SIGTERM'],
        [-PID, 'SIGKILL'],
      ]);
      expect(spawnSync).not.toHaveBeenCalled();
    });
  });
});
