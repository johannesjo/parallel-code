// A task whose agent runs in the chat view sends no hook reports, so what the
// board, the Activity card and the status tooltip say must come from the chat.
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createEffect, createRoot } from 'solid-js';
import { produce } from 'solid-js/store';
import type { AgentChatState, ChatItem } from '../../electron/shared/agent-chat-types';
import { activityLine } from './task-state';
import { appFactCard } from '../lib/app-facts';
import { applyAgentHookEvent, clearAgentHookStatus } from './agentHookStatus';
import { cardTaskState } from './app-facts';
import { setStore, store } from './core';
import { getTaskActivityTooltip } from './taskStatus';
import type { Task } from './types';

const task = {
  id: 't',
  projectId: 'p',
  agentIds: ['a'],
  shellAgentIds: [],
  mainAgentView: 'chat',
  // The Activity card stays hidden until a turn was sent.
  promptHistory: [{ text: 'Fix the login', sentAt: 0 }],
} as unknown as Task;

const reply: ChatItem = { id: 'r', kind: 'assistant', text: 'Fixed the login.\nDetails below.' };
const test: ChatItem = {
  id: 'run',
  kind: 'tool',
  text: '',
  activity: { type: 'command', label: 'npm test', status: 'running' },
};
const tested: ChatItem = {
  ...test,
  activity: { type: 'command', label: 'npm test', status: 'completed' },
};

function chatTask(chat: Partial<AgentChatState>, withAgents: Task = task): void {
  // A copy, since the store would otherwise write through to the shared fixture.
  setStore('tasks', 't', { ...withAgents });
  setStore('agents', 'a', {
    id: 'a',
    taskId: 't',
    status: 'running',
    def: { id: 'claude-code', name: 'Claude Code' },
    chatState: { status: 'ready', items: [], requests: [], ...chat },
  } as never);
}

afterEach(() => {
  clearAgentHookStatus('b');
  setStore(
    produce((s) => {
      s.tasks = {};
      s.agents = {};
      s.cardDefinitions = [];
    }),
  );
});

describe('a chat task’s activity', () => {
  it('names the running tool on the card, timed from the turn’s start', () => {
    chatTask({ status: 'working', startedAt: 1_000, items: [reply, test] });
    expect(activityLine(task)).toEqual({ text: 'npm test', since: 1_000 });
  });

  it('shows the last reply on the card once the turn ends', () => {
    chatTask({ status: 'ready', startedAt: 1_000, items: [reply, tested] });
    expect(activityLine(task).text).toBe('Fixed the login.');
  });

  it('shows the last reply on the card without its Markdown markup', () => {
    const marked: ChatItem = { id: 'm', kind: 'assistant', text: '`dayKey()` uses **UTC** now.' };
    chatTask({ status: 'ready', startedAt: 1_000, items: [marked] });
    expect(activityLine(task).text).toBe('dayKey() uses UTC now.');
  });

  it('names the agent before the chat has said anything', () => {
    chatTask({ status: 'ready' });
    expect(activityLine(task).text).toBe('Claude Code');
  });

  it('says how long the turn has run on the Activity card, and idle after it', () => {
    setStore('cardDefinitions', [appFactCard('activity', true)]);
    chatTask({ status: 'working', startedAt: 0, items: [test] });
    expect(cardTaskState(task, 5 * 60_000).cards?.activity?.values.now).toEqual({
      type: 'line',
      text: 'Working, for 5m',
    });
    chatTask({ status: 'ready', startedAt: 0, items: [tested] });
    expect(cardTaskState(task, 5 * 60_000).cards?.activity?.values.now).toEqual({
      type: 'line',
      text: 'Idle',
    });
  });

  it('counts no time while the chat reconnects or switches model', () => {
    setStore('cardDefinitions', [appFactCard('activity', true)]);
    // A model switch keeps the last turn's start, which is not when this began.
    chatTask({ status: 'starting', startedAt: 0, items: [reply] });
    expect(activityLine(task)).toEqual({ text: 'Fixed the login.', since: undefined });
    expect(cardTaskState(task, 5 * 60_000).cards?.activity?.values.now).toEqual({
      type: 'line',
      text: 'Idle',
    });
  });

  it('counts background work from the turn that started it', () => {
    setStore('cardDefinitions', [appFactCard('activity', true)]);
    chatTask({ status: 'ready', startedAt: 0, backgroundTasks: 1, items: [reply] });
    expect(cardTaskState(task, 5 * 60_000).cards?.activity?.values.now).toEqual({
      type: 'line',
      text: 'Working, for 5m',
    });
  });

  it('updates the reporting agent’s activity without refreshing unrelated cards', () => {
    chatTask({ items: [reply] });
    const other = { ...task, id: 'other', agentIds: ['b'] };
    const chatLine = vi.fn();
    const terminalLine = vi.fn();
    const dispose = createRoot((dispose) => {
      createEffect(() => chatLine(activityLine(task).text));
      createEffect(() => terminalLine(activityLine(other).text));
      return dispose;
    });
    onTestFinished(dispose);
    applyAgentHookEvent({
      agentId: 'b',
      taskId: 'other',
      state: 'done',
      event: 'Stop',
      lastAssistantMessage: 'Done',
      at: Date.now(),
    });
    expect(terminalLine).toHaveBeenLastCalledWith('Done');
    clearAgentHookStatus('b');
    expect(terminalLine).toHaveBeenLastCalledWith('');
    expect(chatLine).toHaveBeenCalledOnce();
  });

  it('still names the tool a terminal agent beside the chat is running', () => {
    chatTask({ status: 'ready', items: [reply] }, { ...task, agentIds: ['a', 'b'] });
    setStore('agents', 'b', {
      id: 'b',
      taskId: 't',
      status: 'running',
      def: { id: 'shell', command: 'bash', name: 'Shell' },
    } as never);
    applyAgentHookEvent({
      agentId: 'b',
      taskId: 't',
      state: 'working',
      event: 'PreToolUse',
      toolName: 'Bash',
      detail: 'npm run build',
      at: Date.now(),
    });
    expect(activityLine(store.tasks.t).text).toBe('Bash · npm run build');
  });

  it('tells the status tooltip the chat is the source, not an unknown', () => {
    chatTask({ status: 'working', startedAt: 0, items: [test] });
    expect(getTaskActivityTooltip('t')).toContain('Working · Activity from the chat');
    chatTask({ status: 'ready', items: [tested] });
    expect(getTaskActivityTooltip('t')).toContain('Idle · Activity from the chat');
  });
});
