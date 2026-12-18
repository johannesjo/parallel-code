import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setStore } from '../store/core';
import type { AgentDef } from '../ipc/types';
import { AnnotationBubble } from './AnnotationBubble';
import type { DocumentAnnotation } from './types';

const { askDocumentAnnotation, deleteDocumentAnnotation, updateDocumentAnnotationText } =
  vi.hoisted(() => ({
    askDocumentAnnotation: vi.fn(async () => {}),
    deleteDocumentAnnotation: vi.fn(async () => {}),
    updateDocumentAnnotationText: vi.fn(async () => true),
  }));

vi.mock('./store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./store')>()),
  askDocumentAnnotation,
  deleteDocumentAnnotation,
  updateDocumentAnnotationText,
}));

const disposers: Array<() => void> = [];

const agentDef = (id: string, name: string): AgentDef => ({
  id,
  name,
  command: id,
  args: [],
  resume_args: [],
  skip_permissions_args: [],
  description: '',
});

afterEach(() => {
  while (disposers.length > 0) disposers.pop()?.();
  document.body.replaceChildren();
  setStore({ availableAgents: [] });
  vi.clearAllMocks();
});

function question(extra: Partial<DocumentAnnotation> = {}): DocumentAnnotation {
  return {
    id: 'q-1',
    kind: 'question',
    text: 'Why is this here?',
    anchor: {
      path: 'notes.md',
      baseSha: null,
      startLine: 1,
      endLine: 2,
      quote: 'The passage',
      prefix: '',
      suffix: '',
    },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    resolved: false,
    ...extra,
  };
}

const answered = () =>
  question({
    answerStatus: 'answered',
    answer: {
      text: 'It anchors the section.',
      agentId: 'codex',
      agentName: 'Codex',
      answeredAt: '2026-01-01T00:01:00.000Z',
    },
  });

function mount(annotation: DocumentAnnotation): HTMLElement {
  setStore({
    availableAgents: [agentDef('claude-code', 'Claude Code'), agentDef('codex', 'Codex')],
  });
  const host = document.createElement('div');
  document.body.append(host);
  disposers.push(render(() => <AnnotationBubble annotation={annotation} />, host));
  return host;
}

function button(host: HTMLElement, label: string): HTMLButtonElement | null {
  return (
    Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === label) ?? null
  );
}

describe('AnnotationBubble comments', () => {
  it('offers Edit and Remove, and nothing to resolve, rewrite or ask', () => {
    const host = mount(question({ kind: 'note' }));

    const labels = Array.from(host.querySelectorAll('button')).map((b) =>
      b.getAttribute('aria-label'),
    );
    expect(labels).toEqual(['Edit comment', 'Remove']);
  });

  it('removes the comment with its button and with the Delete key', () => {
    const host = mount(question({ kind: 'note' }));

    host.querySelector<HTMLButtonElement>('button[aria-label="Remove"]')?.click();
    host
      .querySelector('.docws-bubble')
      ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));

    expect(deleteDocumentAnnotation).toHaveBeenCalledTimes(2);
    expect(deleteDocumentAnnotation).toHaveBeenCalledWith('q-1');
  });

  it('shows the answer and who gave it, without a way to ask again', async () => {
    const host = mount(answered());

    expect(host.textContent).toContain('Why is this here?');
    await vi.waitFor(() => expect(host.textContent).toContain('It anchors the section.'));
    expect(host.textContent).toContain('Codex');
    expect(button(host, 'Ask follow-up')).toBeNull();
    expect(button(host, 'Ask')).toBeNull();
  });

  it('marks a question being answered with a muted wait line', () => {
    const host = mount(question({ answerStatus: 'pending' }));

    expect(host.textContent).toContain('Waiting for');
    expect(button(host, 'Ask again')).toBeNull();
  });

  it('says why a question has no answer and asks the agent again', () => {
    const host = mount(question({ answerStatus: 'failed', answerError: 'Agent timed out' }));

    expect(host.textContent).toContain('Agent timed out');
    button(host, 'Ask again')?.click();

    expect(askDocumentAnnotation).toHaveBeenCalledWith(
      'q-1',
      expect.objectContaining({ id: 'claude-code' }),
    );
  });
});

it('keeps an edited note after a failed save and supports multiline text', async () => {
  const host = mount(question({ kind: 'note', text: 'Original note' }));
  host.querySelector<HTMLButtonElement>('button[aria-label="Edit comment"]')?.click();
  const box = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit comment"]');
  if (!box) throw new Error('No note editor');
  box.value = 'First thought.\nSecond thought.';
  box.dispatchEvent(new Event('input', { bubbles: true }));
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  box.dispatchEvent(new FocusEvent('blur'));
  expect(updateDocumentAnnotationText).not.toHaveBeenCalled();
  updateDocumentAnnotationText.mockResolvedValueOnce(false);
  button(host, 'Save comment')?.click();
  await vi.waitFor(() => expect(updateDocumentAnnotationText).toHaveBeenCalledOnce());
  expect(box.value).toBe('First thought.\nSecond thought.');
  expect(host.contains(box)).toBe(true);
  await vi.waitFor(() => expect(button(host, 'Save comment')?.disabled).toBe(false));
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
  await vi.waitFor(() => expect(host.querySelector('textarea')).toBeNull());
  expect(updateDocumentAnnotationText).toHaveBeenLastCalledWith(
    'q-1',
    'First thought.\nSecond thought.',
  );
});
