import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setStore } from '../store/core';
import { RunComposer } from './RunComposer';
import type { DocumentBlock } from './markdown-blocks';
import { keepOpen } from './press';
import { setDocumentComposerDraft, type DocumentSelection } from './store';
import { resetWorkspaceUi } from './workspace-ui';

const { saveDocumentNoteDraft } = vi.hoisted(() => ({
  saveDocumentNoteDraft: vi.fn(async () => {
    setDocumentComposerDraft(null);
    return true;
  }),
}));

vi.mock('./document-task', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./document-task')>()),
  sendToDocumentTask: vi.fn(() => Promise.resolve()),
}));

vi.mock('./store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./store')>()),
  saveDocumentNoteDraft,
}));

const disposers: Array<() => void> = [];

beforeEach(() => {
  setStore('availableAgents', [
    {
      id: 'codex',
      name: 'Codex',
      command: 'codex',
      args: [],
      resume_args: [],
      skip_permissions_args: [],
      description: '',
    },
  ]);
});

afterEach(() => {
  while (disposers.length > 0) disposers.pop()?.();
  document.body.replaceChildren();
  setStore({ projects: [], availableAgents: [] });
  setDocumentComposerDraft(null);
  resetWorkspaceUi();
  vi.clearAllMocks();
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

function type(host: HTMLElement, text: string): HTMLTextAreaElement {
  const textarea = host.querySelector('textarea') as HTMLTextAreaElement;
  textarea.value = text;
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
  return textarea;
}

function pressEnter(textarea: HTMLTextAreaElement, ctrlKey = false): void {
  textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, ctrlKey }));
}

describe('RunComposer while an input method is composing', () => {
  it('leaves Enter to the IME instead of saving a half-typed note', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(
      render(() => <RunComposer selection={passage} blocks={blocks} onClose={() => {}} />, host),
    );
    setDocumentComposerDraft({ text: '', mode: 'note' });
    const textarea = type(host, '注意');

    textarea.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }),
    );
    await Promise.resolve();
    expect(saveDocumentNoteDraft).not.toHaveBeenCalled();

    pressEnter(textarea);
    expect(saveDocumentNoteDraft).not.toHaveBeenCalled();
    pressEnter(textarea, true);
    await vi.waitFor(() => expect(saveDocumentNoteDraft).toHaveBeenCalledOnce());
  });
});

