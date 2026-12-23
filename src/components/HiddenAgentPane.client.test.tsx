import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { setStore } from '../store/core';
import type { Agent, Task } from '../store/types';
import { HiddenAgentPane } from './HiddenAgentPane';

const chat = vi.hoisted(() => ({ offerPlace: (_place: HTMLElement | undefined) => {} }));

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(), Channel: vi.fn() }));
vi.mock('./TaskAITerminal', () => ({
  TaskAITerminal: (props: { onCardsPlace?: (place: HTMLElement | undefined) => void }) => {
    // eslint-disable-next-line solid/reactivity -- the test calls it, as the chat would
    chat.offerPlace = (place) => props.onCardsPlace?.(place);
    return <div class="agent-term" />;
  },
}));
vi.mock('./PromptInput', () => ({ PromptInput: () => <textarea class="terminal-prompt" /> }));
vi.mock('../documents/agent-task', () => ({ rearmDocumentAgents: vi.fn() }));

const task = (view: 'chat' | undefined, id = 'kanban-agent-proj'): Task =>
  ({
    id,
    name: 'Project chat',
    projectId: 'proj',
    gitIsolation: 'none',
    branchName: '',
    worktreePath: '/repo',
    agentIds: ['agent-1'],
    shellAgentIds: [],
    notes: '',
    lastPrompt: '',
    mainAgentView: view,
  }) as Task;

let host: HTMLDivElement;
let dispose: (() => void) | undefined;

function mount(t: Task) {
  setStore('tasks', t.id, t);
  dispose = render(
    () => (
      <HiddenAgentPane task={t} visible fallback={<p />} beforePrompt={<p class="tray">Tray</p>} />
    ),
    host,
  );
}

describe('HiddenAgentPane', () => {
  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    setStore('agents', 'agent-1', {
      id: 'agent-1',
      taskId: 'kanban-agent-proj',
      def: { id: 'claude-code', name: 'Claude Code', command: 'claude', args: [] },
      status: 'running',
    } as unknown as Agent);
  });

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    host.remove();
    setStore('tasks', {});
    setStore('agents', {});
  });

  it('shows the terminal prompt box in terminal view', () => {
    mount(task(undefined));
    expect(host.querySelector('.terminal-prompt')).not.toBeNull();
  });

  // The chat has its own composer; a second box would take the same prompt.
  it('shows no terminal prompt box in chat view', () => {
    mount(task('chat'));
    expect(host.querySelector('.terminal-prompt')).toBeNull();
  });

  it('shows the tray in the place the chat offers above its prompt box, else above its own', () => {
    mount(task('chat'));
    const tray = host.querySelector('.docws-agent-prompt .tray');
    expect(tray).not.toBeNull();
    const place = document.createElement('div');
    chat.offerPlace(place);
    expect(place.querySelector('.tray')).toBe(tray);
    expect(host.querySelector('.tray')).toBeNull();
    chat.offerPlace(undefined);
    expect(host.querySelector('.docws-agent-prompt .tray')).toBe(tray);
  });

  // A document workspace queues an instruction for a busy agent, and only the
  // terminal prompt box sends it once the agent is free.
  it('keeps the terminal prompt box for other agents in chat view', () => {
    mount(task('chat', 'doc-agent-proj'));
    expect(host.querySelector('.terminal-prompt')).not.toBeNull();
  });
});
