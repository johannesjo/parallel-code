import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { produce } from 'solid-js/store';
import { setStore, store } from '../store/core';
import { openLibrary } from '../store/library-page';
import type { ProjectSchedule } from '../lib/schedules';
import type { AgentDef } from '../ipc/types';
import { LibraryPage } from './LibraryPage';
import { checkStatusLabel } from './SchedulesPanel';

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock('../lib/ipc', () => ({ invoke: mockInvoke, Channel: vi.fn() }));
const { mockCreateTask } = vi.hoisted(() => ({ mockCreateTask: vi.fn() }));
vi.mock('../store/tasks', () => ({ createTask: mockCreateTask, closeTask: vi.fn() }));
vi.mock('../store/persistence', () => ({ saveState: vi.fn() }));
vi.mock('../store/agents', () => ({ agentsLoaded: () => true }));
vi.mock('../store/task-git-defaults', () => ({
  newTaskGitDefaults: async () => ({ gitIsolation: 'worktree' }),
}));
// The page's Project chat would start an agent, which needs Electron.
vi.mock('./GitHubAgentPane', () => ({
  GitHubAgentPane: (props: { label?: string }) => <aside aria-label={props.label} />,
}));

const claude = {
  id: 'claude',
  name: 'Claude',
  command: 'claude',
  args: [],
  resume_args: [],
  skip_permissions_args: ['--dangerously-skip-permissions'],
  description: '',
} as AgentDef;

let host: HTMLDivElement;
let dispose: () => void;

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

function mount(schedules?: ProjectSchedule[]) {
  setStore(
    produce((s) => {
      s.projects = [{ id: 'proj', name: 'Acme', path: '/repo', color: '#fff', schedules }];
      s.availableAgents = [claude];
    }),
  );
  openLibrary('proj', 'schedules');
  dispose = render(() => <LibraryPage />, host);
}

const button = (label: string) =>
  [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label);
function type(label: string, value: string) {
  const field = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    `[aria-label="${label}"]`,
  );
  if (!field) throw new Error(`no ${label} field`);
  field.value = value;
  field.dispatchEvent(new Event('input', { bubbles: true }));
}
function tick(label: string) {
  const box = [...host.querySelectorAll('label')]
    .find((l) => l.textContent?.trim() === label)
    ?.querySelector('input');
  box?.click();
}
const confirmation = () => host.querySelector('.schedule-confirmation')?.textContent ?? '';

beforeEach(() => {
  mockInvoke.mockReset();
  mockInvoke.mockResolvedValue({ entries: [], staleness: {} });
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  dispose();
  host.remove();
  openLibrary(null);
});

it('shows what a schedule will do before turning it on, and again after its run changes', async () => {
  mount();
  await settle();
  button('New schedule')?.click();
  type('Name', 'Nightly check');
  type('Prompt', 'Check the build.');
  button('Save')?.click();
  await settle();
  expect(confirmation()).toContain('stops at its first permission prompt');
  expect(confirmation()).toContain('paid agent session');
  expect(store.projects[0]?.schedules).toBeUndefined();

  button('Confirm and save')?.click();
  await settle();
  const saved = store.projects[0]?.schedules?.[0];
  expect(saved).toMatchObject({ name: 'Nightly check', enabled: true, skipPermissions: false });
  expect(saved?.confirmed).toBeDefined();

  // A new name needs no confirmation; skipping permission prompts does.
  button('Edit')?.click();
  type('Name', 'Nightly build check');
  button('Save')?.click();
  await settle();
  expect(store.projects[0]?.schedules?.[0]?.name).toBe('Nightly build check');

  button('Edit')?.click();
  tick('Skip permission prompts');
  button('Save')?.click();
  await settle();
  expect(confirmation()).toContain('Permission prompts are skipped');
  expect(store.projects[0]?.schedules?.[0]?.skipPermissions).toBe(false);
});

it('keeps a missed run in the list with Run now, and names it on the tab', async () => {
  mount([
    {
      id: 'sched_00000001',
      name: 'Morning triage',
      preset: { kind: 'weekdays', time: '09:00' },
      prompt: 'Triage.',
      agentId: 'claude',
      skipPermissions: false,
      closeIfUnchanged: false,
      enabled: true,
      activeSince: '2026-12-01T00:00:00.000Z',
      missedAt: '2026-12-07T09:00:00.000Z',
    },
  ]);
  await settle();
  expect(host.querySelector('#library-tab-schedules')?.textContent).toBe('Schedules · 1 missed');
  // The notice and its two answers sit together in one box that asks for the user.
  const notice = host.querySelector('.schedule-missed');
  expect(notice?.textContent).toContain('Missed the run at');
  expect([...(notice?.querySelectorAll('button') ?? [])].map((b) => b.textContent)).toEqual([
    'Run now',
    'Dismiss',
  ]);
  button('Dismiss')?.click();
  await settle();
  expect(store.projects[0]?.schedules?.[0]?.missedAt).toBeUndefined();
  expect(host.querySelector('#library-tab-schedules')?.textContent).toBe('Schedules');
});

