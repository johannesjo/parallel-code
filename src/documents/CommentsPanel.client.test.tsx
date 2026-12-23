import { render } from 'solid-js/web';
import { afterEach, expect, it, vi } from 'vitest';
import { setStore } from '../store/core';
import { IPC } from '../../electron/ipc/channels';
import type { Project } from '../store/types';
import type { AgentDef } from '../ipc/types';
import type { AnchorExcerpt, DocumentAnnotation } from './types';
import { CommentsPanel } from './CommentsPanel';
import {
  addDocumentAnnotation,
  closeDocumentWorkspace,
  loadDocumentAnnotations,
  openDocumentWorkspace,
} from './store';
import { resetWorkspaceUi, workspaceUi } from './workspace-ui';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('../lib/ipc', () => ({
  invoke,
  Channel: class {
    dispose() {}
  },
}));

const project: Project = {
  id: 'docs',
  name: 'Docs',
  path: '/projects/docs',
  color: '',
  kind: 'document',
  documentPath: 'notes.md',
};

const LIST = '- **Monday:** Fog at dawn.\n- **Tuesday:** Clear skies.';

function note(id: string, startLine: number, excerpt?: AnchorExcerpt): DocumentAnnotation {
  return {
    id,
    kind: 'note',
    anchor: {
      path: 'notes.md',
      baseSha: null,
      startLine,
      endLine: startLine + 1,
      quote: LIST,
      prefix: '',
      suffix: '',
      ...(excerpt && { excerpt }),
    },
    text: `Comment ${id}`,
    createdAt: '',
    updatedAt: '',
    resolved: false,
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

async function mount(
  notes: DocumentAnnotation[],
  more?: (channel: string, args: { annotation?: unknown }) => unknown,
): Promise<HTMLElement> {
  invoke.mockImplementation(async (channel: string, args: { annotation?: unknown }) => {
    if (channel === IPC.ReadDocument)
      return { content: `# Week\n\n${LIST}\n`, headSha: 'abc', branch: 'main', dirty: false };
    if (channel === IPC.ListDocumentAnnotations) return notes;
    return more ? more(channel, args) : [];
  });
  setStore({ documentWorkspacesEnabled: true, projects: [{ ...project }] });
  await openDocumentWorkspace('docs');
  await loadDocumentAnnotations();
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => <CommentsPanel project={project} />, host);
  return host;
}

const quotes = (host: HTMLElement) =>
  [...host.querySelectorAll('.docws-comment-quote')].map((q) => q.textContent);
const rows = (host: HTMLElement) => [...host.querySelectorAll('.docws-comment-row')];
const pill = (row: Element | undefined) => row?.querySelector('.docws-comment-number');
const sendLabel = (host: HTMLElement) => host.querySelector('.docws-notes-send')?.textContent;

const agent: AgentDef = {
  id: 'claude',
  name: 'Claude Code',
  command: 'claude',
  args: [],
  resume_args: [],
  skip_permissions_args: [],
  description: '',
};

it('shows a question being answered in its place, spinning instead of numbered, and does not send it', async () => {
  const asked: DocumentAnnotation = {
    ...note('q1', 3),
    kind: 'question',
    text: 'Why fog?',
    answerStatus: 'pending',
  };
  const host = await mount([note('c1', 3), asked, note('c2', 3)]);

  await vi.waitFor(() => expect(rows(host)).toHaveLength(3));
  expect(rows(host).map((row) => pill(row)?.textContent)).toEqual(['1', '', '2']);
  expect(pill(rows(host)[1])?.querySelector('.inline-spinner')).not.toBeNull();
  expect(rows(host)[1]?.textContent).toContain('Why fog?');
  expect(rows(host)[1]?.textContent).toContain('Waiting for the agent');
  expect(sendLabel(host)).toBe('Send 2 comments');
});

it('spins from the moment a question is asked, and numbers it when asking fails', async () => {
  let fail: (err: Error) => void = () => undefined;
  const host = await mount([note('c1', 3)], (channel, args) => {
    if (channel === IPC.SaveDocumentAnnotation) return args.annotation;
    if (channel === IPC.AskDocumentAnnotation)
      return new Promise((_, reject) => {
        fail = reject;
      });
    return [];
  });

  const asking = addDocumentAnnotation('question', 'Why fog?', note('x', 3).anchor, agent);
  await vi.waitFor(() => expect(rows(host)).toHaveLength(2));
  expect(pill(rows(host)[1])?.querySelector('.inline-spinner')).not.toBeNull();
  expect(sendLabel(host)).toBe('Send 1 comment');

  fail(new Error('The agent could not start.'));
  await asking;
  expect(pill(rows(host)[1])?.textContent).toBe('2');
  expect(sendLabel(host)).toBe('Send 2 comments');
});

it('quotes the words a comment was made on, as plain text rather than Markdown', async () => {
  const host = await mount([note('whole', 3), note('picked', 3, { offset: 14, text: 'Fog at' })]);
  await vi.waitFor(() =>
    expect(quotes(host)).toEqual(['Monday: Fog at dawn. Tuesday: Clear skies.', 'Fog at']),
  );
});

it('reports the comment the pointer or focus is on, for the editor to show its passage', async () => {
  const host = await mount([note('c1', 3)]);
  const row = await vi.waitFor(() => {
    const found = host.querySelector('[data-comment-row="c1"]');
    if (!found) throw new Error('No row for the comment');
    return found;
  });
  row.dispatchEvent(new MouseEvent('mouseenter'));
  expect(workspaceUi.pointedCommentId).toBe('c1');
  row.dispatchEvent(new MouseEvent('mouseleave'));
  expect(workspaceUi.pointedCommentId).toBeNull();
  const entry = row.querySelector<HTMLElement>('.docws-note-entry');
  entry?.focus();
  expect(workspaceUi.pointedCommentId).toBe('c1');
  entry?.blur();
  expect(workspaceUi.pointedCommentId).toBeNull();
});

it('keeps the number and the quoted words above a comment while it is edited', async () => {
  const host = await mount([note('c1', 3)]);
  const row = await vi.waitFor(() => {
    const found = rows(host)[0];
    if (!found) throw new Error('No row for the comment');
    return found;
  });

  row.querySelector<HTMLButtonElement>('button[aria-label="Edit comment"]')?.click();

  expect(row.querySelector('textarea[aria-label="Edit comment"]')).not.toBeNull();
  expect(pill(row)?.textContent).toBe('1');
  expect(quotes(host)).toEqual(['Monday: Fog at dawn. Tuesday: Clear skies.']);
  // The draft lives in the document store, past this test.
  [...row.querySelectorAll('button')].find((b) => b.textContent === 'Cancel')?.click();
});

it('ends an edit with Escape, back to the comment under its number', async () => {
  const host = await mount([note('c1', 3)]);
  const row = await vi.waitFor(() => {
    const found = rows(host)[0];
    if (!found) throw new Error('No row for the comment');
    return found;
  });
  row.querySelector<HTMLButtonElement>('button[aria-label="Edit comment"]')?.click();
  const box = row.querySelector<HTMLTextAreaElement>('textarea');
  if (!box) throw new Error('No edit field');
  box.value = 'Changed my mind.';
  box.dispatchEvent(new Event('input', { bubbles: true }));

  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

  expect(row.querySelector('textarea')).toBeNull();
  expect(pill(row)?.textContent).toBe('1');
  expect(row.querySelector('.docws-note-entry')?.textContent).toContain('Comment c1');
});

it('keeps the spinner above a question being answered while it is edited', async () => {
  const asked: DocumentAnnotation = {
    ...note('q1', 3),
    kind: 'question',
    text: 'Why fog?',
    answerStatus: 'pending',
  };
  const host = await mount([asked]);
  const row = await vi.waitFor(() => {
    const found = rows(host)[0];
    if (!found) throw new Error('No row for the question');
    return found;
  });

  row.querySelector<HTMLButtonElement>('button[aria-label="Edit question"]')?.click();

  expect(row.querySelector('textarea')?.value).toBe('Why fog?');
  expect(pill(row)?.querySelector('.inline-spinner')).toBeInstanceOf(HTMLElement);
  // The draft lives in the document store, past this test.
  [...row.querySelectorAll('button')].find((b) => b.textContent === 'Cancel')?.click();
});
