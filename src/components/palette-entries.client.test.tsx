import { createRoot } from 'solid-js';
import { reconcile } from 'solid-js/store';
import { render } from 'solid-js/web';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { DEFAULT_BINDINGS } from '../lib/keybindings/defaults';
import { LOOK_PRESETS } from '../lib/look';
import { osIsDark } from '../lib/os-appearance';
import { switcherActions } from '../lib/switcher-actions';
import { filterSwitcherItems } from '../lib/task-switcher';
import { setStore, store } from '../store/core';
import type { Agent, Project, Task } from '../store/types';
import { favoriteChatEntries, PaletteDialogs, paletteEntries } from './palette-entries';
import { projectMenuItems } from './project-menu';
import { taskMenuItems } from './task-context-menu';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(async () => ({})), fireAndForget: vi.fn() }));

const web: Project = { id: 'web', name: 'Website', path: '/web', color: '#888' };
const api: Project = { ...web, id: 'api', name: 'Backend', path: '/api' };

function task(id: string, name: string, extra: Partial<Task> = {}): Task {
  return {
    id,
    name,
    projectId: 'web',
    branchName: `task/${id}`,
    worktreePath: `/web/${id}`,
    agentIds: ['a1'],
    shellAgentIds: [],
    notes: '',
    lastPrompt: '',
    gitIsolation: 'worktree',
    ...extra,
  };
}

/** The palette's further entries, with the task `id` on screen, or none. */
const entries = (id?: string) =>
  createRoot((dispose) => {
    const list = paletteEntries(id ? store.tasks[id] : undefined);
    dispose();
    return list;
  });
const names = (kind: string, id?: string) =>
  entries(id)
    .filter((entry) => entry.id.startsWith(`${kind}:`))
    .map((entry) => entry.name);
const run = (name: string, id?: string) => {
  const entry = entries(id).find((e) => e.name === name);
  if (!entry?.run) throw new Error(`No entry named ${name}`);
  entry.run();
};

let dispose: (() => void) | undefined;

beforeEach(() => {
  setStore('tasks', reconcile({ login: task('login', 'Fix login') }));
  setStore('agents', {
    a1: {
      id: 'a1',
      taskId: 'login',
      def: { id: 'claude', command: 'claude' },
      status: 'running',
      generation: 1,
    } as unknown as Agent,
  });
  setStore({
    projects: [web, api],
    taskOrder: ['login'],
    activeTaskId: 'login',
    taskProjectFilter: null,
    libraryProjectId: null,
    githubIssuesProjectId: null,
    kanbanProjectId: null,
    boardView: false,
    boardPeek: false,
    pendingAction: null,
    showSettingsDialog: false,
    settingsTabRequest: null,
    editorCommand: '',
    appearanceMode: 'dark',
    darkThemePreset: 'parallel-code',
    darkThemeCustomId: null,
    lightThemePreset: 'obsidian-light',
    lightThemeCustomId: null,
    themePreset: 'parallel-code',
    activeCustomThemeId: null,
  });
  setStore('customThemes', reconcile({}));
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
});

it('lists what the menu of the task on screen offers, naming the task', () => {
  expect(names('task', 'login')).toEqual([
    'Continue in cloud…',
    'Hand to Project chat',
    'Snooze · keep running: Until new activity',
    'Snooze · keep running: 15 minutes',
    'Snooze · keep running: 30 minutes',
    'Snooze · keep running: 1 hour',
    'Snooze · keep running: 2 hours',
    'Snooze · keep running: 4 hours',
    'Snooze · keep running: 8 hours',
    'Snooze · keep running: Tomorrow morning',
    'Snooze · stop agents: 1 hour',
    'Snooze · stop agents: 4 hours',
    'Snooze · stop agents: 8 hours',
    'Snooze · stop agents: Tomorrow morning',
    'Snooze · stop agents: 1 day',
    'Snooze · stop agents: 3 days',
    'Snooze · stop agents: 1 week',
    'Minimize (stop agents)',
    'Finish and close',
    'Write pull request…',
  ]);
  const details = entries('login').filter((entry) => entry.id.startsWith('task:'));
  expect(new Set(details.map((entry) => entry.detail))).toEqual(new Set(['Fix login']));
  expect(names('task')).toEqual([]);
});

