import { render } from 'solid-js/web';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { documentEntries } from '../documents/document-list';
import { openDocumentWorkspace, openQuickEdit } from '../documents/store';
import { documentAgentTaskId } from '../documents/task-id';
import { openDialog } from '../lib/dialog';
import { setStore, store } from '../store/core';
import { addQuickEditProject, markDocumentOpened } from '../store/projects';
import type { Project } from '../store/types';
import { SidebarDocuments, pickAndOpenDocument } from './SidebarDocuments';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock('../lib/dialog', () => ({ openDialog: vi.fn(async () => null) }));
vi.mock('../documents/store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../documents/store')>()),
  openDocumentWorkspace: vi.fn(async () => {}),
  openQuickEdit: vi.fn(async () => {}),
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

/** A document project as older versions created it, in the user's own folder. */
function folderProject(fields: Partial<Project> = {}): string {
  const project: Project = {
    id: 'notes',
    name: 'notes',
    path: '/docs/notes',
    color: '',
    kind: 'document',
    documentPath: 'notes.md',
    ...fields,
  };
  setStore('projects', (projects) => [...projects, project]);
  return project.id;
}

const listed = () => documentEntries().map((e) => e.documentPath);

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
  markDocumentOpened(kept('b.md', 'notes'));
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
    markDocumentOpened(kept('b.md', 'notes'));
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

it('shows the group only while it holds a document, and hides with the feature', () => {
  mount();
  expect(document.body.querySelector('.sidebar-documents')).toBeNull();

  kept('a.html', 'reports');
  expect(document.body.querySelector('.sidebar-documents')).not.toBeNull();

  setStore('documentWorkspacesEnabled', false);
  expect(document.body.querySelector('.sidebar-documents')).toBeNull();
});

it('folds like a project, saying how many it holds', () => {
  kept('a.html', 'reports');
  kept('b.md', 'notes');
  mount();
  const heading = document.body.querySelector<HTMLElement>('h2 button');
  heading?.click();

  expect(store.documentsCollapsed).toBe(true);
  expect(heading?.textContent).toBe('Documents2');
  expect(document.body.querySelector<HTMLElement>('.sidebar-documents-list')?.hidden).toBe(true);
  setStore('documentsCollapsed', false);
});

it('opens a picked file as a document', async () => {
  vi.mocked(openDialog).mockResolvedValueOnce('/work/notes/plan.md');
  await pickAndOpenDocument();

  expect(openDialog).toHaveBeenCalledWith({ documents: true });
  expect(openQuickEdit).toHaveBeenCalledWith('/work/notes/plan.md');
});

it('lists the documents of an older document project, each opening from its folder', () => {
  folderProject({ documentOpenPath: 'plan/q3.md', documentRecentPaths: ['plan/q3.md'] });
  mount();

  expect(names()).toEqual(['q3.md', 'notes.md']);
  expect(button('q3.md').title).toContain('/docs/notes/plan/q3.md');
  button('notes.md').click();
  expect(openDocumentWorkspace).toHaveBeenCalledWith('notes', { documentPath: 'notes.md' });
});

it('opens a file on click', () => {
  const id = kept('a.html', 'reports');
  mount();
  button('a.html').click();

  expect(openDocumentWorkspace).toHaveBeenCalledWith(id, { documentPath: 'a.html' });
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
  expect(document.body.textContent).toContain(
    'Comments and versions of a.html stay on disk and come back if you open the same file again.',
  );

  button('Cancel').click();
  await flush();
  expect(listed()).toHaveLength(1);
});

it('removes the file once confirmed', async () => {
  kept('a.html', 'reports');
  kept('b.md', 'notes');
  mount();
  button('Remove a.html').click();
  await flush();
  button('Remove').click();
  await flush();

  expect(listed()).toEqual(['b.md']);
});

async function removeConfirmed(name: string): Promise<string> {
  button(`Remove ${name}`).click();
  await flush();
  const message = document.body.querySelector('[role="dialog"]')?.textContent ?? '';
  button('Remove').click();
  await flush();
  return message;
}

it('removes one document of an older document project, keeping the project', async () => {
  folderProject({ documentOpenPath: 'ideas.md', documentRecentPaths: ['ideas.md'] });
  mount();

  expect(await removeConfirmed('ideas.md')).toContain(
    "stays in /docs/notes with its comments and Git history; open it from the folder's other documents to see them again",
  );
  expect(listed()).toEqual(['notes.md']);
  expect(store.projects.map((p) => p.id)).toEqual(['notes']);
});

it('removes an older document project with its last document, saying the folder keeps it', async () => {
  folderProject();
  mount();

  expect(await removeConfirmed('notes.md')).toContain('stays in /docs/notes with its Git history');
  expect(store.projects).toEqual([]);
});
