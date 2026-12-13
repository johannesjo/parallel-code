import { render } from 'solid-js/web';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setStore } from '../store/core';
import { addQuickEditProject, markQuickEditOpened, openedFiles } from '../store/projects';
import { OpenedFilesDialog } from './OpenedFilesDialog';
import { openDocumentWorkspace } from './store';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock('./store', () => ({ openDocumentWorkspace: vi.fn(async () => {}) }));
vi.mock('./agent-task', () => ({ disposeHiddenAgentTasks: vi.fn(async () => {}) }));

let dispose: (() => void) | undefined;
const onClose = vi.fn();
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

function button(text: string): HTMLButtonElement {
  const found = [...document.body.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === text || b.getAttribute('aria-label') === text,
  );
  if (!found) throw new Error(`Missing button: ${text}`);
  return found;
}

const names = () =>
  [...document.body.querySelectorAll('.opened-files-name')].map((el) => el.textContent);

beforeEach(() => {
  vi.clearAllMocks();
  setStore('projects', []);
  const root = document.createElement('div');
  document.body.append(root);
  dispose = render(() => <OpenedFilesDialog open onClose={onClose} />, root);
});
afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  setStore('projects', []);
});

it('lists kept files, the last opened first, with their folder', () => {
  kept('a.html', 'reports');
  const recent = kept('b.md', 'notes');
  markQuickEditOpened(recent);

  expect(names()).toEqual(['b.md', 'a.html']);
  expect(document.body.textContent).toContain('/work/notes');
});

it('opens a file and closes the list', () => {
  const id = kept('a.html', 'reports');
  button('a.html/work/reports').click();

  expect(onClose).toHaveBeenCalled();
  expect(openDocumentWorkspace).toHaveBeenCalledWith(id);
});

it('filters by name or folder', () => {
  kept('a.html', 'reports');
  kept('b.md', 'notes');
  const filter = document.body.querySelector('input') as HTMLInputElement;
  filter.value = 'notes';
  filter.dispatchEvent(new Event('input', { bubbles: true }));

  expect(names()).toEqual(['b.md']);
});

it('removes one file from the list', async () => {
  kept('a.html', 'reports');
  kept('b.md', 'notes');
  button('Remove a.html from opened files').click();
  await flush();

  expect(openedFiles().map((p) => p.documentPath)).toEqual(['b.md']);
});

it('removes every file shown after confirming', async () => {
  kept('a.html', 'reports');
  kept('b.md', 'notes');
  button('Remove all').click();
  await flush();
  expect(document.body.textContent).toContain('Remove 2 files from this list?');
  button('Remove').click();
  await flush();

  expect(openedFiles()).toEqual([]);
});
