import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setStore } from '../store/core';
import { IPC } from '../../electron/ipc/channels';
import type { DocumentAnnotation } from './types';
import type { Project } from '../store/types';
import { RightPanel } from './RightPanel';
import { sendToDocumentTask } from './document-task';
import {
  closeDocumentWorkspace,
  documentStore,
  loadDocumentAnnotations,
  openDocumentWorkspace,
  openDocumentFile,
  updateDocumentAnnotationText,
} from './store';
import { resetWorkspaceUi, setRailTab } from './workspace-ui';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('../lib/ipc', () => ({
  invoke,
  Channel: class {
    dispose() {}
  },
}));
vi.mock('./document-task', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./document-task')>()),
  // An idle agent takes the prompt at once.
  sendToDocumentTask: vi.fn(
    async (_project: unknown, _text: string, options?: { onDelivered?: () => unknown }) => {
      await options?.onDelivered?.();
    },
  ),
  isDocumentTaskWaiting: () => false,
}));

const project: Project = {
  id: 'docs',
  name: 'Docs',
  path: '/projects/docs',
  color: '',
  kind: 'document',
  documentPath: 'notes.md',
};

function note(id: string, path: string, resolved = false): DocumentAnnotation {
  return {
    id,
    kind: 'note',
    anchor: {
      path,
      baseSha: null,
      startLine: 1,
      endLine: 1,
      quote: `Passage ${id}`,
      prefix: '',
      suffix: '',
    },
    text: `Comment ${id}`,
    createdAt: '',
    updatedAt: '',
    resolved,
  };
}

const disposers: Array<() => void> = [];

afterEach(() => {
  while (disposers.length > 0) disposers.pop()?.();
  document.body.replaceChildren();
  closeDocumentWorkspace();
  resetWorkspaceUi();
  setStore({ projects: [], activeDocumentProjectId: null, documentWorkspacesEnabled: false });
  vi.clearAllMocks();
});

async function mount(notes: DocumentAnnotation[]): Promise<HTMLElement> {
  invoke.mockImplementation(async (channel: string, args?: { annotation?: DocumentAnnotation }) => {
    if (channel === IPC.DeleteDocumentAnnotation) return true;
    if (channel === IPC.SaveDocumentAnnotation) return args?.annotation;
    if (channel === IPC.ReadDocument)
      return { content: '# Doc\n', headSha: 'abc1234', branch: 'main', dirty: false };
    if (channel === IPC.ListDocumentAnnotations) return notes;
    return [];
  });
  setStore({ documentWorkspacesEnabled: true, projects: [{ ...project }] });
  await openDocumentWorkspace('docs');
  await loadDocumentAnnotations();
  setRailTab('comments');
  const host = document.createElement('div');
  document.body.append(host);
  disposers.push(render(() => <RightPanel project={project} />, host));
  return host;
}

function sendButton(host: HTMLElement): HTMLButtonElement | undefined {
  return host.querySelector<HTMLButtonElement>('.docws-notes-send') ?? undefined;
}

function messageBox(host: HTMLElement): HTMLTextAreaElement {
  const box = host.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="Message to the agent (optional)"]',
  );
  if (!box) throw new Error('No message box');
  return box;
}

function typeMessage(host: HTMLElement, text: string): void {
  const box = messageBox(host);
  box.value = text;
  box.dispatchEvent(new Event('input', { bubbles: true }));
}

const rows = (host: HTMLElement) => host.querySelectorAll('.docws-comment-row');

