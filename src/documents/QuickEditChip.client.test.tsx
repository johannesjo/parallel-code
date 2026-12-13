import { render } from 'solid-js/web';
import { createStore } from 'solid-js/store';
import { afterEach, expect, it, vi } from 'vitest';
import { QuickEditChip } from './QuickEditChip';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { addDocumentProject, keepQuickEdit } from '../store/projects';
import { saveState } from '../store/persistence';
import { removeProjectAndHiddenAgents } from '../components/RemoveProjectConfirm';
import { openDocumentWorkspace } from './store';
import { showNotification } from '../store/notification';
import { registerMarkdownEditor } from './markdown-editing';
import { clearBlockEdits, setBlockEditDraft, startBlockEdit } from './block-edit-state';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn() }));
vi.mock('../lib/dialog', () => ({ openDialog: vi.fn() }));
vi.mock('../store/projects', () => ({
  addDocumentProject: vi.fn(() => 'moved'),
  keepQuickEdit: vi.fn(),
}));
vi.mock('../store/persistence', () => ({ saveState: vi.fn() }));
vi.mock('../components/RemoveProjectConfirm', () => ({ removeProjectAndHiddenAgents: vi.fn() }));
vi.mock('./store', () => ({ openDocumentWorkspace: vi.fn() }));
vi.mock('../store/notification', () => ({ showNotification: vi.fn() }));

const quick = {
  id: 'quick',
  name: 'spec.md',
  path: '/data/quick-edits/abc',
  color: '#fff',
  documentPath: 'spec.md',
  quickEditSource: '/work/app/docs/spec.md',
};

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  clearBlockEdits();
  document.body.replaceChildren();
  vi.resetAllMocks();
});

function button(label: string): HTMLButtonElement | undefined {
  return Array.from(document.querySelectorAll('button')).find((b) => b.textContent === label);
}

function chip(): HTMLButtonElement | null {
  return document.querySelector<HTMLButtonElement>('.docws-quick-edit');
}

function typeFolder(folder: string): HTMLInputElement {
  dispose = render(() => <QuickEditChip project={quick} />, document.body);
  chip()?.click();
  const input = document.querySelector<HTMLInputElement>('[aria-label="New project folder"]');
  if (!input) throw new Error('Folder input did not render');
  input.value = folder;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  return input;
}

async function moveTo(folder: string) {
  typeFolder(folder);
  button('Create project')?.click();
}

it('moves the quick edit into a project of its own and drops the quick edit', async () => {
  vi.mocked(invoke).mockResolvedValue({ documentPath: 'spec.md', actions: [] });
  await moveTo('/notes/spec');
  await vi.waitFor(() => expect(removeProjectAndHiddenAgents).toHaveBeenCalledWith('quick', false));
  expect(invoke).toHaveBeenCalledWith(IPC.ConvertQuickEdit, {
    projectRoot: '/data/quick-edits/abc',
    documentPath: 'spec.md',
    folder: '/notes/spec',
  });
  expect(addDocumentProject).toHaveBeenCalledWith('spec', '/notes/spec', 'spec.md');
  expect(openDocumentWorkspace).toHaveBeenCalledWith('moved');
});

it('keeps the quick edit and says why when the move is refused', async () => {
  vi.mocked(invoke).mockRejectedValue(new Error('/work/app holds code.'));
  await moveTo('/work/app');
  await vi.waitFor(() =>
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('holds code'),
  );
  expect(addDocumentProject).not.toHaveBeenCalled();
  expect(removeProjectAndHiddenAgents).not.toHaveBeenCalled();
});

it('waits for an absolute folder, then moves on Enter', async () => {
  vi.mocked(invoke).mockResolvedValue({ documentPath: 'spec.md', actions: [] });
  const input = typeFolder('notes/spec');
  expect(button('Create project')?.disabled).toBe(true);
  input.value = '/notes/spec';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await vi.waitFor(() => expect(removeProjectAndHiddenAgents).toHaveBeenCalledWith('quick', false));
});

