import assert from 'node:assert/strict';
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import type { AgentDef } from '../ipc/types';
import { restartAgent } from '../store/agents';
import { setStore } from '../store/core';
import type { Agent, Task } from '../store/types';
import { TilingLayout } from './TilingLayout';

const [crash, setCrash] = createSignal(false);

// happy-dom has no WebGL.
vi.mock('@xterm/addon-webgl', () => ({
  WebglAddon: class {
    activate(): void {}
    dispose(): void {}
    onContextLoss() {
      return { dispose() {} };
    }
  },
}));
// The tile, its error boundary and the agent's terminal are real; the rest of the column only crashes.
vi.mock('./TaskPanel', async () => {
  const { TaskAITerminal } = await import('./TaskAITerminal');
  const RestOfColumn = () => {
    const content = () => {
      if (crash()) throw new Error('column bug');
      return 'Rest of the column';
    };
    return <aside>{content()}</aside>;
  };
  return {
    TaskPanel: (props: { task: Task }) => (
      <>
        <TaskAITerminal
          task={props.task}
          isActive
          visible
          selectedAgentId="agent-1"
          onSelectAgent={() => {}}
          promptHandle={undefined}
        />
        <RestOfColumn />
      </>
    ),
  };
});

let invoke: ReturnType<typeof vi.fn>;
let container: HTMLDivElement;
let dispose: (() => void) | undefined;

const calls = (channel: string) =>
  invoke.mock.calls.filter(([cmd]) => cmd === channel).map(([, args]) => args);
const attaches = () => calls(IPC.SpawnAgent).map((args) => args.attachExisting);

beforeEach(() => {
  setCrash(false);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('OffscreenCanvas', undefined);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    font: '',
    fillRect: vi.fn(),
    clearRect: vi.fn(),
    measureText: () => ({ width: 8 }),
  } as unknown as CanvasRenderingContext2D);
  invoke = vi.fn((cmd: string) =>
    Promise.resolve(cmd === IPC.SpawnAgent ? { canvasTools: false } : undefined),
  );
  vi.stubGlobal('electron', { ipcRenderer: { invoke, on: () => () => undefined } });
  const def = { id: 'claude-code', name: 'Claude Code', command: 'claude', args: [] };
  setStore('agents', 'agent-1', {
    id: 'agent-1',
    taskId: 'task-1',
    def: { ...def, resume_args: [], skip_permissions_args: [], description: '' } as AgentDef,
    status: 'running',
    lastOutput: [],
    generation: 0,
  } as unknown as Agent);
  setStore('tasks', 'task-1', {
    id: 'task-1',
    name: 'Task',
    projectId: 'project-1',
    branchName: 'task/one',
    worktreePath: '/repo/one',
    gitIsolation: 'worktree',
    agentIds: ['agent-1'],
    shellAgentIds: [],
    mainAgentView: 'terminal',
    notes: '',
    lastPrompt: '',
  } as unknown as Task);
  setStore({ taskOrder: ['task-1'], activeTaskId: 'task-1', activeAgentId: 'agent-1' });
  container = document.createElement('div');
  document.body.append(container);
  dispose = render(() => <TilingLayout />, container);
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  setStore({ taskOrder: [], activeTaskId: null, activeAgentId: null });
  setStore('tasks', 'task-1', undefined as unknown as Task);
  setStore('agents', 'agent-1', undefined as unknown as Agent);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([
  ['restarted', false],
  ['resumed', true],
])('keeps the agent running when its column crashes after it was %s', async (_how, resume) => {
  await vi.waitFor(() => expect(attaches()).toEqual([true]));
  restartAgent('agent-1', resume);
  await vi.waitFor(() => expect(attaches()).toEqual([true, false]));
  // The new process is up; the next macrotask is well after its launch resolved.
  await new Promise((resolve) => setTimeout(resolve, 0));

  vi.spyOn(console, 'error').mockImplementation(() => {});
  setCrash(true);
  const retry = await vi.waitFor(() => {
    const button = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Retry');
    assert(button);
    return button;
  });
  setCrash(false);
  retry.click();

  await vi.waitFor(() => expect(attaches()).toEqual([true, false, true]));
  expect(calls(IPC.KillAgent)).toEqual([]);
});
