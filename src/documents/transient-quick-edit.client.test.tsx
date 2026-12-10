import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setStore, store } from '../store/core';
import { sidebarProjects } from '../store/projects';
import type { Task } from '../store/types';
import { IPC } from '../../electron/ipc/channels';
import {
  closeDocumentWorkspace,
  commitDocumentEdits,
  editAsDocument,
  openQuickEdit,
} from './store';
import { documentAgentTaskId } from './task-id';
import { settleTransientQuickEdit, startTransientQuickEdits } from './transient-quick-edit';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('../lib/ipc', () => ({
  invoke,
  Channel: class {
    dispose() {}
  },
}));
vi.mock('../store/notification', () => ({ showNotification: vi.fn() }));
const { flush } = vi.hoisted(() => ({ flush: vi.fn(async () => true) }));
vi.mock('./markdown-editing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./markdown-editing')>()),
  flushMarkdownEditor: flush,
}));

const { saveState } = vi.hoisted(() => ({ saveState: vi.fn(async () => {}) }));
vi.mock('../store/persistence', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../store/persistence')>()),
  saveState,
}));

const SOURCE = '/work/app/docs/spec.md';
let stop: () => void;

/** The backend; `deletes` is what the cleanup answers for a closed copy. */
function backend(deletes: boolean, created = true) {
  invoke.mockImplementation(async (channel: string) => {
    if (channel === IPC.OpenQuickEdit)
      return {
        projectRoot: '/data/quick-edits/abc',
        documentPath: 'spec.md',
        sourcePath: SOURCE,
        created,
      };
    if (channel === IPC.ReadDocument)
      return { content: '# Spec\n', headSha: 'h', branch: 'main', dirty: false, missing: false };
    if (channel === IPC.DiscardUnusedQuickEdit) return deletes;
    return [];
  });
}

const quickEdit = () => store.projects.find((p) => p.quickEditSource === SOURCE);
const discards = () =>
  invoke.mock.calls.filter(([channel]) => channel === IPC.DiscardUnusedQuickEdit);

async function openFromLink(): Promise<void> {
  editAsDocument(SOURCE);
  await vi.waitFor(() => expect(store.activeDocumentProjectId).toBe(quickEdit()?.id));
}

beforeEach(() => {
  setStore({ documentWorkspacesEnabled: true });
  stop = startTransientQuickEdits();
});

afterEach(async () => {
  closeDocumentWorkspace();
  await new Promise((resolve) => setTimeout(resolve, 0));
  stop();
  setStore({
    projects: [],
    tasks: {},
    activeDocumentProjectId: null,
    documentWorkspacesEnabled: false,
  });
  vi.clearAllMocks();
});

it('opens a linked file without listing it in the sidebar', async () => {
  backend(true);
  await openFromLink();
  expect(quickEdit()?.quickEditTransient).toBe(true);
  expect(sidebarProjects()).toHaveLength(0);
});

it('lists a linked file whose copy already had history, and never cleans it up', async () => {
  // A quick edit removed from the sidebar keeps its copy and saved versions on disk.
  backend(true, false);
  await openFromLink();
  expect(quickEdit()?.quickEditTransient).toBeUndefined();
  expect(sidebarProjects()).toHaveLength(1);
  closeDocumentWorkspace();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(discards()).toEqual([]);
});

it('forgets a linked file on closing when its copy held nothing', async () => {
  backend(true);
  await openFromLink();
  closeDocumentWorkspace();
  await vi.waitFor(() => expect(quickEdit()).toBeUndefined());
  expect(discards()).toEqual([
    [IPC.DiscardUnusedQuickEdit, { projectRoot: '/data/quick-edits/abc' }],
  ]);
});

it('lists a closed file in the sidebar when its copy holds work', async () => {
  backend(false);
  await openFromLink();
  closeDocumentWorkspace();
  await vi.waitFor(() => expect(discards()).toHaveLength(1));
  await vi.waitFor(() => expect(quickEdit()?.quickEditTransient).toBeUndefined());
  expect(sidebarProjects()).toHaveLength(1);
});

it('keeps a file whose agent was prompted, without asking to delete it', async () => {
  backend(true);
  await openFromLink();
  const taskId = documentAgentTaskId(quickEdit()?.id ?? '');
  setStore('tasks', taskId, { id: taskId, lastPrompt: 'tighten the intro' } as Task);
  closeDocumentWorkspace();
  await vi.waitFor(() => expect(quickEdit()?.quickEditTransient).toBeUndefined());
  expect(discards()).toHaveLength(0);
});

it('keeps a file once a version is saved on purpose', async () => {
  backend(true);
  await openFromLink();
  expect(await commitDocumentEdits()).toBe(true);
  expect(quickEdit()?.quickEditTransient).toBeUndefined();
  // Saved as kept before the version exists: a crash in between must not lose it.
  const commit = invoke.mock.calls.findIndex(([channel]) => channel === IPC.CommitDocumentEdits);
  expect(saveState.mock.invocationCallOrder[0]).toBeLessThan(
    invoke.mock.invocationCallOrder[commit],
  );
});

it('lists a linked file whose last edit could not be saved, and keeps its copy', async () => {
  backend(true);
  await openFromLink();
  flush.mockResolvedValueOnce(false);
  closeDocumentWorkspace();
  await vi.waitFor(() => expect(quickEdit()?.quickEditTransient).toBeUndefined());
  expect(discards()).toEqual([]);
});

it('keeps a linked file that is then added as a project', async () => {
  backend(true);
  await openFromLink();
  await openQuickEdit(SOURCE);
  expect(quickEdit()?.quickEditTransient).toBeUndefined();
});

function leftOver(): void {
  stop();
  setStore('projects', [
    {
      id: 'left',
      name: 'spec.md · docs',
      path: '/data/quick-edits/abc',
      color: '#fff',
      kind: 'document',
      documentPath: 'spec.md',
      quickEditSource: SOURCE,
      quickEditTransient: true,
    },
  ]);
}

it('cleans up a linked file left open when the app quit', async () => {
  backend(true);
  leftOver();
  stop = startTransientQuickEdits();
  await vi.waitFor(() => expect(store.projects).toHaveLength(0));
});

it('reopens a left-over file only after its cleanup at start finished', async () => {
  backend(true);
  leftOver();
  stop = startTransientQuickEdits();
  await openFromLink();
  const order = invoke.mock.calls
    .map(([channel]) => channel)
    .filter((channel) => channel === IPC.DiscardUnusedQuickEdit || channel === IPC.OpenQuickEdit);
  // Later opens are the workspace syncing the copy it just opened.
  expect(order.slice(0, 2)).toEqual([IPC.DiscardUnusedQuickEdit, IPC.OpenQuickEdit]);
  expect(quickEdit()?.id).not.toBe('left');
});

it('leaves a copy alone while an open is about to show it again', async () => {
  backend(true);
  leftOver();
  // The open has fetched the copy and now waits on its sync, not yet shown.
  let release = () => {};
  const syncing = new Promise<void>((resolve) => (release = resolve));
  const fetched = invoke.getMockImplementation();
  let opens = 0;
  invoke.mockImplementation(async (channel: string, args: unknown) => {
    if (channel === IPC.OpenQuickEdit && ++opens === 2) await syncing;
    return fetched?.(channel, args);
  });
  const opening = openQuickEdit(SOURCE, { transient: true });
  await vi.waitFor(() => expect(opens).toBe(2));

  await settleTransientQuickEdit('left');
  expect(discards()).toEqual([]);
  release();
  await opening;
  expect(store.activeDocumentProjectId).toBe('left');
});