it('drops the quick edit even when the new project fails to open', async () => {
  vi.mocked(invoke).mockResolvedValue({ documentPath: 'spec.md', actions: [] });
  vi.mocked(openDocumentWorkspace).mockRejectedValue(new Error('locked'));
  await moveTo('/notes/spec');
  await vi.waitFor(() => expect(removeProjectAndHiddenAgents).toHaveBeenCalledWith('quick', false));
  expect(showNotification).toHaveBeenCalledWith(expect.stringContaining('locked'));
});

it('reports a quick edit that could not be removed after the move', async () => {
  vi.mocked(invoke).mockResolvedValue({ documentPath: 'spec.md', actions: [] });
  vi.mocked(removeProjectAndHiddenAgents).mockRejectedValue(new Error('busy'));
  await moveTo('/notes/spec');
  await vi.waitFor(() =>
    expect(showNotification).toHaveBeenCalledWith(expect.stringContaining('busy')),
  );
});

it('saves the open editor before copying the document', async () => {
  vi.mocked(invoke).mockResolvedValue({ documentPath: 'spec.md', actions: [] });
  const save = vi.fn(async () => true);
  const unregister = registerMarkdownEditor(save);
  try {
    await moveTo('/notes/spec');
    await vi.waitFor(() => expect(invoke).toHaveBeenCalled());
    expect(save.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(invoke).mock.invocationCallOrder[0],
    );
  } finally {
    unregister();
  }
});

it('does not move a document whose edits could not be saved', async () => {
  const unregister = registerMarkdownEditor(async () => false);
  try {
    await moveTo('/notes/spec');
    await vi.waitFor(() =>
      expect(document.querySelector('[role="alert"]')?.textContent).toContain('not moved'),
    );
    expect(invoke).not.toHaveBeenCalled();
  } finally {
    unregister();
  }
});

it('asks for a block edit in progress to be finished before moving', async () => {
  const target = {
    projectRoot: quick.path,
    documentPath: quick.documentPath,
    source: 'Draft.\n',
    block: { index: 0, type: 'paragraph', startLine: 1, endLine: 1, raw: 'Draft.', html: '' },
  };
  startBlockEdit(target);
  setBlockEditDraft(target, 'Changed.');
  await moveTo('/notes/spec');
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    'Save or cancel the block',
  );
  expect(invoke).not.toHaveBeenCalled();
});

it('moves to a Windows folder, named after its last part', async () => {
  vi.mocked(invoke).mockResolvedValue({ documentPath: 'spec.md', actions: [] });
  await moveTo('D:\\notes\\spec');
  await vi.waitFor(() =>
    expect(addDocumentProject).toHaveBeenCalledWith('spec', 'D:\\notes\\spec', 'spec.md'),
  );
});

it('says a quick edit opened from a task is temporary, and keeps it on click', async () => {
  const [project, setProject] = createStore({ ...quick, quickEditTransient: true as boolean });
  vi.mocked(keepQuickEdit).mockImplementation(() => setProject('quickEditTransient', false));
  dispose = render(() => <QuickEditChip project={project} />, document.body);
  expect(chip()?.getAttribute('aria-label')).toBe('Temporary: keep it');
  expect(chip()?.title).toContain('removed when you leave');
  chip()?.click();
  expect(keepQuickEdit).toHaveBeenCalledWith('quick');
  await vi.waitFor(() => expect(saveState).toHaveBeenCalled());
  // Keeping opens nothing; from now on the chip offers the move instead.
  expect(document.querySelector('[aria-label="New project folder"]')).toBeNull();
  expect(chip()?.getAttribute('aria-label')).toBe('Quick edit');
  chip()?.click();
  expect(document.querySelector('[aria-label="New project folder"]')).not.toBeNull();
});

it('tells the user when a kept quick edit could not be saved', async () => {
  vi.mocked(saveState).mockRejectedValue(new Error('disk full'));
  dispose = render(
    () => <QuickEditChip project={{ ...quick, quickEditTransient: true }} />,
    document.body,
  );
  chip()?.click();
  await vi.waitFor(() =>
    expect(showNotification).toHaveBeenCalledWith(expect.stringContaining('disk full')),
  );
});
