import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSignal } from 'solid-js';
import { reconcile } from 'solid-js/store';
import { render } from 'solid-js/web';
import { TaskTitleBar } from './TaskTitleBar';
import { TaskActions } from './TaskActions';
import { createPrInOneClick } from './one-click-pr';
import { store, setStore } from '../store/core';
import {
  bringTaskToFront,
  getTaskSnoozedUntil,
  isTaskBackgrounded,
} from '../store/background-tasks';
import { legacyRatingValues } from '../lib/confidence-card';
import { invoke } from '../lib/ipc';
import { setTaskExtraPrs } from '../store/pr-checks-state';
import type { Task } from '../store/types';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(), fireAndForget: vi.fn() }));

const task: Task = {
  id: 'one',
  name: 'one',
  projectId: 'project',
  branchName: 'one',
  worktreePath: '/tmp/one',
  agentIds: [],
  shellAgentIds: [],
  notes: '',
  lastPrompt: '',
  gitIsolation: 'worktree',
  baseBranch: 'main',
};

let container: HTMLDivElement;
let dispose: () => void;
const [pushing, setPushing] = createSignal(false);
const [pushSuccess, setPushSuccess] = createSignal(false);
const [oneRow, setOneRow] = createSignal(false);
const [tour, setTour] = createSignal<{ generatedAt: number; fingerprint: string; stops: number }>();
const onFinish = vi.fn();
const onCreatePr = vi.fn();

beforeEach(() => {
  vi.mocked(invoke).mockResolvedValue(undefined);
  bringTaskToFront('one');
  setStore('collapsedTaskOrder', []);
  setStore('tasks', reconcile({ one: { ...task } }));
  setStore('taskOrder', ['one']);
  setStore('focusMode', false);
  setPushing(false);
  setPushSuccess(false);
  setOneRow(false);
  setTour(undefined);
  onFinish.mockClear();
  onCreatePr.mockClear();
  setStore('taskGitStatus', reconcile({}));
  container = document.createElement('div');
  document.body.append(container);
  dispose = render(
    () => (
      <TaskTitleBar
        task={store.tasks.one}
        isActive
        onClose={() => undefined}
        taskActions={
          <TaskActions
            task={store.tasks.one}
            onFinish={onFinish}
            onCreatePr={onCreatePr}
            pushing={pushing()}
            pushSuccess={pushSuccess()}
            tour={tour()}
          />
        }
        actionsPinned={pushing() || pushSuccess()}
        oneRow={oneRow()}
        onTitleEditRef={() => undefined}
      />
    ),
    container,
  );
});

afterEach(() => {
  dispose();
  container.remove();
});

const button = (name: string) =>
  [...container.querySelectorAll('button')].find(
    (b) => b.getAttribute('aria-label') === name || b.textContent?.trim() === name,
  );

it('keeps a place for the branch bar between the title and the actions', () => {
  const bar = container.querySelector<HTMLElement>('.task-title-bar');
  const slot = container.querySelector('.task-title-branch-slot');
  expect(bar?.dataset.oneRow).toBeUndefined();
  expect(slot?.previousElementSibling?.classList.contains('editable-text')).toBe(true);
  expect(slot?.nextElementSibling?.classList.contains('task-title-actions')).toBe(true);

  setOneRow(true);
  expect(bar?.dataset.oneRow).toBe('true');
  // The same slot stays: the header moves the branch bar into it by hand.
  expect(container.querySelector('.task-title-branch-slot')).toBe(slot);
});

it('offers focus mode, not its exit, while a project page covers it', () => {
  const focus = () =>
    container.querySelector('[title="Exit focus mode"], [title="Focus on this task"]');
  setStore({
    focusMode: true,
    projects: [{ id: 'project', name: 'project', path: '/tmp/project', color: 'red' }],
  });
  expect(focus()?.getAttribute('title')).toBe('Exit focus mode');
  setStore('libraryProjectId', 'project');
  const title = focus()?.getAttribute('title');
  setStore({ libraryProjectId: null, projects: [] });
  expect(title).toBe('Focus on this task');
});

