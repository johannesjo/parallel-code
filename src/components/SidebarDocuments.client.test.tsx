import { render } from 'solid-js/web';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openDocumentWorkspace } from '../documents/store';
import { documentAgentTaskId } from '../documents/task-id';
import { setStore } from '../store/core';
import { addQuickEditProject, markQuickEditOpened, openedFiles } from '../store/projects';
import { SidebarDocuments } from './SidebarDocuments';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock('../documents/store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../documents/store')>()),
  openDocumentWorkspace: vi.fn(async () => {}),
}));
vi.mock('../documents/agent-task', () => ({ disposeHiddenAgentTasks: vi.fn(async () => {}) }));

let dispose: (() => void) | undefined;
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function kept(file: string, folder: string): string {
  return addQuickEditProject(
    {
      projectRoot: `/data/quick-edits/${file}`,
      documentPath: file,
      sourcePath: `/work/${folder}/${file}`,
    },
    false,
  );
}

function button(label: string): HTMLButtonElement {
  const found = [...document.body.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === label || b.getAttribute('aria-label') === label,
  );
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}

const names = () =>
  [...document.body.querySelectorAll('.sidebar-documents-name')].map((el) => el.textContent);

function mount(): void {
  const root = document.createElement('div');
  document.body.append(root);
  dispose = render(() => <SidebarDocuments />, root);
}

beforeEach(() => {
  vi.clearAllMocks();
  setStore({ projects: [], documentWorkspacesEnabled: true });
});
afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  setStore({ projects: [], documentWorkspacesEnabled: false });
});

it('lists kept files under Documents, the last opened first', () => {
  kept('a.html', 'reports');
  markQuickEditOpened(kept('b.md', 'notes'));
  mount();

  expect(document.body.querySelector('h2')?.textContent).toBe('Documents');
  expect(names()).toEqual(['b.md', 'a.html']);
});

it('distinguishes same-named documents by their parent folder', () => {
  kept('README.md', 'server');
  kept('README.md', 'client');
  mount();
  expect(
    [...document.querySelectorAll('.sidebar-documents-name small')]
      .map((el) => el.textContent)
      .sort(),
  ).toEqual(['client', 'server']);
});

it('keeps the age current while the list is shown', () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
  try {
    markQuickEditOpened(kept('b.md', 'notes'));
    mount();
    const age = () => document.body.querySelector('.sidebar-documents-age')?.textContent;
    expect(age()).toBe('just now');

    vi.advanceTimersByTime(5 * 60_000);
    expect(age()).toBe('5m');
  } finally {
    vi.useRealTimers();
  }
});

it('shows where the file lives on hover', () => {
  kept('a.html', 'reports');
  mount();

  expect(button('a.html').title).toContain('/work/reports/a.html');
});

it('is hidden when no file was kept, or the feature is off', () => {
  mount();
  expect(document.body.querySelector('.sidebar-documents')).toBeNull();

  kept('a.html', 'reports');
  expect(document.body.querySelector('.sidebar-documents')).not.toBeNull();

  setStore('documentWorkspacesEnabled', false);
  expect(document.body.querySelector('.sidebar-documents')).toBeNull();
});

it('opens a file on click', () => {
  const id = kept('a.html', 'reports');
  mount();
  button('a.html').click();

  expect(openDocumentWorkspace).toHaveBeenCalledWith(id);
});

it('marks the open document like the active task', () => {
  const id = kept('a.html', 'reports');
  kept('b.md', 'notes');
  setStore({ activeDocumentProjectId: id, activeTaskId: documentAgentTaskId(id) });
  mount();

  const current = [...document.body.querySelectorAll('[aria-current="true"]')];
  expect(current.map((el) => el.querySelector('.sidebar-documents-name')?.textContent)).toEqual([
    'a.html',
  ]);
  setStore({ activeDocumentProjectId: null, activeTaskId: null });
});

it('asks before removing, and keeps the file when cancelled', async () => {
  kept('a.html', 'reports');
  mount();
  button('Remove a.html').click();
  await flush();
  expect(document.body.textContent).toContain('Remove this document from the list?');

  button('Cancel').click();
  await flush();
  expect(openedFiles()).toHaveLength(1);
});

it('removes the file once confirmed', async () => {
  kept('a.html', 'reports');
  kept('b.md', 'notes');
  mount();
  button('Remove a.html').click();
  await flush();
  button('Remove').click();
  await flush();

  expect(openedFiles().map((p) => p.documentPath)).toEqual(['b.md']);
});
