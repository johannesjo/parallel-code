import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setStore, store } from '../store/core';
import { IPC } from '../../electron/ipc/channels';
import { DocumentWorkspacePanel } from './DocumentWorkspacePanel';
import {
  closeDocumentWorkspace,
  documentStore,
  goBackDocument,
  openDocumentFile,
  openDocumentWorkspace,
  previousDocumentPath,
  returnDocumentPrompt,
  setCommentMessage,
} from './store';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('../lib/ipc', () => ({
  invoke,
  Channel: class {
    dispose() {}
  },
}));
vi.mock('../lib/shell', () => ({ openInEditor: vi.fn(), revealItemInDir: vi.fn() }));
vi.mock('../store/notification', () => ({ showNotification: vi.fn() }));

const disposers: Array<() => void> = [];

afterEach(() => {
  while (disposers.length > 0) disposers.pop()?.();
  document.body.replaceChildren();
  closeDocumentWorkspace();
  setStore({ projects: [], activeDocumentProjectId: null, documentWorkspacesEnabled: false });
  vi.clearAllMocks();
});

async function openWorkspace(): Promise<void> {
  invoke.mockImplementation(async (channel: string) =>
    channel === IPC.ReadDocument
      ? { content: '# Doc\n', headSha: 'abc1234', branch: 'main', dirty: false, missing: false }
      : [],
  );
  setStore({
    documentWorkspacesEnabled: true,
    projects: [
      {
        id: 'docs',
        name: 'Release notes',
        path: '/projects/release',
        color: '',
        kind: 'document',
        documentPath: 'notes.md',
      },
    ],
  });
  await openDocumentWorkspace('docs');
}

function backButton(host: HTMLElement): HTMLButtonElement | null {
  return (
    Array.from(host.querySelectorAll('button')).find((b) =>
      b.getAttribute('aria-label')?.startsWith('Back to '),
    ) ?? null
  );
}

describe('document trail', () => {
  it('reopens the last file without changing the project entry document', async () => {
    await openWorkspace();
    await openDocumentFile('notes/invoice.md');
    closeDocumentWorkspace();

    await openDocumentWorkspace('docs');

    expect(documentStore.documentPath).toBe('notes/invoice.md');
    expect(store.projects[0].documentPath).toBe('notes.md');
    expect(previousDocumentPath()).toBeNull();
  });
  it('remembers the document a link left and returns to it', async () => {
    await openWorkspace();
    expect(previousDocumentPath()).toBeNull();

    await openDocumentFile('notes/invoice.md');
    expect(documentStore.documentPath).toBe('notes/invoice.md');
    expect(previousDocumentPath()).toBe('notes.md');

    await openDocumentFile('notes/invoice.md');
    expect(previousDocumentPath()).toBe('notes.md');

    await goBackDocument();
    expect(documentStore.documentPath).toBe('notes.md');
    expect(previousDocumentPath()).toBeNull();

    await goBackDocument();
    expect(documentStore.documentPath).toBe('notes.md');
  });

  it('starts every workspace with an empty trail', async () => {
    await openWorkspace();
    await openDocumentFile('notes/invoice.md');
    closeDocumentWorkspace();
    expect(previousDocumentPath()).toBeNull();

    await openWorkspace();
    expect(previousDocumentPath()).toBeNull();
  });

  it('keeps an unsent comment note with its document across links', async () => {
    await openWorkspace();
    setCommentMessage('Check the dates');

    await openDocumentFile('notes/invoice.md');
    expect(documentStore.commentMessage).toBe('');
    setCommentMessage('Who signed it?');

    await goBackDocument();
    expect(documentStore.commentMessage).toBe('Check the dates');
    expect(documentStore.selection).toBeNull();

    await openDocumentFile('notes/invoice.md');
    expect(documentStore.commentMessage).toBe('Who signed it?');
  });

  it('lets unsent text go with the workspace', async () => {
    await openWorkspace();
    setCommentMessage('Check the dates');
    await openDocumentFile('notes/invoice.md');
    closeDocumentWorkspace();

    await openDocumentWorkspace('docs');
    await openDocumentFile('notes.md');

    expect(documentStore.commentMessage).toBe('');
  });

  it('returns a withdrawn note first, and the unsent one it displaces next', async () => {
    await openWorkspace();
    setCommentMessage('Typed, never sent');
    await openDocumentFile('notes/invoice.md');
    returnDocumentPrompt('docs', 'notes.md', 'Withdrawn');

    await goBackDocument();
    expect(documentStore.commentMessage).toBe('Withdrawn');
    setCommentMessage('');

    await openDocumentFile('notes/invoice.md');
    await goBackDocument();
    expect(documentStore.commentMessage).toBe('Typed, never sent');
    setCommentMessage('');
  });

  it('offers a Back button in the header once a link has been followed', async () => {
    await openWorkspace();
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(render(() => <DocumentWorkspacePanel />, host));
    expect(backButton(host)).toBeNull();

    await openDocumentFile('notes/invoice.md');
    const back = backButton(host);
    expect(back?.title).toBe('Back to notes.md');

    back?.click();
    await vi.waitFor(() => expect(documentStore.documentPath).toBe('notes.md'));
    expect(backButton(host)).toBeNull();
  });
});