it('names the full title first on hover, then the prompt it started from', () => {
  setStore('tasks', 'one', {
    name: 'Review older small fix PRs (#12173, #11543)',
    savedInitialPrompt: 'Review each open small fix PR against its issue',
  });
  const title = container.querySelector<HTMLElement>('.task-title-bar > .editable-text');
  expect(title?.title).toBe(
    'Review older small fix PRs (#12173, #11543)\n\nReview each open small fix PR against its issue',
  );
});

it('names the title once on hover when the prompt only repeats it', () => {
  setStore('tasks', 'one', {
    name: 'Fix the flaky login test',
    savedInitialPrompt: '  Fix the flaky login test\n',
  });
  const title = container.querySelector<HTMLElement>('.task-title-bar > .editable-text');
  expect(title?.title).toBe('Fix the flaky login test');
});

it('drags the column from the title, but not from the branch bar in its row', () => {
  container.dataset.taskId = 'one';
  setOneRow(true);
  const startsDrag = (from: Element | null) => {
    from?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 10 }));
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: 60 }));
    const dragging = document.body.classList.contains('dragging-task');
    window.dispatchEvent(new MouseEvent('mouseup'));
    return dragging;
  };
  const branchBarPart = document.createElement('span');
  container.querySelector('.task-title-branch-slot')?.append(branchBarPart);

  expect(startsDrag(branchBarPart)).toBe(false);
  expect(startsDrag(container.querySelector('.task-title-bar > .editable-text'))).toBe(true);
});

it('offers Finish as a labelled action that reflects push progress', () => {
  const finish = button('Finish');
  expect(finish?.title).toBe('Finish: merge into main (locally or via PR) or push');
  finish?.click();
  expect(onFinish).toHaveBeenCalledOnce();

  setPushing(true);
  expect(finish?.textContent).toBe('Pushing…');
  setPushing(false);
  setPushSuccess(true);
  expect(finish?.textContent).toBe('Pushed');
  expect(finish?.dataset.state).toBe('pushed');
});

const gitStatus = (hasCommits: boolean) =>
  setStore('taskGitStatus', 'one', {
    has_committed_changes: hasCommits,
    has_uncommitted_changes: false,
    refreshedAt: 1,
  });

it('offers Create PR once the branch has commits and no pull request', () => {
  expect(button('Create PR')).toBeUndefined();
  gitStatus(false);
  expect(button('Create PR')).toBeUndefined();
  gitStatus(true);
  const create = button('Create PR');
  expect(create?.title).toMatch(
    /^Push, draft a description and open a draft pull request into main \(.+H\)$/,
  );
  // Next to Finish, before it.
  expect(create?.nextElementSibling?.textContent).toContain('Finish');
  create?.click();
  expect(onCreatePr).toHaveBeenCalledOnce();
  expect(onFinish).not.toHaveBeenCalled();
});

it('shows a one-click create working and ignores clicks until it ends', async () => {
  gitStatus(true);
  let answer: (result: unknown) => void = () => {};
  vi.mocked(invoke).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  const running = createPrInOneClick('one');
  const create = button('Create PR');
  expect(create?.getAttribute('aria-busy')).toBe('true');
  expect(create?.querySelector('.inline-spinner')).not.toBeNull();
  create?.click();
  expect(onCreatePr).not.toHaveBeenCalled();
  // gh is missing, so the create ends with a notice and the button is ready again.
  answer({ url: null, unavailable: 'missing' });
  await running;
  expect(create?.getAttribute('aria-busy')).toBe('false');
  create?.click();
  expect(onCreatePr).toHaveBeenCalledOnce();
});

it('keeps Create PR in place while a push runs, so the header does not jump', () => {
  gitStatus(true);
  const create = button('Create PR');
  setPushing(true);
  expect(button('Create PR')).toBe(create);
  setPushing(false);
  setPushSuccess(true);
  expect(button('Create PR')).toBe(create);
});

it('keeps Finish its width while it pushes, so the buttons beside it stay put', () => {
  const finish = container.querySelector<HTMLButtonElement>('.task-finish-btn');
  setTour({ generatedAt: 100, fingerprint: 'a', stops: 4 });
  const reports = finish?.querySelector<HTMLElement>('.task-finish-reports');
  const label = finish?.querySelector<HTMLElement>('.stable-label');
  // Finish, Pushing… and Pushed all fit the room kept for the widest of them.
  expect(label?.dataset.reserve).toBe('Pushing…');
  setPushing(true);
  expect(finish?.querySelector('.stable-label')).toBe(label);
  expect(finish?.querySelector('.task-finish-reports')).toBe(reports);
  expect(reports?.style.visibility).toBe('hidden');
  setPushing(false);
  expect(reports?.style.visibility).toBe('visible');
});

