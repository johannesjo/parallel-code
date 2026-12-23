import { produce } from 'solid-js/store';
import { render } from 'solid-js/web';
import { afterEach, expect, it, vi } from 'vitest';
import { setStore, store } from '../store/core';
import { isAgentAskingQuestion } from '../store/taskStatus';
import type { Agent, Task } from '../store/types';
import { createTaskContextMenu } from './task-context-menu';
import { claudeAiActions } from './claude-ai-actions';
import { TerminalSelectionMenu } from './TerminalSelectionMenu';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(async () => ({})), fireAndForget: vi.fn() }));
vi.mock('../store/taskStatus', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../store/taskStatus')>()),
  isAgentAskingQuestion: vi.fn(() => false),
}));

let dispose: (() => void) | undefined;

function setup(agent: Partial<Agent> & { command?: string }, task: Partial<Task> = {}) {
  setStore(
    produce((s) => {
      s.agents['a1'] = {
        id: 'a1',
        taskId: 't1',
        def: { id: 'x', command: agent.command ?? 'claude' },
        status: agent.status ?? 'running',
        generation: 1,
        remoteControlGeneration: agent.remoteControlGeneration,
      } as unknown as Agent;
      s.tasks['t1'] = {
        id: 't1',
        name: 'Fix login',
        branchName: 'fix',
        agentIds: ['a1'],
        shellAgentIds: [],
        gitIsolation: 'direct',
        ...task,
      } as unknown as Task;
    }),
  );
}

function openMenu(surface: 'task' | 'terminal' = 'task', openOnOtherSide?: () => void): void {
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => {
    if (surface === 'terminal') {
      return (
        <TerminalSelectionMenu
          x={10}
          y={10}
          text=""
          recipients={[]}
          onSend={vi.fn()}
          onClose={vi.fn()}
          paneActions={claudeAiActions(
            store.tasks['t1'],
            { open: vi.fn(), confirmCloudHandoff: vi.fn() },
            'terminal',
          )}
        />
      );
    }
    const menu = createTaskContextMenu({
      task: () => store.tasks['t1'],
      open: vi.fn(),
      openOnOtherSide,
    });
    return (
      <div class="row" onContextMenu={(e) => menu.onContextMenu(e)}>
        <menu.Menu />
      </div>
    );
  }, host);
  host
    .querySelector('.row')
    ?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 10, clientY: 10 }));
}

const item = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
    (el) => el.textContent?.trim() === label,
  );

/** The open menu from top to bottom, a divider as "—". */
const rows = () =>
  [...document.querySelectorAll('[role="menu"] > *')].map((el) =>
    el.tagName === 'HR' ? '—' : el.textContent?.trim(),
  );

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  vi.mocked(isAgentAskingQuestion).mockReturnValue(false);
});

it('offers only the cloud handoff in the task menu for a running Claude agent', () => {
  setup({});
  openMenu();
  expect(item('Enable Claude Remote Control…')).toBeUndefined();
  expect(item('Continue in cloud…')).toBeDefined();
  expect(item('Continue in cloud…')?.querySelector('svg')).not.toBeNull();
});

it('offers neither for another agent', () => {
  setup({ command: 'codex' });
  openMenu();
  expect(item('Enable Claude Remote Control…')).toBeUndefined();
  expect(item('Continue in cloud…')).toBeUndefined();
});

it('keeps the cloud handoff but not Remote Control once the agent exited', () => {
  setup({ status: 'exited' });
  openMenu();
  expect(item('Enable Claude Remote Control…')).toBeUndefined();
  expect(item('Continue in cloud…')).toBeDefined();
});

it('hides both for a Docker task, whose terminals have no claude.ai sign-in', () => {
  setup({}, { dockerMode: true });
  openMenu();
  expect(item('Enable Claude Remote Control…')).toBeUndefined();
  expect(item('Continue in cloud…')).toBeUndefined();
});

it('offers Remote Control and the cloud handoff in the Claude terminal menu', () => {
  setup({});
  openMenu('terminal');
  expect(item('Enable Claude Remote Control…')?.disabled).toBe(false);
  expect(item('Continue in cloud…')).toBeDefined();
});

it('keeps Remote Control status out of the task menu', () => {
  setup({ remoteControlGeneration: 1 });
  openMenu();
  expect(item('Remote Control status…')).toBeUndefined();
  expect(item('Continue in cloud…')).toBeDefined();
});

it('disables Remote Control while a draft or a question is in the agent terminal', () => {
  setup({}, { terminalInputPending: true });
  openMenu('terminal');
  expect(item('Enable Claude Remote Control…')?.disabled).toBe(true);
  dispose?.();
  document.body.replaceChildren();

  setup({});
  vi.mocked(isAgentAskingQuestion).mockReturnValue(true);
  openMenu('terminal');
  expect(item('Enable Claude Remote Control…')?.disabled).toBe(true);
});

it('offers the status panel once Remote Control was sent in this session', () => {
  setup({ remoteControlGeneration: 1 });
  openMenu('terminal');
  expect(item('Remote Control status…')).toBeDefined();
});

it('separates its groups, with Close apart at the end', () => {
  setStore('projects', [{ id: 'p1', name: 'api', path: '/api', color: '#888' }]);
  setup({}, { projectId: 'p1', gitIsolation: 'worktree' });
  openMenu();
  expect(rows()).toEqual([
    'Open',
    '—',
    'Continue in cloud…',
    'Hand to Project chat',
    '—',
    'Snooze · keep running',
    'Snooze · stop agents',
    'Minimize (stop agents)',
    '—',
    'Finish and close',
    'Create draft pull request',
    'Write pull request…',
    '—',
    'Close',
  ]);
});

it('leaves no divider behind for a group with nothing to offer', () => {
  setStore('projects', []);
  setup({ command: 'codex' }, { collapsed: true });
  openMenu();
  expect(rows()).toEqual(['Open', '—', 'Restore (start agents)', '—', 'Close']);
});

it('gives every entry an icon, so the labels line up', () => {
  setStore('projects', [{ id: 'p1', name: 'api', path: '/api', color: '#888' }]);
  setup({}, { projectId: 'p1', gitIsolation: 'worktree' });
  openMenu('task', vi.fn());
  expect(rows()).toContain('Open on the left');
  const bare = [...document.querySelectorAll('[role="menuitem"]')].filter(
    (el) => !el.querySelector('.chat-menu-icon svg'),
  );
  expect(bare.map((el) => el.textContent)).toEqual([]);
});
