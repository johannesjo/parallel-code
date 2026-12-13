import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { setStore, store } from '../store/core';
import { libraryView } from '../store/library-page';
import { Sidebar } from './Sidebar';

const { openDocumentWorkspace } = vi.hoisted(() => ({ openDocumentWorkspace: vi.fn() }));
vi.mock('../documents/store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../documents/store')>()),
  openDocumentWorkspace,
}));
vi.mock('../lib/ipc', () => ({
  invoke: vi.fn(() => Promise.resolve(undefined)),
  fireAndForget: vi.fn(),
  Channel: vi.fn(),
}));

let host: HTMLDivElement;
let dispose: () => void;
const row = (id: string) =>
  host.querySelector<HTMLElement>(`.project-row[data-project-id="${id}"]`);

beforeEach(() => {
  setStore('projects', [
    { id: 'web', name: 'Website', path: '/repo', color: '#0af' },
    { id: 'gone', name: 'Gone', path: '/gone', color: '#fa0' },
    {
      id: 'notes',
      name: 'Notes',
      path: '/notes',
      color: '#a0f',
      kind: 'document',
      documentPath: '/notes',
    },
  ]);
  openDocumentWorkspace.mockClear();
  setStore('missingProjectIds', { gone: true });
  setStore('libraryProjectId', null);
  host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => <Sidebar />, host);
});

afterEach(() => {
  dispose();
  document.body.replaceChildren();
  setStore('libraryProjectId', null);
  setStore('missingProjectIds', {});
});

it("opens a code project's page on its threads on click", () => {
  row('web')?.click();
  expect(store.libraryProjectId).toBe('web');
  expect(libraryView()).toBe('threads');
  expect(row('web')?.getAttribute('aria-haspopup')).toBeNull();
});

it('offers the menu instead when the project folder is missing', () => {
  row('gone')?.click();
  expect(store.libraryProjectId).toBeNull();
  expect(document.querySelector('[role="menu"]')?.textContent).toContain('Remove project');
  expect(row('gone')?.getAttribute('aria-haspopup')).toBe('menu');
});

it('still opens a document project as its workspace', () => {
  row('notes')?.click();
  expect(openDocumentWorkspace).toHaveBeenCalledWith('notes');
  expect(store.libraryProjectId).toBeNull();
});

it("keeps a code project's full menu on right-click", () => {
  row('web')?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  const menu = document.querySelector('[role="menu"]')?.textContent ?? '';
  expect(menu).toContain('Project page');
  expect(menu).toContain('Settings');
  expect(menu).toContain('Remove project');
  expect(store.libraryProjectId).toBeNull();
});