it('leaves Create PR out once the task has a pull request anywhere', () => {
  gitStatus(true);
  setStore('tasks', 'one', 'prUrl', 'https://github.com/o/r/pull/7');
  expect(button('Create PR')).toBeUndefined();
  setStore('tasks', 'one', 'prUrl', undefined);
  // A task started from a PR already has one.
  setStore('tasks', 'one', 'githubUrl', 'https://github.com/o/r/pull/8');
  expect(button('Create PR')).toBeUndefined();
  setStore('tasks', 'one', 'githubUrl', undefined);
  expect(button('Create PR')).toBeDefined();
  // So does one whose PR lives in a nested repository.
  setTaskExtraPrs('one', [{ url: 'https://github.com/o/nested/pull/3', repo: 'nested' }]);
  expect(button('Create PR')).toBeUndefined();
  setTaskExtraPrs('one', []);
});

it('leaves Create PR out where Finish is not offered', () => {
  gitStatus(true);
  setStore('tasks', 'one', 'landingState', 'reviewed');
  expect(button('Create PR')).toBeUndefined();
  setStore('tasks', 'one', 'landingState', undefined);
  setStore('tasks', 'one', 'gitIsolation', 'direct');
  expect(button('Create PR')).toBeUndefined();
});

it('marks Finish with its reports, fading those of older code', () => {
  const finish = container.querySelector<HTMLButtonElement>('.task-finish-btn');
  expect(finish?.querySelector('.task-finish-reports')).toBeNull();
  setStore('tasks', 'one', 'cards', {
    confidence: legacyRatingValues({
      scores: [{ label: 'Correct', score: 82, why: '' }],
      findings: [],
      publishedAt: 100,
      fingerprint: 'a',
    }),
  });
  expect(finish?.querySelectorAll('.task-finish-reports svg')).toHaveLength(1);
  expect(finish?.title).toContain('Current for the latest commit:\n· Review (lowest score 82%)');
  expect(finish?.querySelector('.task-finish-report-outdated')).toBeNull();
  // A later read of different code makes the review outdated: still shown, but named so.
  setStore('tasks', 'one', 'codeFingerprint', { fingerprint: 'b', at: 200 });
  expect(finish?.querySelectorAll('.task-finish-reports svg')).toHaveLength(1);
  expect(finish?.querySelector('.task-finish-report-outdated')).not.toBeNull();
  expect(finish?.title).toBe(
    'Finish: merge into main (locally or via PR) or push\n' +
      'Out of date, the code changed since:\n· Review (lowest score 82%)',
  );
  expect(finish?.getAttribute('aria-label')).toBe('Finish, out of date: Review (lowest score 82%)');
});

it('marks Finish with a ready tour, outdated once the diff changes', () => {
  const finish = container.querySelector<HTMLButtonElement>('.task-finish-btn');
  setTour({ generatedAt: 100, fingerprint: 'a', stops: 4 });
  expect(finish?.querySelectorAll('.task-finish-reports svg')).toHaveLength(1);
  expect(finish?.getAttribute('aria-label')).toBe('Finish, current: Tour (4 stops)');
  setStore('tasks', 'one', 'codeFingerprint', { fingerprint: 'b', at: 200 });
  expect(finish?.querySelector('.task-finish-report-outdated')).not.toBeNull();
  expect(finish?.getAttribute('aria-label')).toBe('Finish, out of date: Tour (4 stops)');
});