it('leaves out what the menu greys out or does not offer', () => {
  setStore('tasks', 'login', { delegationParent: true, landingState: 'reviewed' });
  const offered = names('task', 'login');
  expect(offered).toContain('Snooze · keep running: 1 hour');
  for (const label of ['stop agents', 'Until a task is done', 'Finish', 'pull request'])
    expect(offered.filter((name) => name.includes(label))).toEqual([]);

  setStore('tasks', 'other', task('other', 'Other task'));
  setStore('taskOrder', ['login', 'other']);
  expect(names('task', 'login')).toContain('Snooze · keep running: Until a task is done…');

  setStore('tasks', 'login', { closingStatus: 'closing' });
  expect(names('task', 'login')).toEqual([]);
});

it('leaves to the shortcut actions what they do already', () => {
  const none = vi.fn();
  const marked = createRoot((dispose) => {
    const items = [
      ...taskMenuItems(store.tasks.login, {
        open: none,
        confirmClose: none,
        confirmCloudHandoff: none,
      }),
      ...projectMenuItems(web, false, { editSettings: none, remove: none }),
    ].filter((item) => item.action);
    dispose();
    return items.map((item) => [item.label, item.action]);
  });
  expect(marked).toEqual([
    ['Create draft pull request', 'createPullRequest'],
    ['Close', 'closeTask'],
    ['Project chat', 'toggleProjectChat'],
    ['GitHub issues', 'toggleGitHubIssues'],
  ]);
  const shortcuts = DEFAULT_BINDINGS.map((binding) => binding.action);
  const listed = entries('login').map((entry) => entry.id);
  for (const [label, action] of marked) {
    expect(shortcuts).toContain(action);
    expect(listed.filter((id) => id.endsWith(`:${label}`))).toEqual([]);
  }
});

it('leaves the usual actions first for the words they are searched by', () => {
  const list = [
    ...switcherActions(DEFAULT_BINDINGS, {
      activeName: 'Fix login',
      taskActive: true,
      canFinish: true,
      canCreatePr: true,
      documentOpen: false,
    }),
    ...entries('login'),
  ];
  const first = {
    new: 'newTask',
    start: 'newTask',
    pr: 'createPullRequest',
    done: 'finishTask',
    agent: 'secondOpinion',
    zen: 'toggleFocusMode',
    side: 'toggleSidebar',
    close: 'closeTask',
    plan: 'project:Plan',
    light: 'theme:obsidian-light',
    settings: 'settings:general',
    agents: 'settings:agents',
  };
  for (const [query, id] of Object.entries(first))
    expect([query, filterSwitcherItems(list, query, { searchDetail: false })[0]?.id]).toEqual([
      query,
      id,
    ]);
});

it('opens the task beside the board before Finish, as its card does', () => {
  setStore('boardView', true);
  run('Finish and close', 'login');
  expect(store.boardPeek).toBe(true);
  expect(store.pendingAction).toEqual({ type: 'finish', taskId: 'login', closeAfter: true });
});

it('lists what the menu of the current project offers, naming the project', () => {
  expect(names('project')).toEqual([
    'Project page',
    'Project: New task',
    'Project: Show only Website',
    'Project: Plan',
    'Project: History',
    'Project: Memory',
    'Project: Schedules',
    'Project: Show in file manager',
    'Project: Add to favorites',
    'Project: Settings…',
    'Remove project…',
  ]);
  run('Project: Plan');
  expect(store.kanbanProjectId).toBe('web');
});

