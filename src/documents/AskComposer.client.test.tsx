import { render } from 'solid-js/web';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setStore } from '../store/core';
import type { AgentDef } from '../ipc/types';
import { AskComposer } from './AskComposer';
import type { DocumentBlock } from './markdown-blocks';
import { keepOpen } from './press';
import { setDocumentComposerDraft, type DocumentSelection } from './store';
import { resetWorkspaceUi, workspaceUi } from './workspace-ui';
import type { DocumentAnnotation } from './types';

const { addDocumentAnnotation } = vi.hoisted(() => ({
  addDocumentAnnotation: vi.fn(
    async (): Promise<DocumentAnnotation | null> => ({ id: 'q-new' }) as DocumentAnnotation,
  ),
}));

vi.mock('./store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./store')>()),
  addDocumentAnnotation,
}));

const agentDef = (id: string, name: string): AgentDef => ({
  id,
  name,
  command: id,
  args: [],
  resume_args: [],
  skip_permissions_args: [],
  description: '',
});

const blocks: DocumentBlock[] = [
  {
    index: 0,
    type: 'paragraph',
    raw: 'Body text.\n',
    html: '<p>Body text.</p>',
    startLine: 1,
    endLine: 1,
  },
];

const passage: DocumentSelection = {
  startBlock: 0,
  endBlock: 0,
  startLine: 1,
  endLine: 1,
  quote: 'Body text.',
  heading: undefined,
  wholeDocument: false,
};

const disposers: Array<() => void> = [];

beforeEach(() => {
  setStore('availableAgents', [agentDef('claude-code', 'Claude Code'), agentDef('codex', 'Codex')]);
});

afterEach(() => {
  while (disposers.length > 0) disposers.pop()?.();
  document.body.replaceChildren();
  setStore({ projects: [], availableAgents: [] });
  setDocumentComposerDraft(null);
  resetWorkspaceUi();
  vi.clearAllMocks();
});

function mount(selection: DocumentSelection | null, onClose = vi.fn()) {
  const host = document.createElement('div');
  document.body.append(host);
  disposers.push(
    render(() => <AskComposer selection={selection} blocks={blocks} onClose={onClose} />, host),
  );
  return { host, onClose };
}

function type(host: HTMLElement, text: string): HTMLTextAreaElement {
  const field = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Question"]');
  if (!field) throw new Error('No question field');
  field.value = text;
  field.dispatchEvent(new Event('input', { bubbles: true }));
  return field;
}

const askButton = (host: HTMLElement) =>
  [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Ask');

it('asks the chosen agent about the passage, then shows the question where its answer comes', async () => {
  const { host, onClose } = mount(passage);
  const pick = host.querySelector<HTMLSelectElement>('select[aria-label="Agent to ask"]');
  if (!pick) throw new Error('No agent picker');
  pick.value = 'codex';
  pick.dispatchEvent(new Event('change', { bubbles: true }));

  type(host, '  Why this order?  ').dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
  );

  await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(addDocumentAnnotation).toHaveBeenCalledWith(
    'question',
    'Why this order?',
    expect.objectContaining({ startLine: 1, endLine: 1, quote: 'Body text.' }),
    expect.objectContaining({ id: 'codex' }),
  );
  expect(workspaceUi.focusedAnnotationId).toBe('q-new');
});

it('asks about the words picked in the passage, so only they are marked', async () => {
  const { host } = mount({ ...passage, excerpt: { offset: 5, text: 'text' } });
  type(host, 'Why?');
  askButton(host)?.click();
  await vi.waitFor(() =>
    expect(addDocumentAnnotation).toHaveBeenCalledWith(
      'question',
      'Why?',
      expect.objectContaining({ quote: 'Body text.', excerpt: { offset: 5, text: 'text' } }),
      expect.anything(),
    ),
  );
});

it('keeps the question and stays open when it could not be saved', async () => {
  addDocumentAnnotation.mockResolvedValueOnce(null);
  const { host, onClose } = mount(passage);
  const field = type(host, 'Why?');

  askButton(host)?.click();

  await vi.waitFor(() => expect(addDocumentAnnotation).toHaveBeenCalled());
  await vi.waitFor(() => expect(field.disabled).toBe(false));
  expect(onClose).not.toHaveBeenCalled();
  expect(field.value).toBe('Why?');
});

it('needs a passage to ask about, and keeps what was typed', () => {
  const { host } = mount(null);
  type(host, 'Why?');

  expect(askButton(host)?.disabled).toBe(true);
  expect(host.textContent).toContain('Select a passage to ask about');
});

it('closes on Escape without asking', () => {
  const { host, onClose } = mount(passage);
  type(host, 'Why?').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

  expect(onClose).toHaveBeenCalled();
  expect(addDocumentAnnotation).not.toHaveBeenCalled();
});

it('closes on a click elsewhere while nothing is typed, and keeps a written question', () => {
  const { host, onClose } = mount(passage);
  const outside = document.createElement('p');
  document.body.append(outside);

  host.querySelector('textarea')?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  expect(onClose).not.toHaveBeenCalled();
  type(host, 'Why?');
  outside.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  expect(onClose).not.toHaveBeenCalled();
  type(host, '  ');
  outside.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  expect(onClose).toHaveBeenCalledOnce();
});

it('stays for a press that acts on it, such as switching to Comment', () => {
  const { onClose } = mount(passage);
  const keeper = document.createElement('button');
  keeper.addEventListener('mousedown', keepOpen);
  document.body.append(keeper);

  keeper.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));

  expect(onClose).not.toHaveBeenCalled();
});

it('closes on a click in text whose editor handles the press itself', () => {
  const { onClose } = mount(passage);
  const editorText = document.createElement('div');
  // The Markdown editor and the terminal prevent the default of every press.
  editorText.addEventListener('mousedown', (e) => e.preventDefault());
  document.body.append(editorText);

  editorText.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));

  expect(onClose).toHaveBeenCalledOnce();
});

it('closes when a click in a live page takes the focus into its frame', () => {
  const { onClose } = mount(passage);
  const frame = document.createElement('iframe');
  document.body.append(frame);

  frame.focus();
  window.dispatchEvent(new Event('blur'));

  expect(onClose).toHaveBeenCalledOnce();
});