it('shows a small spinner on Finish while a report is being generated', () => {
  const finish = container.querySelector<HTMLButtonElement>('.task-finish-btn');
  expect(finish?.querySelector('.task-finish-generating')).toBeNull();
  setStore('tasks', 'one', 'reviewStatus', { state: 'running', startedAt: 1 });
  expect(finish?.querySelector('.task-finish-generating')).not.toBeNull();
  expect(finish?.title).toContain('Generating: Review');
  expect(finish?.getAttribute('aria-label')).toBe('Finish, generating: Review');
  // Pushing has its own spinner; the report one would read as a second loading state.
  // It is hidden in place rather than removed, so Finish keeps its width.
  setPushing(true);
  expect(finish?.querySelector<HTMLElement>('.task-finish-reports')?.style.visibility).toBe(
    'hidden',
  );
  setPushing(false);
  setStore('tasks', 'one', 'reviewStatus', undefined);
  expect(finish?.querySelector('.task-finish-generating')).toBeNull();
});

it('shows the status as an icon whose label appears on hover', () => {
  const status = container.querySelector<HTMLElement>('.task-title-status');
  const glyph = status?.querySelector('.status-glyph');
  expect(status?.nextElementSibling?.classList.contains('editable-text')).toBe(true);
  expect(glyph?.getAttribute('aria-label')).toBeTruthy();
  // The custom label replaces the slow native tooltip rather than doubling it.
  expect(glyph?.hasAttribute('title')).toBe(false);
  expect(status?.textContent).toBe('');

  status?.dispatchEvent(new MouseEvent('mouseenter'));
  const hint = document.querySelector('[role="tooltip"].task-status-hint');
  expect(hint?.textContent).toContain(glyph?.getAttribute('aria-label') ?? '');
  status?.dispatchEvent(new MouseEvent('mouseleave'));
  expect(document.querySelector('.task-status-hint')).toBeNull();
});

it('exposes canvas and focus as named toggles', () => {
  const canvas = button('Open canvas');
  expect(canvas?.getAttribute('aria-pressed')).toBe('false');
  canvas?.click();
  expect(canvas?.getAttribute('aria-pressed')).toBe('true');
  expect(canvas?.getAttribute('aria-label')).toBe('Close canvas');

  expect(button('Focus on this task')?.getAttribute('aria-pressed')).toBe('false');
  setStore('focusMode', true);
  expect(button('Exit focus mode')?.getAttribute('aria-pressed')).toBe('true');
});

it('returns to the board when the focus button is pressed again', () => {
  setStore({ activeTaskId: 'one', boardView: true, boardPeek: true });
  button('Focus on this task')?.click();
  expect(store.focusMode).toBe(true);
  expect(store.boardView).toBe(false);

  button('Exit focus mode')?.click();
  expect(store.focusMode).toBe(false);
  expect(store.boardView).toBe(true);
  expect(store.boardPeek).toBe(true);
  setStore({ activeTaskId: null, boardView: false, boardPeek: false });
});

it('keeps plain actions free of toggle state', () => {
  for (const name of ['Later', 'Close task']) {
    const b = button(name);
    expect(b).toBeDefined();
    expect(b?.hasAttribute('aria-pressed')).toBe(false);
  }
});

const menuItem = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
    (item) => item.textContent?.trim() === label,
  );

it('groups snooze and minimize, and offers restore for a backgrounded task', () => {
  expect(button('Collapse task')).toBeUndefined();
  expect(button('Send task to back until new activity')).toBeUndefined();
  button('Later')?.click();
  expect(document.querySelector('[role="menu"]')?.getAttribute('aria-label')).toBe('Later');
  expect(menuItem('Minimize (stop agents)')).toBeDefined();
  menuItem('Snooze · keep running')?.click();
  menuItem('Until new activity')?.click();
  expect(isTaskBackgrounded('one')).toBe(true);
  expect(document.querySelector('[role="menu"]')).toBeNull();

  button('Later')?.click();
  menuItem('Snooze · keep running')?.click();
  expect(menuItem('15 minutes')).toBeDefined();
  expect(menuItem('Until new activity'), 'already waiting for activity').toBeUndefined();
  menuItem('Restore to front')?.click();
  expect(isTaskBackgrounded('one')).toBe(false);
});

it('minimizes through the existing collapse action', async () => {
  button('Later')?.click();
  menuItem('Minimize (stop agents)')?.click();
  await vi.waitFor(() => expect(store.tasks.one.collapsed).toBe(true));
  expect(store.collapsedTaskOrder).toEqual(['one']);
});

