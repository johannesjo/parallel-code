import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { produce } from 'solid-js/store';
import { IPC } from '../../electron/ipc/channels';
import type { MemoryEntry, MemoryView } from '../../electron/shared/memory';
import { setStore, store } from '../store/core';
import { openLibrary } from '../store/library-page';
import { LibraryPage } from './LibraryPage';
import { FinishMemoryProposals } from './FinishMemoryProposals';
import type { Task } from '../store/types';

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock('../lib/ipc', () => ({ invoke: mockInvoke, Channel: vi.fn() }));

function entry(id: string, fields: Partial<MemoryEntry>): MemoryEntry {
  return {
    id: `mem_${id.padStart(16, '0')}`,
    text: `Text of ${id}.`,
    summary: `Summary ${id}`,
    kind: 'fact',
    status: 'active',
    source: { kind: 'user' },
    createdAt: new Date(Date.UTC(2026, 10, 1)).toISOString(),
    ...fields,
  };
}

const proposal = entry('1', {
  status: 'proposed',
  summary: 'Tokens refresh early',
  source: { kind: 'agent', taskId: 'task-1', taskName: 'Fix auth' },
});
const changed = entry('2', { summary: 'Use the v2 API', citations: ['src/api.ts'] });
const withheld = entry('3', { summary: 'Old cache layer', citations: ['src/cache.ts'] });
const archived = entry('4', { status: 'archived', summary: 'Archived note' });

let view: MemoryView;
let host: HTMLDivElement;
let dispose: () => void;

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  view = {
    entries: [proposal, changed, withheld, archived],
    staleness: {
      [changed.id]: { state: 'changed', files: ['src/api.ts'] },
      [withheld.id]: { state: 'removed', files: ['src/cache.ts'] },
    },
    base: 'main',
  };
  mockInvoke.mockReset();
  mockInvoke.mockImplementation((channel: string) => {
    if (channel === IPC.MemoryRead) return Promise.resolve(view);
    if (channel === IPC.LibraryList) return Promise.resolve([]);
    return Promise.resolve(null);
  });
  setStore(
    produce((s) => {
      s.projects = [{ id: 'proj', name: 'Acme', path: '/repo', color: '#fff' }];
    }),
  );
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  dispose();
  host.remove();
  openLibrary(null);
});

function mountPage() {
  openLibrary('proj', 'memory');
  dispose = render(() => <LibraryPage />, host);
}

const button = (card: Element | null | undefined, label: string) =>
  [...(card?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
    (b) => b.textContent === label,
  );
const card = (summary: string) =>
  [...host.querySelectorAll('.memory-card')].find(
    (c) => c.querySelector('header b')?.textContent === summary,
  );

it('lists proposals first, then active entries, with history folded away', async () => {
  mountPage();
  await settle();

  expect([...host.querySelectorAll('.memory-section h3')].map((h) => h.textContent)).toEqual([
    'To review',
    'Active',
  ]);
  expect(host.querySelector('#library-tab-memory')?.textContent).toBe('Memory · 1 to review');
  expect(card('Tokens refresh early')?.textContent).toContain('From Fix auth');
  expect(host.querySelector('.memory-history summary')?.textContent).toBe('History (1)');
});

it('accepts a proposal through the main process', async () => {
  mountPage();
  await settle();
  button(card('Tokens refresh early'), 'Accept')?.click();
  await settle();

  expect(mockInvoke).toHaveBeenCalledWith(IPC.MemoryChange, {
    projectId: 'proj',
    projectPath: '/repo',
    change: { action: 'accept', id: proposal.id },
  });
});

it('marks changed and withheld entries, and confirms a changed one is still true', async () => {
  mountPage();
  await settle();

  expect(card('Use the v2 API')?.textContent).toContain(
    'Cited code changed since you accepted it: src/api.ts.',
  );
  expect(card('Old cache layer')?.textContent).toContain(
    'Not sent to agents: src/cache.ts left main.',
  );
  expect(button(card('Old cache layer'), 'Still true')).toBeUndefined();
  button(card('Use the v2 API'), 'Still true')?.click();
  await settle();
  expect(mockInvoke).toHaveBeenCalledWith(IPC.MemoryChange, {
    projectId: 'proj',
    projectPath: '/repo',
    change: { action: 'reconfirm', id: changed.id },
  });
});

it('replaces an entry with a new one that supersedes it', async () => {
  mountPage();
  await settle();
  button(card('Use the v2 API'), 'Replace')?.click();
  await settle();
  expect(host.querySelector('.memory-replacing')?.textContent).toContain('Use the v2 API');

  const textarea = host.querySelector<HTMLTextAreaElement>('.memory-add textarea');
  if (!textarea) throw new Error('no entry field');
  textarea.value = 'Use the v3 API from now on.';
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
  host
    .querySelector<HTMLFormElement>('.memory-add')
    ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await settle();

  expect(mockInvoke).toHaveBeenCalledWith(IPC.MemoryChange, {
    projectId: 'proj',
    projectPath: '/repo',
    change: {
      action: 'add',
      entry: { text: 'Use the v3 API from now on.', kind: 'decision', supersedes: [changed.id] },
    },
  });
});

it('turns the first-prompt memory off per project', async () => {
  mountPage();
  await settle();
  const toggle = host.querySelector<HTMLInputElement>('.memory-toggle input');
  expect(toggle?.checked).toBe(true);
  toggle?.click();
  expect(store.projects[0]?.memoryInPrompts).toBe(false);
});

it('starts the Finish dialog’s proposals unticked and reports what is ticked', async () => {
  const onChange = vi.fn();
  dispose = render(
    () => (
      <FinishMemoryProposals
        task={{ id: 'task-1', projectId: 'proj' } as Task}
        open
        selected={[]}
        onChange={onChange}
      />
    ),
    host,
  );
  await settle();

  const boxes = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
  expect(boxes).toHaveLength(1);
  expect(boxes[0]?.checked).toBe(false);
  expect(host.textContent).toContain('Tokens refresh early');
  boxes[0]?.click();
  expect(onChange).toHaveBeenCalledWith([proposal.id]);
});
