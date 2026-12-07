import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { produce } from 'solid-js/store';
import { setStore, store } from '../store/core';
import { openLibrary } from '../store/library-page';
import type { ProjectSchedule } from '../lib/schedules';
import type { AgentDef } from '../ipc/types';
import { LibraryPage } from './LibraryPage';

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock('../lib/ipc', () => ({ invoke: mockInvoke, Channel: vi.fn() }));
vi.mock('../store/tasks', () => ({ createTask: vi.fn(), closeTask: vi.fn() }));
vi.mock('../store/persistence', () => ({ saveState: vi.fn() }));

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
  expect(host.textContent).toContain('Missed the run at');
  expect(button('Run now')).toBeDefined();
  button('Dismiss')?.click();
  await settle();
  expect(store.projects[0]?.schedules?.[0]?.missedAt).toBeUndefined();
  expect(host.querySelector('#library-tab-schedules')?.textContent).toBe('Schedules');
});