it.each([{ coordinatorMode: true }, { delegationParent: true }, { coordinatedBy: 'parent' }])(
  'does not offer minimize for managed tasks: %j',
  (fields) => {
    setStore('tasks', 'one', fields);
    button('Later')?.click();
    expect(menuItem('Minimize (stop agents)')).toBeUndefined();
    expect(menuItem('Snooze · keep running')).toBeDefined();
  },
);

it('dismisses Later with Escape or an outside click', () => {
  const trigger = button('Later');
  trigger?.focus();
  trigger?.click();
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(trigger?.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(trigger);

  trigger?.click();
  document.querySelector<HTMLElement>('.popup-menu-layer')?.click();
  expect(trigger?.getAttribute('aria-expanded')).toBe('false');
});

it('orders task decisions, view controls, and close', () => {
  const labels = [...container.querySelectorAll('.task-title-actions button')].map(
    (item) => item.getAttribute('aria-label') ?? item.textContent?.trim(),
  );
  expect(labels).toEqual(['Finish', 'Later', 'Open canvas', 'Focus on this task', 'Close task']);
});

it('offers running snooze presets directly in a submenu without a dialog', () => {
  button('Later')?.click();
  const mode = menuItem('Snooze · keep running');
  expect(mode?.getAttribute('aria-haspopup')).toBe('menu');
  mode?.click();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.querySelectorAll('[role="menu"]')).toHaveLength(2);
  expect(
    [...document.querySelectorAll('[role="menu"][aria-label="Snooze · keep running"] button')].map(
      (item) => item.textContent?.trim(),
    ),
  ).toEqual([
    'Until new activity',
    'Until a task is done…',
    '15 minutes',
    '30 minutes',
    '1 hour',
    '2 hours',
    '4 hours',
    '8 hours',
    'Tomorrow morning',
  ]);
  const now = Date.now();
  menuItem('15 minutes')?.click();
  expect(getTaskSnoozedUntil('one')).toBeGreaterThanOrEqual(now + 0.25 * 3_600_000);
  expect(store.tasks.one.collapsed).not.toBe(true);
  expect(isTaskBackgrounded('one')).toBe(true);
  expect(document.querySelector('[role="menu"]')).toBeNull();
});

it('disables waiting for a task when no other one is open', () => {
  button('Later')?.click();
  menuItem('Snooze · keep running')?.click();
  expect(menuItem('Until a task is done…')?.disabled).toBe(true);
  button('Later')?.click();

  setStore('tasks', 'two', { ...task, id: 'two', name: 'Ship sync', branchName: 'two' });
  setStore('taskOrder', ['one', 'two']);
  button('Later')?.click();
  menuItem('Snooze · keep running')?.click();
  expect(menuItem('Until a task is done…')?.disabled).toBe(false);
});