describe('the comments panel', () => {
  it("numbers this document's comments, leaving out resolved ones and other documents', and a question being answered", async () => {
    const host = await mount([
      note('a', 'notes.md'),
      note('b', 'notes.md', true),
      note('c', 'other.md'),
      note('d', 'notes.md'),
      { ...note('e', 'notes.md'), kind: 'question', answerStatus: 'pending' },
    ]);

    const numbers = [...host.querySelectorAll('.docws-comment-number')].map((n) => n.textContent);
    // The question being answered is listed, spinning, and takes a number once answered.
    expect(numbers).toEqual(['1', '2', '']);
    expect(rows(host)[0].textContent).toContain('Comment a');
    expect(rows(host)[1].textContent).toContain('Comment d');
    expect(rows(host)[2].textContent).toContain('Comment e');
    expect(host.querySelector('[aria-label="Remove comment 2"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="Remove question"]')).not.toBeNull();
  });

  it('says what it is for, and cannot send, while there are no comments', async () => {
    const host = await mount([note('b', 'notes.md', true)]);

    expect(host.textContent).toContain('Comments you place on the document appear here.');
    expect(sendButton(host)?.disabled).toBe(true);
  });

  it('sends the comments in one prompt, the optional message first, and they leave the list', async () => {
    const host = await mount([note('a', 'notes.md'), note('d', 'notes.md')]);
    typeMessage(host, 'Keep it short.');

    sendButton(host)?.click();

    await vi.waitFor(() => expect(sendToDocumentTask).toHaveBeenCalledTimes(1));
    expect(vi.mocked(sendToDocumentTask).mock.calls[0][1]).toBe(
      [
        'Keep it short.',
        'Address my 2 comments on this document: edit it where a comment asks for a change, and answer any question here.',
        'Document: /projects/docs/notes.md',
        '1. Comment:\nComment a\nOn the passage:\n> Passage a',
        '2. Comment:\nComment d\nOn the passage:\n> Passage d',
      ].join('\n\n'),
    );
    await vi.waitFor(() => expect(rows(host)).toHaveLength(0));
    expect(invoke).toHaveBeenCalledWith(IPC.DeleteDocumentAnnotation, {
      projectRoot: '/projects/docs',
      id: 'a',
      sent: { updatedAt: '', text: 'Comment a' },
    });
    expect(invoke).toHaveBeenCalledWith(IPC.DeleteDocumentAnnotation, {
      projectRoot: '/projects/docs',
      id: 'd',
      sent: { updatedAt: '', text: 'Comment d' },
    });
    await vi.waitFor(() => expect(messageBox(host).value).toBe(''));
  });

  it('sends without a message as just the comments', async () => {
    const host = await mount([note('a', 'notes.md')]);

    sendButton(host)?.click();

    await vi.waitFor(() => expect(sendToDocumentTask).toHaveBeenCalledTimes(1));
    expect(vi.mocked(sendToDocumentTask).mock.calls[0][1]).toBe(
      [
        'Address my comment on this document: edit it where a comment asks for a change, and answer any question here.',
        'Document: /projects/docs/notes.md',
        '1. Comment:\nComment a\nOn the passage:\n> Passage a',
      ].join('\n\n'),
    );
  });

  it('keeps the comments when the agent cannot take them', async () => {
    vi.mocked(sendToDocumentTask).mockRejectedValueOnce(new Error('Pick a task first.'));
    const host = await mount([note('a', 'notes.md')]);
    typeMessage(host, 'Keep it short.');

    sendButton(host)?.click();

    await vi.waitFor(() => expect(sendButton(host)?.disabled).toBe(false));
    expect(rows(host)).toHaveLength(1);
    expect(messageBox(host).value).toBe('Keep it short.');
  });

  it('keeps the comments while the prompt waits, and Take back returns the message', async () => {
    vi.mocked(sendToDocumentTask).mockImplementationOnce(() => Promise.resolve());
    const host = await mount([note('a', 'notes.md'), note('d', 'notes.md')]);
    typeMessage(host, 'Keep it short.');
    sendButton(host)?.click();
    await vi.waitFor(() => expect(messageBox(host).value).toBe(''));
    expect(rows(host)).toHaveLength(2);

    vi.mocked(sendToDocumentTask).mock.calls[0][2]?.onTakenBack?.();

    await vi.waitFor(() => expect(messageBox(host).value).toBe('Keep it short.'));
    expect(rows(host)).toHaveLength(2);
    expect(invoke).not.toHaveBeenCalledWith(IPC.DeleteDocumentAnnotation, expect.anything());
  });

  it('only removes the revisions included in the waiting prompt', async () => {
    vi.mocked(sendToDocumentTask).mockImplementationOnce(() => Promise.resolve());
    const host = await mount([note('a', 'notes.md'), note('b', 'notes.md')]);
    expect(sendButton(host)?.textContent).toBe('Send 2 comments');
    sendButton(host)?.click();
    await vi.waitFor(() => expect(sendToDocumentTask).toHaveBeenCalledTimes(1));
    expect(vi.mocked(sendToDocumentTask).mock.calls[0][1]).toContain('Comment a');
    await updateDocumentAnnotationText('a', 'Edited after queueing');
    await vi.mocked(sendToDocumentTask).mock.calls[0][2]?.onDelivered?.();
    expect(documentStore.annotations.map((a) => a.text)).toEqual(['Edited after queueing']);
    expect(invoke).not.toHaveBeenCalledWith(
      IPC.DeleteDocumentAnnotation,
      expect.objectContaining({ id: 'a' }),
    );
  });

  it('keeps an unsaved edit across panel switches and delivery of the previous revision', async () => {
    vi.mocked(sendToDocumentTask).mockResolvedValueOnce();
    const host = await mount([note('edit', 'notes.md')]);
    sendButton(host)?.click();
    await vi.waitFor(() => expect(sendButton(host)?.disabled).toBe(false));
    host.querySelector<HTMLButtonElement>('button[aria-label="Edit comment"]')?.click();
    const editor = () =>
      host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit comment"]');
    const box = editor();
    if (!box) throw new Error('No comment editor');
    box.value = 'Still writing';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    expect(sendButton(host)?.disabled).toBe(true);
    setRailTab('terminal');
    await vi.mocked(sendToDocumentTask).mock.calls[0][2]?.onDelivered?.();
    setRailTab('comments');
    expect(editor()?.value).toBe('Still writing');
    expect(invoke).not.toHaveBeenCalledWith(IPC.DeleteDocumentAnnotation, expect.anything());
    editor()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(sendButton(host)?.disabled).toBe(false);
  });

  it('returns a queued message only to its original file', async () => {
    vi.mocked(sendToDocumentTask).mockImplementationOnce(() => Promise.resolve());
    const host = await mount([note('a', 'notes.md')]);
    typeMessage(host, 'Notes only');
    sendButton(host)?.click();
    await vi.waitFor(() => expect(messageBox(host).value).toBe(''));
    await openDocumentFile('other.md');
    vi.mocked(sendToDocumentTask).mock.calls[0][2]?.onTakenBack?.();
    expect(messageBox(host).value).toBe('');
    await openDocumentFile('notes.md');
    expect(messageBox(host).value).toBe('Notes only');
  });

  it('lets the comments go once the waiting prompt reaches the agent', async () => {
    vi.mocked(sendToDocumentTask).mockImplementationOnce(() => Promise.resolve());
    const host = await mount([note('a', 'notes.md')]);
    sendButton(host)?.click();
    await vi.waitFor(() => expect(sendToDocumentTask).toHaveBeenCalledTimes(1));
    expect(rows(host)).toHaveLength(1);

    await vi.mocked(sendToDocumentTask).mock.calls[0][2]?.onDelivered?.();

    await vi.waitFor(() => expect(rows(host)).toHaveLength(0));
  });
});