describe('RunComposer after a comment is saved', () => {
  it('saves a comment with the existing shortcut', async () => {
    const onClose = vi.fn();
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(
      render(() => <RunComposer selection={passage} blocks={blocks} onClose={onClose} />, host),
    );

    setDocumentComposerDraft({ text: '', mode: 'note' });
    const textarea = type(host, 'Revisit this paragraph.');
    expect(host.querySelector('details')).toBeNull();
    expect(host.querySelector('[role="tablist"]')).toBeNull();
    expect(host.querySelector('.docws-composer-quote')).toBeNull();
    expect(host.querySelector('.docws-composer-scope')).toBeNull();
    // Retry only holds its place until a save fails.
    expect(Array.from(host.querySelectorAll('button')).map((b) => b.textContent?.trim())).toEqual([
      'Retry',
      '',
    ]);
    pressEnter(textarea, true);
    await vi.waitFor(() => expect(onClose).toHaveBeenCalled());

    expect(saveDocumentNoteDraft).toHaveBeenCalledOnce();
  });

  it('closes an empty comment on a click outside it, and not on one inside', () => {
    const onClose = vi.fn();
    const host = document.createElement('div');
    const outside = document.createElement('p');
    document.body.append(host, outside);
    disposers.push(
      render(() => <RunComposer selection={passage} blocks={blocks} onClose={onClose} />, host),
    );
    setDocumentComposerDraft({ text: '', mode: 'note' });

    host.querySelector('textarea')?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(onClose).not.toHaveBeenCalled();

    outside.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(saveDocumentNoteDraft).not.toHaveBeenCalled();
  });

  it('closes a written comment at once on a click outside it and saves it behind', () => {
    const onClose = vi.fn();
    const host = document.createElement('div');
    const outside = document.createElement('p');
    document.body.append(host, outside);
    disposers.push(
      render(() => <RunComposer selection={passage} blocks={blocks} onClose={onClose} />, host),
    );
    setDocumentComposerDraft({ text: '', mode: 'note' });
    type(host, 'Tighten this.');

    outside.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));

    expect(onClose).toHaveBeenCalledOnce();
    expect(saveDocumentNoteDraft).toHaveBeenCalledOnce();
  });

  it('closes a written comment when a click in a live page takes the focus into its frame', () => {
    const onClose = vi.fn();
    const host = document.createElement('div');
    const frame = document.createElement('iframe');
    document.body.append(host, frame);
    disposers.push(
      render(() => <RunComposer selection={passage} blocks={blocks} onClose={onClose} />, host),
    );
    setDocumentComposerDraft({ text: '', mode: 'note' });
    type(host, 'Tighten this.');

    frame.focus();
    window.dispatchEvent(new Event('blur'));

    expect(onClose).toHaveBeenCalledOnce();
    expect(saveDocumentNoteDraft).toHaveBeenCalledOnce();
  });

  it('saves and closes a written comment on a click in text whose editor handles the press', () => {
    const onClose = vi.fn();
    const host = document.createElement('div');
    const editorText = document.createElement('div');
    // The Markdown editor and the terminal prevent the default of every press.
    editorText.addEventListener('mousedown', (e) => e.preventDefault());
    document.body.append(host, editorText);
    disposers.push(
      render(() => <RunComposer selection={passage} blocks={blocks} onClose={onClose} />, host),
    );
    setDocumentComposerDraft({ text: '', mode: 'note' });
    type(host, 'Tighten this.');

    editorText.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));

    expect(onClose).toHaveBeenCalledOnce();
    expect(saveDocumentNoteDraft).toHaveBeenCalledOnce();
  });

  it('keeps a comment open for a press that acts on it, or with no passage yet', () => {
    const onClose = vi.fn();
    const [picked, setPicked] = createSignal<DocumentSelection | null>(passage);
    const host = document.createElement('div');
    const outside = document.createElement('button');
    outside.addEventListener('mousedown', keepOpen);
    document.body.append(host, outside);
    disposers.push(
      render(() => <RunComposer selection={picked()} blocks={blocks} onClose={onClose} />, host),
    );
    setDocumentComposerDraft({ text: '', mode: 'note' });

    outside.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    setPicked(null);
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));

    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes a comment on Escape from its buttons, not only from the field', () => {
    const onClose = vi.fn();
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(
      render(() => <RunComposer selection={passage} blocks={blocks} onClose={onClose} />, host),
    );
    setDocumentComposerDraft({ text: '', mode: 'note' });

    host
      .querySelector('[aria-label="Close"]')
      ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    expect(onClose).toHaveBeenCalledOnce();
  });

  it('shows Retry and gives the field its focus back after a failed save', () => {
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(
      render(() => <RunComposer selection={passage} blocks={blocks} onClose={() => {}} />, host),
    );
    setDocumentComposerDraft({ text: 'Tighten this.', mode: 'note' });
    const retry = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Retry',
    );
    expect(retry?.style.visibility).toBe('hidden');
    (document.activeElement as HTMLElement | null)?.blur();

    setDocumentComposerDraft({ text: 'Tighten this.', mode: 'note', noteSaveStatus: 'error' });

    expect(retry?.style.visibility).toBe('visible');
    expect(document.activeElement).toBe(host.querySelector('textarea'));
  });

  it('makes room in the field for a failed save notice', () => {
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(
      render(() => <RunComposer selection={passage} blocks={blocks} onClose={() => {}} />, host),
    );
    setDocumentComposerDraft({ text: 'Tighten this.', mode: 'note' });
    const composer = host.querySelector('.docws-composer');
    expect(composer?.classList.contains('has-note-status')).toBe(false);

    setDocumentComposerDraft({ text: 'Tighten this.', mode: 'note', noteSaveStatus: 'error' });

    // The CSS widens the field's right padding so the notice covers no text.
    expect(composer?.classList.contains('has-note-status')).toBe(true);
  });

  it('keeps a rewrite open on a click outside it', () => {
    const onClose = vi.fn();
    const host = document.createElement('div');
    const outside = document.createElement('p');
    document.body.append(host, outside);
    disposers.push(
      render(() => <RunComposer selection={passage} blocks={blocks} onClose={onClose} />, host),
    );
    setDocumentComposerDraft({ text: '', mode: 'proposals' });

    outside.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));

    expect(onClose).not.toHaveBeenCalled();
  });
});