it('offers longer presets for stopping agents while snoozed', async () => {
  button('Later')?.click();
  menuItem('Snooze · stop agents')?.click();
  expect(
    [...document.querySelectorAll('[role="menu"][aria-label="Snooze · stop agents"] button')].map(
      (item) => item.textContent?.trim(),
    ),
  ).toEqual(['1 hour', '4 hours', '8 hours', 'Tomorrow morning', '1 day', '3 days', '1 week']);
  const now = Date.now();
  menuItem('3 days')?.click();
  await vi.waitFor(() => expect(store.tasks.one.collapsed).toBe(true));
  expect(store.tasks.one.snoozedUntil).toBeGreaterThanOrEqual(now + 72 * 3_600_000);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it('snoozes until 9:00 tomorrow', () => {
  // A pinned clock keeps the expected day fixed even if a run crosses midnight.
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(new Date(2026, 9, 21, 17, 30));
    button('Later')?.click();
    menuItem('Snooze · keep running')?.click();
    menuItem('Tomorrow morning')?.click();
    expect(getTaskSnoozedUntil('one')).toBeCloseTo(new Date(2026, 9, 22, 9, 0).getTime(), -1);
  } finally {
    vi.useRealTimers();
  }
});

it('disables the stop-agents submenu for coordinated tasks', () => {
  setStore('tasks', 'one', 'coordinatorMode', true);
  button('Later')?.click();
  const mode = menuItem('Snooze · stop agents');
  expect(mode?.disabled).toBe(true);
  expect(mode?.title).toBe('Coordinated tasks need to keep their agents running.');
  mode?.click();
  expect(document.querySelectorAll('[role="menu"]')).toHaveLength(1);
});

it('opens presets on hover and switches between the two modes', () => {
  button('Later')?.click();
  menuItem('Snooze · keep running')?.dispatchEvent(new MouseEvent('mouseenter'));
  expect(menuItem('4 hours')).toBeDefined();
  menuItem('Snooze · stop agents')?.dispatchEvent(new MouseEvent('mouseenter'));
  expect(document.querySelector('[role="menu"][aria-label="Snooze · keep running"]')).toBeNull();
  expect(document.querySelector('[role="menu"][aria-label="Snooze · stop agents"]')).not.toBeNull();
  menuItem('Minimize (stop agents)')?.dispatchEvent(new MouseEvent('mouseenter'));
  expect(document.querySelectorAll('[role="menu"]')).toHaveLength(1);
});

it('navigates the submenu with arrow keys and returns focus with Escape', async () => {
  const trigger = button('Later');
  trigger?.focus();
  trigger?.click();
  const mode = menuItem('Snooze · keep running');
  mode?.focus();
  const key = (value: string) =>
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }),
    );
  key('ArrowRight');
  await Promise.resolve();
  expect(document.activeElement).toBe(menuItem('Until new activity'));
  key('ArrowDown');
  expect(document.activeElement).toBe(menuItem('15 minutes'));
  key('ArrowLeft');
  expect(document.activeElement).toBe(mode);
  expect(document.querySelectorAll('[role="menu"]')).toHaveLength(1);
  key('ArrowRight');
  await Promise.resolve();
  key('Escape');
  expect(document.activeElement).toBe(mode);
  key('Escape');
  expect(document.activeElement).toBe(trigger);
  expect(document.querySelector('[role="menu"]')).toBeNull();
});

it('opens the submenu to the left and keeps it above the bottom edge when space is tight', () => {
  button('Later')?.click();
  const mode = menuItem('Snooze · keep running');
  if (!mode) throw new Error('Missing snooze mode');
  const anchor = new DOMRect(window.innerWidth - 230, window.innerHeight - 90, 210, 30);
  const rect = vi.spyOn(mode, 'getBoundingClientRect').mockReturnValue(anchor);
  try {
    mode.click();
    const submenu = document.querySelector<HTMLElement>(
      '[role="menu"][aria-label="Snooze · keep running"]',
    );
    expect(submenu).not.toBeNull();
    expect(parseFloat(submenu?.style.left ?? '')).toBeLessThan(anchor.left);
    expect(parseFloat(submenu?.style.top ?? '')).toBeLessThan(anchor.top);
    expect(
      parseFloat(submenu?.style.top ?? '') + parseFloat(submenu?.style.maxHeight ?? ''),
    ).toBeLessThanOrEqual(window.innerHeight - 12);
  } finally {
    rect.mockRestore();
  }
});

it('fits the whole submenu above the bottom edge', () => {
  button('Later')?.click();
  const mode = menuItem('Snooze · keep running');
  if (!mode) throw new Error('Missing snooze mode');
  const anchor = new DOMRect(100, window.innerHeight - 60, 210, 30);
  const rect = vi.spyOn(mode, 'getBoundingClientRect').mockReturnValue(anchor);
  try {
    mode.click();
    const submenu = document.querySelector<HTMLElement>(
      '[role="menu"][aria-label="Snooze · keep running"]',
    );
    // 9 entries of 27px and 10px padding, 12px from the edge.
    expect(submenu?.style.top).toBe(`${window.innerHeight - 12 - (9 * 27 + 10)}px`);
  } finally {
    rect.mockRestore();
  }
});

it.each([
  ['Snooze · keep running', '8 hours', 8],
  ['Snooze · stop agents', '1 week', 168],
] as const)('offers the longest preset for %s', async (mode, label, hours) => {
  button('Later')?.click();
  menuItem(mode)?.click();
  const now = Date.now();
  menuItem(label)?.click();
  await vi.waitFor(() =>
    expect(store.tasks.one.snoozedUntil).toBeGreaterThanOrEqual(now + hours * 3_600_000),
  );
  expect(store.tasks.one.collapsed === true).toBe(mode === 'Snooze · stop agents');
});
