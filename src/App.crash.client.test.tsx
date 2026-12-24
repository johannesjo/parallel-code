import assert from 'node:assert/strict';
import { createSignal, onCleanup } from 'solid-js';
import { render } from 'solid-js/web';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { IPC } from '../electron/ipc/channels';
import App from './App';
import { setStore, store } from './store/core';
import { openGitHubIssues } from './store/github';
import { openThinkingSpace, toggleSettingsDialog } from './store/store';
import { toggleVisualizations } from './store/visualizations';

const parts = vi.hoisted(() => ({
  /** Which part throws; backed by a signal below. */
  broken: (): string | null => null,
  /** How often the workspace unmounted. Every shell in it would have ended. */
  workspaceEnded: 0,
}));
const [broken, setBroken] = createSignal<string | null>(null);
parts.broken = broken;

/** Stands in for a part of the window. Its text throws while the part is the broken one. */
const part = vi.hoisted(() => (name: string) => ({
  [name]: () => {
    const text = () => {
      if (parts.broken() === name) throw new Error(`${name} broke`);
      return `[${name}]`;
    };
    return <div>{text()}</div>;
  },
}));

vi.mock('./lib/ipc', () => ({
  invoke: vi.fn((channel: string) =>
    Promise.resolve(/^list_|custom_themes/.test(channel) ? [] : undefined),
  ),
  fireAndForget: vi.fn(),
  Channel: class {
    dispose() {}
  },
}));
vi.mock('./components/TilingLayout', () => ({
  TilingLayout: () => {
    onCleanup(() => parts.workspaceEnded++);
    return <div>[terminals]</div>;
  },
}));
vi.mock('./components/WindowTitleBar', () => part('WindowTitleBar'));
vi.mock('./components/cards/CardChangeRequest', () => part('CardChangeRequest'));
vi.mock('./components/Sidebar', () => part('Sidebar'));
vi.mock('./components/TaskBoard', () => part('TaskBoard'));
vi.mock('./components/KanbanPage', () => part('KanbanPage'));
vi.mock('./components/GitHubIssuesPage', () => part('GitHubIssuesPage'));
vi.mock('./components/LibraryPage', () => part('LibraryPage'));
vi.mock('./components/UsageStatusBar', () => part('UsageStatusBar'));
vi.mock('./components/HelpDialog', () => part('HelpDialog'));
vi.mock('./components/SettingsDialog', () => part('SettingsDialog'));
vi.mock('./components/TaskSwitcher', () => part('TaskSwitcher'));
vi.mock('./components/TaskCycleList', () => part('TaskCycleList'));
vi.mock('./components/HtmlPageViewer', () => part('HtmlPageViewer'));
vi.mock('./components/IdeaDialog', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...part('IdeaDialog'),
}));
vi.mock('./components/PromptPeek', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...part('PromptPeek'),
}));
vi.mock('./components/SnoozeUntilTaskDialog', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...part('SnoozeUntilTaskDialog'),
}));
vi.mock('./components/thinking/ThinkingSpace', () => part('ThinkingSpace'));
vi.mock('./viz/VisualizationsOverlay', () => part('VisualizationsOverlay'));

// Dialogs are portalled to the body.
const text = () => document.body.textContent ?? '';

function click(label: string): void {
  const button = [...document.body.querySelectorAll('button')].find(
    (el) => el.textContent?.trim() === label,
  );
  assert(button, `Missing button: ${label}`);
  button.click();
}

let dispose: (() => void) | undefined;

// One app for all tests: its startup outlasts a test, and its pollers run for as long as it does.
beforeAll(async () => {
  const on = vi.fn((_channel: string) => () => undefined);
  vi.stubGlobal('electron', {
    ipcRenderer: { invoke: vi.fn(() => Promise.resolve()), on },
    setZoomFactor: () => undefined,
  });
  setStore({
    projects: [{ id: 'p', name: 'Repo', path: '/repo', color: '#abc' }],
    keybindingMigrationDismissed: true,
  });
  const container = document.createElement('div');
  document.body.append(container);
  dispose = render(() => <App />, container);
  // The last thing startup listens for.
  await vi.waitFor(() =>
    expect(on).toHaveBeenCalledWith(IPC.WindowCloseRequested, expect.anything()),
  );
});

beforeEach(() => {
  parts.workspaceEnded = 0;
});

afterEach(() => {
  setBroken(null);
  // A part that has lost its boundary takes the window down; the next test starts without that.
  if (text().includes('Something went wrong')) click('Reload');
  openGitHubIssues(null);
  openThinkingSpace(null);
  toggleVisualizations(false);
  toggleSettingsDialog(false);
  setStore({ boardView: false, kanbanProjectId: null });
});

afterAll(() => dispose?.());

it.each<[string, () => void]>([
  ['WindowTitleBar', () => undefined],
  ['CardChangeRequest', () => undefined],
  ['Sidebar', () => undefined],
  ['TaskBoard', () => setStore('boardView', true)],
  ['KanbanPage', () => setStore({ boardView: true, kanbanProjectId: 'p' })],
  ['GitHubIssuesPage', () => undefined],
  ['LibraryPage', () => undefined],
  ['UsageStatusBar', () => undefined],
  ['HelpDialog', () => undefined],
  ['SettingsDialog', () => undefined],
  ['TaskSwitcher', () => undefined],
  ['TaskCycleList', () => undefined],
  ['HtmlPageViewer', () => undefined],
  ['IdeaDialog', () => undefined],
  ['PromptPeek', () => undefined],
  ['SnoozeUntilTaskDialog', () => undefined],
  ['ThinkingSpace', () => openThinkingSpace('new')],
  ['VisualizationsOverlay', () => toggleVisualizations(true)],
])('keeps the terminals when the %s crashes, and brings it back on Retry', async (name, open) => {
  open();
  await vi.waitFor(() => expect(text()).toContain(`[${name}]`));

  setBroken(name);
  expect(text()).toContain(`${name} broke`);
  expect(text()).toContain('[terminals]');
  expect(parts.workspaceEnded).toBe(0);

  setBroken(null);
  click('Retry');
  expect(text()).toContain(`[${name}]`);
  expect(text()).not.toContain('broke');
  expect(parts.workspaceEnded).toBe(0);
});

it('leaves a crashed page through Close, and starts it afresh when it is opened again', () => {
  openGitHubIssues('p');
  setBroken('GitHubIssuesPage');
  expect(text()).toContain('GitHub page crashed');
  setBroken(null);
  click('Close');
  expect(store.githubIssuesProjectId).toBeNull();
  expect(text()).not.toContain('crashed');
  expect(text()).toContain('[GitHubIssuesPage]');
});

it('drops the error of a crashed page once another page takes its place', () => {
  openGitHubIssues('p');
  setBroken('GitHubIssuesPage');
  expect(text()).toContain('GitHub page crashed');
  setBroken(null);
  openGitHubIssues(null);
  expect(text()).not.toContain('crashed');
});

it('puts away a dialog that crashes even while closed until it is opened again', () => {
  setBroken('SettingsDialog');
  expect(text()).toContain('Settings crashed');
  click('Close');
  expect(text()).not.toContain('Settings crashed');
  expect(text()).toContain('[terminals]');

  toggleSettingsDialog(true);
  expect(text()).toContain('Settings crashed');
  setBroken(null);
  click('Retry');
  expect(text()).toContain('[SettingsDialog]');
});