it("takes the project on screen, then the selected one, then the active task's", () => {
  const current = () => entries().find((entry) => entry.id === 'project:Plan')?.detail;
  expect(current()).toBe('Website');
  setStore('taskProjectFilter', 'api');
  expect(current()).toBe('Backend');
  setStore('githubIssuesProjectId', 'web');
  expect(current()).toBe('Website');
  setStore({ githubIssuesProjectId: null, taskProjectFilter: null, activeTaskId: null });
  expect(current()).toBeUndefined();
});

it('opens Settings on the chosen tab', () => {
  run('Settings: Appearance');
  expect(store.showSettingsDialog).toBe(true);
  expect(store.settingsTabRequest).toBe('appearance');
});

it('lists every theme, own ones too, marks the current one and shows another at once', () => {
  setStore('customThemes', {
    paper: {
      id: 'paper',
      name: 'Paper',
      description: '',
      terminalBackground: '#fff',
      vars: { '--bg-elevated': '#ffffff' },
    },
  });
  const current = () =>
    entries()
      .filter((entry) => entry.detail === 'Current')
      .map((entry) => entry.name);
  expect(names('theme')).toEqual([
    ...LOOK_PRESETS.map((preset) => `Theme: ${preset.label}`),
    'Theme: Paper',
  ]);
  expect(current()).toEqual(['Theme: Parallel Code']);

  run('Theme: Noir');
  expect(current()).toEqual(['Theme: Noir']);
  // Of the other tone: Settings would only choose it for light mode.
  run('Theme: Islands Light');
  expect(current()).toEqual(['Theme: Islands Light']);
  run('Theme: Paper');
  expect(current()).toEqual(['Theme: Paper']);
  expect(store.lightThemePreset).toBe('islands-light');
  run('Theme: Noir');
  expect(current()).toEqual(['Theme: Noir']);
});

it('keeps following the system while it shows the tone of the chosen theme', () => {
  const [system, other] = osIsDark()
    ? ['Theme: Noir', 'Theme: Islands Light']
    : ['Theme: Islands Light', 'Theme: Noir'];
  setStore('appearanceMode', 'system');
  run(system);
  expect(store.appearanceMode).toBe('system');
  run(other);
  expect(store.appearanceMode).not.toBe('system');
});

it.each([
  ['Continue in cloud…', 'Continue in cloud'],
  ['Project: Settings…', 'Project settings'],
  ['Remove project…', 'Remove project?'],
  ['Connect phone', 'Connect phone'],
])('opens the dialog of "%s" without the sidebar or the task row', async (name, title) => {
  dispose = render(() => <PaletteDialogs />, document.body);
  const dialogText = () => document.querySelector('[role="dialog"]')?.textContent;
  expect(dialogText()).toBeUndefined();
  run(name, 'login');
  await vi.waitFor(() => expect(dialogText()).toContain(title));
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  expect(dialogText()).toBeUndefined();
});

it("offers every project's chat, and the favorites' by the project's name alone", () => {
  setStore('projects', [web, { ...api, favorite: true }]);
  expect(names('chat')).toEqual(['Chat: Website', 'Chat: Backend']);
  expect(favoriteChatEntries().map((entry) => entry.name)).toEqual(['Backend']);
  expect(filterSwitcherItems(favoriteChatEntries(), 'chat')).toEqual([]);
  // They cover the page the chat opens on.
  setStore('showVisualizations', true);
  favoriteChatEntries()[0].run?.();
  expect(store.showVisualizations).toBe(false);
  expect(store.kanbanProjectId).toBe('api');
  run('Chat: Website');
  expect(store.kanbanProjectId).toBe('web');
});

it('leaves out the chat of a project whose folder is missing', () => {
  setStore('projects', [web, { ...api, favorite: true }]);
  setStore('missingProjectIds', { api: true });
  onTestFinished(() => setStore('missingProjectIds', reconcile({})));
  expect(favoriteChatEntries()).toEqual([]);
});