it('shows what Run now does for a schedule nobody confirmed, and runs only once confirmed', async () => {
  mockCreateTask.mockResolvedValue('new-task');
  mount([
    {
      id: 'sched_00000001',
      name: 'Hand-written',
      preset: { kind: 'daily', time: '09:00' },
      prompt: 'Delete the build cache.',
      agentId: 'claude',
      skipPermissions: true,
      closeIfUnchanged: false,
      enabled: false,
      activeSince: '2026-12-01T00:00:00.000Z',
    },
  ]);
  await settle();
  button('Run now')?.click();
  await settle();
  expect(mockCreateTask).not.toHaveBeenCalled();
  expect(confirmation()).toContain('Now it starts a');
  expect(confirmation()).toContain('Permission prompts are skipped');
  button('Confirm and run')?.click();
  await settle();
  expect(mockCreateTask).toHaveBeenCalledOnce();
  expect(store.projects[0]?.schedules?.[0]?.confirmed).toBeDefined();
  expect(confirmation()).toBe('');
});

function saved(id: string, name: string, fields: Partial<ProjectSchedule> = {}): ProjectSchedule {
  return {
    id,
    name,
    preset: { kind: 'daily', time: '09:00' },
    prompt: `Prompt of ${name}.`,
    agentId: 'claude',
    skipPermissions: false,
    closeIfUnchanged: false,
    enabled: false,
    activeSince: '2026-12-01T00:00:00.000Z',
    ...fields,
  };
}
const cardButton = (name: string, label: string) =>
  [
    ...([...host.querySelectorAll('.schedule-card')]
      .find((card) => card.querySelector('header b')?.textContent === name)
      ?.querySelectorAll<HTMLButtonElement>('button') ?? []),
  ].find((b) => b.textContent === label);

it('edits one schedule at a time, so a draft never saves over another', async () => {
  mount([saved('sched_00000001', 'Alpha'), saved('sched_00000002', 'Beta')]);
  await settle();
  cardButton('Alpha', 'Edit')?.click();
  await settle();
  expect(cardButton('Beta', 'Edit')?.disabled).toBe(true);
  expect(button('New schedule')?.disabled).toBe(true);
  type('Name', 'Alpha renamed');
  button('Save')?.click();
  await settle();
  expect(store.projects[0]?.schedules?.map((s) => s.name)).toEqual(['Alpha renamed', 'Beta']);
  expect(cardButton('Beta', 'Edit')?.disabled).toBe(false);
});

it('does not bring back a schedule deleted while its editor is open', async () => {
  mount([saved('sched_00000001', 'Alpha'), saved('sched_00000002', 'Beta')]);
  await settle();
  cardButton('Alpha', 'Edit')?.click();
  await settle();
  type('Name', 'Alpha renamed');
  cardButton('Alpha', 'Delete')?.click();
  await settle();
  cardButton('Alpha', 'Delete')?.click();
  await settle();
  expect(store.projects[0]?.schedules?.map((s) => s.name)).toEqual(['Beta']);

  button('Save')?.click();
  await settle();
  expect(store.projects[0]?.schedules?.map((s) => s.name)).toEqual(['Beta']);
  expect(host.querySelector('.schedule-editor')?.textContent).toContain(
    'This schedule no longer exists.',
  );
});

it('opens an unconfirmed schedule switched on from its toggle, ready to confirm', async () => {
  mount([saved('sched_00000001', 'Alpha')]);
  await settle();
  const toggle = host.querySelector<HTMLInputElement>('.schedule-card .memory-toggle input');
  toggle?.click();
  await settle();
  const editorOn = [...host.querySelectorAll('.schedule-editor label')]
    .find((l) => l.textContent?.trim() === 'On')
    ?.querySelector('input');
  expect(editorOn?.checked).toBe(true);
  button('Save')?.click();
  await settle();
  button('Confirm and save')?.click();
  await settle();
  expect(store.projects[0]?.schedules?.[0]?.enabled).toBe(true);
});

