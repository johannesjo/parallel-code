import { render } from 'solid-js/web';
import { afterEach, expect, it, vi } from 'vitest';
import { setStore } from '../store/core';
import { IPC } from '../../electron/ipc/channels';
import type { DocumentAnnotation } from './types';
import { DocumentWorkspacePanel } from './DocumentWorkspacePanel';
import { sendToDocumentTask } from './document-task';
import { closeDocumentWorkspace, documentStore, openDocumentWorkspace } from './store';
import { resetWorkspaceUi } from './workspace-ui';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('../lib/ipc', () => ({
  invoke,
  Channel: class {
    dispose() {}
  },
}));
vi.mock('./document-task', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./document-task')>()),
  sendToDocumentTask: vi.fn(() => Promise.resolve()),
}));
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

const commentsToggle = () =>
  document.querySelector<HTMLButtonElement>('[data-rail-toggle="comments"]');
const panelSend = () =>
  [...document.querySelectorAll<HTMLButtonElement>('.docws-notes-send')].find(
    (b) => b.textContent?.trim() === 'Send 2 comments',
  );

it('counts open comments on the header toggle, and sends them once per click from the panel', async () => {
  await mount([note('a'), note('b', true), note('c')]);
  await vi.waitFor(() => expect(commentsToggle()?.getAttribute('aria-label')).toBe('Comments, 2'));

  commentsToggle()?.click();
  await vi.waitFor(() => expect(panelSend()).toBeDefined());
  panelSend()?.click();
  // A second click while the first is still on its way would send them twice.
  panelSend()?.click();

  await vi.waitFor(() => expect(sendToDocumentTask).toHaveBeenCalledTimes(1));
  const text = vi.mocked(sendToDocumentTask).mock.calls[0][1];
  expect(text).toContain('Comment a');
  expect(text).toContain('Comment c');
  expect(text).not.toContain('Comment b');
});

it('shows no count on the Comments toggle without open comments', async () => {
  await mount([note('b', true)]);
  await vi.waitFor(() => expect(documentStore.annotations).toHaveLength(1));
  await vi.waitFor(() =>
    expect(document.querySelector('.docws-editor-pane .cm-content')).not.toBeNull(),
  );
  expect(commentsToggle()?.getAttribute('aria-label')).toBe('Comments');
});

it('numbers comments on one passage in the order they were written', async () => {
  await mount([
    { ...note('later'), createdAt: '2026-12-02T10:00:00.000Z' },
    { ...note('earlier'), createdAt: '2026-12-01T10:00:00.000Z' },
  ]);
  await vi.waitFor(() =>
    expect(document.querySelector('.docws-editor-pane .cm-content')).not.toBeNull(),
  );
  commentsToggle()?.click();
  const written = () =>
    [...document.querySelectorAll('.docws-comment-row .docws-note-entry > span:last-child')].map(
      (row) => row.textContent,
    );
  await vi.waitFor(() => expect(written()).toHaveLength(2));
  expect(written()).toEqual(['Comment earlier', 'Comment later']);
});

it("shows a question's answer on its number, and stays while the question is edited there", async () => {
  const question = note('b');
  await mount([
    {
      ...question,
      kind: 'question',
      anchor: { ...question.anchor, quote: '# Doc' },
      answerStatus: 'answered',
      answer: { text: 'An earlier reply', agentName: 'Codex', agentId: 'codex', answeredAt: '' },
    },
  ]);
  const marker = () =>
    document.querySelector<HTMLButtonElement>('button.cm-comment-number[data-comment-id="b"]');
  await vi.waitFor(() => expect(marker()).not.toBeNull());
  const preview = () => document.querySelector<HTMLElement>('.docws-marker-pop.is-open');
  marker()?.dispatchEvent(new MouseEvent('mouseenter'));
  await vi.waitFor(() => expect(preview()?.textContent).toContain('An earlier reply'));
  preview()?.dispatchEvent(new MouseEvent('mouseenter'));
  preview()?.querySelector<HTMLButtonElement>('[aria-label="Edit question"]')?.click();
  preview()?.querySelector('textarea')?.focus();
  marker()?.dispatchEvent(new MouseEvent('mouseleave'));
  preview()?.dispatchEvent(new MouseEvent('mouseleave'));
  await new Promise((resolve) => setTimeout(resolve, 250));
  expect(preview()?.querySelector('textarea')?.value).toBe('Comment b');
  // Escape leaves the edit, which is kept per comment and would open it in the rail too.
  preview()
    ?.querySelector('textarea')
    ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await vi.waitFor(() => expect(document.querySelector('.docws-marker-pop textarea')).toBeNull());
  // The pointer left while the edit held the preview; with the edit over, it goes.
  await vi.waitFor(() => expect(preview()).toBeNull());
});

it('focuses the numbered comment and exposes editing and previous answers in the rail', async () => {
  const second = note('b');
  await mount([
    note('a'),
    {
      ...second,
      kind: 'question',
      anchor: { ...second.anchor, quote: '# Doc' },
      answerStatus: 'answered',
      answer: { text: 'An earlier reply', agentName: 'Codex', agentId: 'codex', answeredAt: '' },
    },
  ]);
  const marker = () =>
    document.querySelector<HTMLButtonElement>('button.cm-comment-number[data-comment-id="b"]');
  await vi.waitFor(() => expect(marker()).not.toBeNull());
  expect(marker()?.tabIndex).toBe(0);
  marker()?.click();
  const row = document.querySelector('[data-comment-row="b"]');
  await vi.waitFor(() =>
    expect(document.activeElement).toBe(row?.querySelector('.docws-note-entry')),
  );
  await vi.waitFor(() => expect(row?.textContent).toContain('An earlier reply'));
  row?.querySelector<HTMLButtonElement>('[aria-label="Edit question"]')?.click();
  expect(row?.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('Comment b');
});
