import { render } from 'solid-js/web';
import { afterEach, expect, it, vi } from 'vitest';
import { setStore } from '../store/core';
import { IPC } from '../../electron/ipc/channels';
import type { DocumentAnnotation } from './types';
import { DocumentWorkspacePanel } from './DocumentWorkspacePanel';
import { sendToDocumentAgent } from './agent-task';
import { closeDocumentWorkspace, documentStore, openDocumentWorkspace } from './store';
import { resetWorkspaceUi } from './workspace-ui';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('../lib/ipc', () => ({
  invoke,
  Channel: class {
    dispose() {}
  },
}));
vi.mock('./agent-task', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./agent-task')>()),
  sendToDocumentAgent: vi.fn(() => Promise.resolve()),
}));
vi.mock('./AgentTerminal', () => ({ AgentTerminal: () => <div /> }));
vi.mock('../lib/platform', () => ({
  isMac: false,
  windowChromeTopInset: 34,
  mod: 'Ctrl',
  alt: 'Alt',
}));

function note(id: string, resolved = false): DocumentAnnotation {
  return {
    id,
    kind: 'note',
    anchor: {
      path: 'notes.md',
      baseSha: null,
      startLine: 1,
      endLine: 1,
      quote: 'Doc',
      prefix: '',
      suffix: '',
    },
    text: `Comment ${id}`,
    createdAt: '',
    updatedAt: '',
    resolved,
  };
}

let dispose: (() => void) | undefined;

afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  closeDocumentWorkspace();
  resetWorkspaceUi();
  setStore({ projects: [], activeDocumentProjectId: null, documentWorkspacesEnabled: false });
  vi.clearAllMocks();
});

async function mount(notes: DocumentAnnotation[]): Promise<void> {
  invoke.mockImplementation(async (channel: string) => {
    if (channel === IPC.ReadDocument) return { content: '# Doc\n', missing: false, dirty: false };
    if (channel === IPC.ListDocumentAnnotations) return notes;
    return [];
  });
  setStore({
    documentWorkspacesEnabled: true,
    activeDocumentProjectId: 'docs',
    projects: [
      {
        id: 'docs',
        name: 'Docs',
        path: '/projects/docs',
        color: '',
        kind: 'document',
        documentPath: 'notes.md',
      },
    ],
  });
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => <DocumentWorkspacePanel />, host);
  await openDocumentWorkspace('docs');
}

const toolbarSend = () =>
  document.querySelector<HTMLButtonElement>('.docws-toolbar-task[aria-label^="Send"]');

it('sends open comments to the agent from the toolbar, once per click', async () => {
  await mount([note('a'), note('b', true), note('c')]);
  await vi.waitFor(() => expect(toolbarSend()).not.toBeNull());
  expect(toolbarSend()?.textContent).toContain('(2)');

  toolbarSend()?.click();
  // A second click while the first is still on its way would send them twice.
  toolbarSend()?.click();

  await vi.waitFor(() => expect(sendToDocumentAgent).toHaveBeenCalledTimes(1));
  const text = vi.mocked(sendToDocumentAgent).mock.calls[0][1];
  expect(text).toContain('Comment a');
  expect(text).toContain('Comment c');
  expect(text).not.toContain('Comment b');
});

it('shows no toolbar send button without open comments', async () => {
  await mount([note('b', true)]);
  await vi.waitFor(() => expect(documentStore.annotations).toHaveLength(1));
  await vi.waitFor(() => expect(document.querySelector('[aria-label="Edit"]')).not.toBeNull());
  expect(toolbarSend()).toBeNull();
});