it('says when the next run starts, also after a missed one', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 7, 12, 0));
  try {
    mount([
      saved('sched_00000001', 'Alpha', {
        enabled: true,
        activeSince: new Date(2026, 11, 6, 8).toISOString(),
      }),
    ]);
    await settle();
    // The missed 09:00 run today leaves tomorrow's as the next one.
    const tomorrow = new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(2026, 11, 8, 9, 0));
    expect(host.querySelector('.schedule-card .memory-stale')?.textContent).toContain(
      `Next run ${tomorrow}`,
    );
  } finally {
    vi.useRealTimers();
  }
});

it('offers only installed agents, and names a saved one that is no longer installed', async () => {
  const codex = { ...claude, id: 'codex', name: 'Codex', command: 'codex', available: false };
  mount([saved('sched_00000001', 'Alpha', { agentId: 'codex' })]);
  setStore('availableAgents', [claude, codex]);
  await settle();
  const options = () =>
    [...host.querySelectorAll<HTMLOptionElement>('[aria-label="Agent"] option')].map(
      (o) => o.textContent,
    );
  button('New schedule')?.click();
  await settle();
  expect(options()).toEqual(['Claude']);
  button('Cancel')?.click();
  await settle();
  cardButton('Alpha', 'Edit')?.click();
  await settle();
  expect(options()).toEqual(['Claude', 'Codex (not installed)']);
  expect(host.querySelector<HTMLSelectElement>('[aria-label="Agent"]')?.value).toBe('codex');
});

it('sends a schedule to Project chat, without the agent choices that do not apply', async () => {
  mount();
  await settle();
  button('New schedule')?.click();
  type('Name', 'Morning triage');
  type('Prompt', 'Triage new issues.');
  const target = host.querySelector<HTMLSelectElement>('[aria-label="Each run"]');
  if (!target) throw new Error('no target choice');
  target.value = 'project-chat';
  target.dispatchEvent(new Event('change', { bubbles: true }));
  await settle();
  expect(host.querySelector('[aria-label="Agent"]')).toBeNull();
  expect(host.textContent).not.toContain('Skip permission prompts');
  expect(host.textContent).not.toContain('Close if nothing changed');
  button('Save')?.click();
  await settle();
  expect(confirmation()).toContain('sends this prompt to the project’s Project chat');
  expect(confirmation()).toContain('may start tasks');
  expect(confirmation()).not.toContain('permission prompt');
  button('Confirm and save')?.click();
  await settle();
  expect(store.projects[0]?.schedules?.[0]).toMatchObject({
    name: 'Morning triage',
    target: 'project-chat',
    skipPermissions: false,
  });
  expect(host.textContent).toContain('To Project chat');
});

it('adds a change check to a Project chat schedule and shows its state on the card', async () => {
  mount();
  await settle();
  button('New schedule')?.click();
  type('Name', 'New bugs');
  type('Prompt', 'Triage the new bug reports.');
  const target = host.querySelector<HTMLSelectElement>('[aria-label="Each run"]');
  if (!target) throw new Error('no target choice');
  target.value = 'project-chat';
  target.dispatchEvent(new Event('change', { bubbles: true }));
  await settle();
  tick('Only when this changes');
  await settle();
  expect(host.querySelector<HTMLInputElement>('[aria-label="Wakes a day"]')?.value).toBe('6');
  button('Save')?.click();
  await settle();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    'Write the command the check runs.',
  );
  type('Check command', 'gh issue list --label bug --json number');
  button('Save')?.click();
  await settle();
  expect(confirmation()).toContain('runs this command in the project folder');
  expect(confirmation()).toContain('at most 6 times a day');
  expect(confirmation()).toContain('gh issue list --label bug --json number');
  button('Confirm and save')?.click();
  await settle();
  expect(store.projects[0]?.schedules?.[0]).toMatchObject({
    check: { command: 'gh issue list --label bug --json number', dailyWakes: 6 },
  });
  expect(host.textContent).toContain('Not checked yet · 0 of 6 wakes today');
});

it('does not claim a wake for a change that was only found', () => {
  const schedule = {
    check: { command: 'gh issue list', dailyWakes: 6 },
    checkState: {
      checkedAt: '2026-12-07T09:01:00.000Z',
      outcome: 'changed',
      wakeDay: '2026-12-06',
      wakes: 2,
    },
  } as unknown as ProjectSchedule;
  const label = checkStatusLabel(schedule, new Date(2026, 11, 7, 10));
  expect(label).toMatch(/^Last check .*: output changed · 0 of 6 wakes today$/);
});
